// OBS Studio remote control (obs-websocket v5, built into OBS 28+), run from Deck's main process.
// The password is read from OBS's own config file on this PC and never leaves this process.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CONFIG = path.join(process.env.APPDATA || '', 'obs-studio', 'plugin_config', 'obs-websocket', 'config.json');

class Obs {
  constructor(onState) {
    this.onState = onState;
    this.ws = null; this.id = 0; this.pending = new Map();
    this.state = { status: 'off' };          // off | noserver | connecting | authfail | on
    this.obsRunning = false; this.timer = null; this.retry = null;
  }
  readConfig() {
    try { const j = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); return { enabled: !!j.server_enabled, port: j.server_port || 4455, auth: !!j.auth_required, password: j.server_password || '' }; }
    catch { return null; }
  }
  set(patch) { this.state = { ...this.state, ...patch }; this.onState(this.state); }

  // Deck tells us whether obs64.exe has a window open
  setRunning(running) {
    if (running === this.obsRunning) return;
    this.obsRunning = running;
    if (running) this.connectSoon(1500);
    else { this.close(); this.set({ status: 'off', streaming: false, recording: false, scenes: [], scene: null }); }
  }
  connectSoon(ms) { clearTimeout(this.retry); this.retry = setTimeout(() => this.connect(), ms); }

  connect() {
    if (!this.obsRunning || this.ws) return;
    const cfg = this.readConfig();
    if (!cfg || !cfg.enabled) { this.set({ status: 'noserver' }); this.connectSoon(8000); return; }   // check again later: the user may turn it on
    this.cfg = cfg;
    this.set({ status: 'connecting' });
    let ws;
    try { ws = new WebSocket(`ws://127.0.0.1:${cfg.port}`, 'obswebsocket.json'); } catch { this.connectSoon(5000); return; }
    this.ws = ws;
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      try { this.onMessage(JSON.parse(e.data)); } catch {}
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.ws = null; clearInterval(this.timer); this.timer = null; this.lastBytes = null; this.lastBytesAt = 0;
      for (const p of this.pending.values()) p.reject(new Error('closed')); this.pending.clear();
      if (e.code === 4009) { this.set({ status: 'authfail' }); return; }      // wrong password: don't hammer OBS
      if (this.obsRunning) { this.set({ status: 'connecting' }); this.connectSoon(4000); }
    };
    ws.onerror = () => {};
  }
  close() {
    clearTimeout(this.retry); this.retry = null;
    clearInterval(this.timer); this.timer = null;
    this.lastBytes = null; this.lastBytesAt = 0;
    const ws = this.ws; this.ws = null;
    for (const p of this.pending.values()) p.reject(new Error('closed')); this.pending.clear();
    if (ws) { ws.onmessage = ws.onclose = ws.onerror = null; try { ws.close(); } catch {} }
  }

  onMessage(m) {
    if (m.op === 0) {                                     // Hello → Identify
      const d = { rpcVersion: 1, eventSubscriptions: (1 << 2) | (1 << 6) };   // Scenes + Outputs events
      if (m.d.authentication) {
        const { challenge, salt } = m.d.authentication;
        const secret = crypto.createHash('sha256').update(this.cfg.password + salt).digest('base64');
        d.authentication = crypto.createHash('sha256').update(secret + challenge).digest('base64');
      }
      this.ws.send(JSON.stringify({ op: 1, d }));
    } else if (m.op === 2) {                              // Identified
      this.set({ status: 'on' });
      this.refresh();
      clearInterval(this.timer);
      this.timer = setInterval(() => this.poll(), 1000);
    } else if (m.op === 5) {                              // events
      const t = m.d.eventType, ev = m.d.eventData || {};
      if (t === 'StreamStateChanged') {
        if (!ev.outputActive) { this.lastBytes = null; this.lastBytesAt = 0; }
        this.set({ streaming: ev.outputActive, streamState: ev.outputState, ...(ev.outputActive ? {} : { kbps: null, streamTime: 0 }) });
        this.refresh();
      } else if (t === 'RecordStateChanged') {
        this.set({ recording: ev.outputActive, recordState: ev.outputState, ...(ev.outputActive ? {} : { recPaused: false, recTime: 0 }) });
        this.refresh();
      } else if (t === 'CurrentProgramSceneChanged') this.set({ scene: ev.sceneName });
      else if (t === 'SceneListChanged' || t === 'SceneNameChanged') this.refresh();
    } else if (m.op === 7) {                              // request response
      const p = this.pending.get(m.d.requestId); if (!p) return;
      this.pending.delete(m.d.requestId);
      m.d.requestStatus.result ? p.resolve(m.d.responseData || {}) : p.reject(new Error(m.d.requestStatus.comment || 'failed'));
    }
  }
  req(type, data) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) return reject(new Error('not connected'));
      const requestId = String(++this.id);
      this.pending.set(requestId, { resolve, reject });
      this.ws.send(JSON.stringify({ op: 6, d: { requestType: type, requestId, requestData: data } }));
      setTimeout(() => { if (this.pending.delete(requestId)) reject(new Error('timeout')); }, 5000);
    });
  }
  async refresh() {
    try {
      const [scenes, stream, rec] = await Promise.all([this.req('GetSceneList'), this.req('GetStreamStatus'), this.req('GetRecordStatus')]);
      this.set({
        scenes: (scenes.scenes || []).slice().sort((a, b) => b.sceneIndex - a.sceneIndex).map((s) => s.sceneName),
        scene: scenes.currentProgramSceneName,
        streaming: stream.outputActive, streamTime: stream.outputDuration || 0, dropped: stream.outputSkippedFrames || 0,
        recording: rec.outputActive, recTime: rec.outputDuration || 0, recPaused: rec.outputPaused,
      });
    } catch {}
  }
  async poll() {
    if (!this.state.streaming && !this.state.recording) return;
    try {
      const [stream, rec] = await Promise.all([this.req('GetStreamStatus'), this.req('GetRecordStatus')]);
      const now = Date.now();
      const dt = this.lastBytesAt ? (now - this.lastBytesAt) : 0;
      const kbps = this.lastBytes != null && dt > 200 && stream.outputActive
        ? Math.max(0, Math.round((stream.outputBytes - this.lastBytes) * 8 / dt))
        : null;
      this.lastBytes = stream.outputActive ? stream.outputBytes : null;
      this.lastBytesAt = stream.outputActive ? now : 0;
      this.set({ streaming: stream.outputActive, streamTime: stream.outputDuration || 0, dropped: stream.outputSkippedFrames || 0, kbps,
        recording: rec.outputActive, recTime: rec.outputDuration || 0, recPaused: rec.outputPaused });
    } catch {}
  }
  async command(cmd, arg) {
    const map = { 'stream-start': 'StartStream', 'stream-stop': 'StopStream', 'rec-start': 'StartRecord', 'rec-stop': 'StopRecord', 'rec-pause': 'ToggleRecordPause' };
    try {
      if (cmd === 'scene') await this.req('SetCurrentProgramScene', { sceneName: arg });
      else if (map[cmd]) await this.req(map[cmd]);
      else if (cmd === 'retry') { this.close(); this.connect(); return; }
      setTimeout(() => this.refresh(), 400);
    } catch (e) { this.onState({ ...this.state, error: e.message }); }
  }
}
module.exports = { Obs };
