// Deck features on top of the core UI: live stats, quick controls, per-app volume, smart search.
// Uses the core's globals ($, S, cards, renderResults…) — loaded after renderer.js.

let audio = null, radios = null, sys = null;
const pathBase = (p) => (p || '').split(/[\\/]/).pop();

// ---------- live stats (CPU · GPU · RAM · battery) ----------
function renderStats(m) {
  sys = m;
  const box = $('stats'); if (!box) return;
  box.classList.toggle('hidden', !S.showStats);
  const set = (k, pct, text) => {
    const el = box.querySelector(`[data-k="${k}"]`); if (!el) return;
    el.classList.toggle('na', pct == null);
    const bar = el.querySelector('.bar u'); if (bar) bar.style.transform = `scaleX(${Math.max(0.02, Math.min(1, (pct || 0) / 100))})`;
    el.classList.toggle('hot', (pct || 0) >= 85);
    Motion.swapText(el.querySelector('em'), text);
  };
  set('cpu', m.cpu, Math.round(m.cpu) + '%');
  set('gpu', m.gpu, m.gpu == null ? '–' : Math.round(m.gpu) + '%');
  set('ram', m.ram, `${m.ramUsed}/${Math.round(m.ramTotal)} GB`);
}
window.deck.on('sys', renderStats);

// ---------- quick controls ----------
function renderControls() {
  const sec = $('ctrlSec'); if (!sec) return;
  sec.classList.toggle('hidden', !S.showControls || (!audio && !radios));
  const qt = (id, on, available, label) => {
    const b = $(id); b.classList.toggle('on', !!on); b.disabled = !available;
    if (label) b.querySelector('span').textContent = label;
  };
  qt('qtWifi', radios?.wifi === 'On', !!radios?.wifi, 'Wi-Fi');
  qt('qtBt', radios?.bluetooth === 'On', !!radios?.bluetooth, 'Bluetooth');
  const muted = !!audio?.master?.muted;
  qt('qtMute', !muted, !!audio, muted ? 'Muted' : 'Sound');
  $('qtMute').classList.toggle('muted', muted);
  const dev = audio?.devices?.find((d) => d.on);
  $('qtOutName').textContent = dev ? shortDevice(dev.name) : 'Output';
  $('qtOut').disabled = !audio?.devices?.length;
  if (audio && !masterDragging) {
    const v = Math.round((audio.master.vol || 0) * 100);
    $('masterVol').value = v; paintRange($('masterVol')); $('masterPct').textContent = v + '%';
  }
}
// "Speakers (Realtek(R) Audio)" -> "Speakers · Realtek", "SteelSeries Sonar - Gaming (…)" -> "Sonar · Gaming"
function shortDevice(n) {
  const m = n.match(/^(.*?)\s*\((.*)\)\s*$/); let a = m ? m[1] : n, b = m ? m[2] : '';
  a = a.replace(/^SteelSeries\s+/i, ''); b = b.replace(/\(R\)|\(TM\)/gi, '').replace(/High Definition Audio|Virtual Audio Device|Audio/gi, '').replace(/^SteelSeries\s+/i, '').trim();
  return b && !a.toLowerCase().includes(b.toLowerCase().split(' ')[0]) ? `${a} · ${b}` : a;
}
function paintRange(r) { r.style.setProperty('--p', (r.value / (r.max || 100)) * 100 + '%'); }
let masterDragging = false, masterSend = null, masterUnlock = null;
$('masterVol').addEventListener('input', (e) => {
  masterDragging = true; clearTimeout(masterUnlock);
  paintRange(e.target); $('masterPct').textContent = e.target.value + '%';
  clearTimeout(masterSend); masterSend = setTimeout(() => window.deck.helper(`mastervol ${(e.target.value / 100).toFixed(2)}`), 40);
});
$('masterVol').addEventListener('change', (e) => {
  clearTimeout(masterSend);
  window.deck.helper(`mastervol ${(e.target.value / 100).toFixed(2)}`);
  clearTimeout(masterUnlock);
  masterUnlock = setTimeout(() => { masterDragging = false; }, 350);
});
$('qtWifi').onclick = () => window.deck.helper(`radio wifi ${radios?.wifi === 'On' ? 0 : 1}`);
$('qtBt').onclick = () => window.deck.helper(`radio bluetooth ${radios?.bluetooth === 'On' ? 0 : 1}`);
$('qtMute').onclick = () => window.deck.helper(`mastermute ${audio?.master?.muted ? 0 : 1}`);
$('qtOut').onclick = () => {
  const r = $('qtOut').getBoundingClientRect();
  Motion.menu((audio?.devices || []).map((d) => ({ label: shortDevice(d.name), radio: true, checked: d.on, run: () => window.deck.helper(`output ${d.id}`) })), { x: r.left, y: r.bottom + 6 });
};
for (const id of ['qtWifi', 'qtBt', 'qtMute', 'qtOut']) {
  const b = $(id); b.addEventListener('click', () => { b.classList.remove('tap'); void b.offsetWidth; b.classList.add('tap'); });
}

window.deck.on('audio', (m) => { audio = m; renderControls(); for (const c of cards.values()) cardVolume(c); });
window.deck.on('radios', (m) => { radios = m; renderControls(); });
window.deck.on('notice', (m) => toast(m.text));

// ---------- per-app volume on player cards ----------
function cardHost(card) {
  const s = card.s || {}, w = card.where || {};
  return s.host || w.app?.exe || w.win?.exe || null;
}
function cardAudio(card) {
  if (!audio) return null;
  const host = cardHost(card);
  if (host) {
    const found = audio.apps.find((a) => a.host.toLowerCase() === host.toLowerCase() || pathBase(a.host).toLowerCase() === pathBase(host).toLowerCase());
    if (found) return { ...found, isMaster: false };
  }
  return audio.master ? { host: null, vol: audio.master.vol || 0, muted: !!audio.master.muted, isMaster: true } : null;
}
function setupCardVolume(card) {
  const btns = card.el.querySelectorAll('.pvolbtn'), range = card.q('.pvol');
  btns.forEach((btn) => {
    btn.onclick = (e) => { e.stopPropagation(); if (typeof pulseBtn === 'function') pulseBtn(btn); card.el.classList.toggle('volopen'); };
    btn.oncontextmenu = (e) => {
      e.preventDefault(); e.stopPropagation();
      const a = cardAudio(card); if (!a) return;
      if (a.isMaster) window.deck.helper(`mastermute ${a.muted ? 0 : 1}`);
      else window.deck.helper(`mute ${pathBase(a.host)} ${a.muted ? 0 : 1}`);
    };
  });
  let t = null, unlock = null;
  const sendVol = (val, commit) => {
    const a = cardAudio(card);
    if (!a || a.isMaster) {
      window.deck.helper(`mastervol ${val.toFixed(2)}`);
      return;
    }
    const h = pathBase(a.host);
    window.deck.helper(`vol ${h} ${val.toFixed(2)}`);
    if (commit) Brain.rememberVolume(h, val);
  };
  range.addEventListener('input', () => {
    card.volDragging = true; clearTimeout(unlock);
    paintRange(range); card.q('.pvolpct').textContent = range.value + '%';
    const val = range.value / 100;
    clearTimeout(t); t = setTimeout(() => sendVol(val, false), 40);
  });
  range.addEventListener('change', () => {
    clearTimeout(t);
    sendVol(range.value / 100, true);
    clearTimeout(unlock);
    unlock = setTimeout(() => { card.volDragging = false; }, 350);
  });
  range.addEventListener('pointerdown', (e) => e.stopPropagation());
}
function cardVolume(card) {
  const a = cardAudio(card);
  card.el.classList.toggle('novol', !a);
  const btns = card.el.querySelectorAll('.pvolbtn');
  btns.forEach((b) => b.classList.toggle('hidden', !a));
  if (!a) { card.el.classList.remove('volopen'); return; }
  const tip = a.isMaster ? 'System volume (right-click to mute)' : 'App volume (right-click to mute)';
  const isMuted = a.muted || a.vol === 0;
  btns.forEach((b) => { b.title = tip; b.classList.toggle('muted', isMuted); });
  if (!card.volDragging) { const v = Math.round(a.vol * 100); card.q('.pvol').value = v; paintRange(card.q('.pvol')); card.q('.pvolpct').textContent = v + '%'; }
}

function nudgeVolume(card, d) {
  const r = card.q('.pvol'); r.value = Math.max(0, Math.min(100, Number(r.value) + d * 100)); r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change'));
}

// ---------- toast (small calm notice at the bottom) ----------
function toast(text) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = text;
  document.querySelector('.app').appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, 2600);
}

// ---------- smart search ----------
const ICONS = {
  calc: '<svg viewBox="0 0 16 16"><rect x="3" y="1.8" width="10" height="12.4" rx="2"/><path d="M5.5 4.8h5M5.5 8h.01M8 8h.01M10.5 8h.01M5.5 10.8h.01M8 10.8h.01M10.5 10.8h.01"/></svg>',
  conv: '<svg viewBox="0 0 16 16"><path d="M3 5.5h9.5L10 3M13 10.5H3.5L6 13"/></svg>',
  set: '<svg viewBox="0 0 24 24"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>',
  power: '<svg viewBox="0 0 16 16"><path d="M8 2v5.5M4.6 4.2a5 5 0 1 0 6.8 0"/></svg>',
  lock: '<svg viewBox="0 0 16 16"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>',
  moon: '<svg viewBox="0 0 16 16"><path d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5z"/></svg>',
  file: '<svg viewBox="0 0 16 16"><path d="M4 1.8h5l3 3v9.4H4z"/><path d="M9 1.8v3h3"/></svg>',
};

// safe calculator: numbers, + - * / ^ % ( ) — no eval
function calc(src) {
  const s = src.replace(/×/g, '*').replace(/÷/g, '/').replace(/,/g, '');
  if (!/^[\d\s.+\-*/^%()]+$/.test(s) || !/[+\-*/^%]/.test(s.replace(/^\s*-/, '')) || !/\d/.test(s)) return null;
  let i = 0;
  const peek = () => { while (s[i] === ' ') i++; return s[i]; };
  const num = () => { peek(); const m = /^\d*\.?\d+(e[+-]?\d+)?/i.exec(s.slice(i)); if (!m) throw 0; i += m[0].length; return parseFloat(m[0]); };
  const atom = () => { const c = peek(); if (c === '(') { i++; const v = add(); if (peek() !== ')') throw 0; i++; return v; } if (c === '-') { i++; return -atom(); } if (c === '+') { i++; return atom(); } return num(); };
  const pow = () => { let v = atom(); while (peek() === '%') { i++; v = v / 100; } if (peek() === '^') { i++; v = Math.pow(v, pow()); } return v; };
  const mul = () => { let v = pow(); for (;;) { const c = peek(); if (c === '*') { i++; v *= pow(); } else if (c === '/') { i++; v /= pow(); } else return v; } };
  const add = () => { let v = mul(); for (;;) { const c = peek(); if (c === '+') { i++; v += mul(); } else if (c === '-') { i++; v -= mul(); } else return v; } };
  try { const v = add(); if (peek() !== undefined || !isFinite(v)) return null; return +v.toPrecision(12); } catch { return null; }
}
const UNITS = {
  length: { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, inch: 0.0254, inches: 0.0254, ft: 0.3048, feet: 0.3048, foot: 0.3048, yd: 0.9144, mi: 1609.344, mile: 1609.344, miles: 1609.344 },
  mass: { mg: 1e-6, g: 0.001, kg: 1, t: 1000, lb: 0.45359237, lbs: 0.45359237, oz: 0.028349523 },
  data: { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1048576, gib: 1073741824 },
  time: { ms: 0.001, s: 1, sec: 1, min: 60, h: 3600, hr: 3600, hour: 3600, hours: 3600, day: 86400, days: 86400, week: 604800, weeks: 604800 },
  speed: { kmh: 1 / 3.6, 'km/h': 1 / 3.6, mph: 0.44704, 'm/s': 1, knots: 0.514444 },
};
function convert(raw) {
  const m = raw.toLowerCase().match(/^(-?[\d.,]+)\s*([a-z°/]+)\s+(?:in|to|as)\s+([a-z°/]+)$/); if (!m) return null;
  const v = parseFloat(m[1].replace(/,/g, '')); if (!isFinite(v)) return null;
  let a = m[2].replace('°', ''), b = m[3].replace('°', '');
  const T = { c: 'c', celsius: 'c', f: 'f', fahrenheit: 'f', k: 'k', kelvin: 'k' };
  if (T[a] && T[b]) {
    const toC = { c: (x) => x, f: (x) => (x - 32) * 5 / 9, k: (x) => x - 273.15 }[T[a]](v);
    const out = { c: toC, f: toC * 9 / 5 + 32, k: toC + 273.15 }[T[b]];
    return `${+out.toFixed(2)} °${T[b].toUpperCase()}`;
  }
  for (const table of Object.values(UNITS)) if (table[a] && table[b]) return `${+(v * table[a] / table[b]).toPrecision(8)} ${m[3]}`;
  return null;
}
const SETTINGS_PAGES = [
  ['Bluetooth & devices', 'bluetooth', 'bluetooth devices pair headphones'], ['Wi-Fi', 'network-wifi', 'wifi wi-fi wireless internet network'],
  ['Display', 'display', 'display screen resolution brightness scale hdr monitor'], ['Sound', 'sound', 'sound audio volume speakers microphone output input'],
  ['Night light', 'nightlight', 'night light blue light'], ['Personalization', 'personalization', 'personalization theme colors'],
  ['Background', 'personalization-background', 'wallpaper background'], ['Taskbar', 'taskbar', 'taskbar'],
  ['Apps & features', 'appsfeatures', 'apps uninstall programs installed'], ['Startup apps', 'startupapps', 'startup apps boot'],
  ['Default apps', 'defaultapps', 'default apps browser'], ['Storage', 'storagesense', 'storage disk space cleanup'],
  ['Power & battery', 'powersleep', 'power battery sleep energy'], ['Windows Update', 'windowsupdate', 'update windows update'],
  ['Notifications', 'notifications', 'notifications do not disturb focus'], ['Mouse', 'mousetouchpad', 'mouse pointer cursor'],
  ['Keyboard', 'keyboard', 'keyboard typing'], ['Privacy & security', 'privacy', 'privacy security permissions'],
  ['VPN', 'network-vpn', 'vpn'], ['About this PC', 'about', 'about pc specs system info name'],
  ['Date & time', 'dateandtime', 'date time clock timezone'], ['Gaming', 'gaming-gamebar', 'gaming game bar game mode'],
];
const POWER = [
  ['Lock PC', 'lock', 'lock', 'lock'], ['Sleep', 'sleep', 'moon', 'sleep suspend'],
  ['Restart', 'restart', 'power', 'restart reboot'], ['Shut down', 'shutdown', 'power', 'shut down shutdown power off turn off'],
];
let armed = null;   // restart / shutdown need a second press
function smartItems(raw) {
  const q = raw.trim().toLowerCase(), out = [];
  if (!q) return out;
  const c = calc(raw);
  if (c !== null) out.push({ type: 'smart', group: 'Answer', icon: ICONS.calc, label: `= ${c.toLocaleString(undefined, { maximumFractionDigits: 10 })}`, kind: 'Copy', run: () => { navigator.clipboard.writeText(String(c)); toast(`Copied ${c}`); } });
  const cv = convert(raw);
  if (cv) out.push({ type: 'smart', group: 'Answer', icon: ICONS.conv, label: `= ${cv}`, kind: 'Copy', run: () => { navigator.clipboard.writeText(cv); toast(`Copied ${cv}`); } });
  if (q.length >= 3) {
    for (const [label, uri, words] of SETTINGS_PAGES) if (label.toLowerCase().includes(q) || words.split(' ').some((w) => w.startsWith(q)))
      out.push({ type: 'smart', group: 'Settings', icon: ICONS.set, label: `${label} settings`, kind: 'Settings', run: () => window.deck.openUri('ms-settings:' + uri) });
    for (const [label, cmd, ic, words] of POWER) if (words.split(' ').some((w) => w.startsWith(q)) || label.toLowerCase().startsWith(q)) {
      const danger = cmd === 'restart' || cmd === 'shutdown';
      const isArmed = armed && armed.cmd === cmd && Date.now() - armed.at < 4000;
      out.push({ type: 'smart', group: 'Commands', icon: ICONS[ic], label: isArmed ? `Press again to ${label.toLowerCase()}` : label, kind: danger ? (isArmed ? 'Confirm' : 'Asks first') : 'Run', danger: isArmed, keep: danger && !isArmed,
        run: () => {
          if (danger && !isArmed) { armed = { cmd, at: Date.now() }; renderResults(); setTimeout(() => { if (armed?.cmd === cmd) { armed = null; if ($('q').value) renderResults(); } }, 4000); return; }
          armed = null; window.deck.helper(`power ${cmd}`);
        } });
    }
  }
  return out.slice(0, 6);
}
// files come back from the helper a moment later
let fileResults = { q: '', list: [] }, fileTimer = null, fileSeq = 0;
function requestFiles(raw) {
  const q = raw.replace(/[\r\n]+/g, ' ').trim();
  clearTimeout(fileTimer);
  if (q.length < 3 || /^[\d\s.+\-*/^%()]+$/.test(q)) { fileResults = { q, list: [] }; return; }
  if (fileResults.q === q) return;
  fileTimer = setTimeout(() => { const id = String(++fileSeq); fileResults.pending = id; window.deck.helper(`files ${id} ${q}`); fileResults.forQ = q; }, 220);
}
window.deck.on('files', (m) => {
  if (m.id !== fileResults.pending) return;
  fileResults = { q: fileResults.forQ, list: m.list || [] };
  if ($('q').value.trim() === fileResults.q) { const s0 = sel; renderResults(); sel = Math.max(0, Math.min(s0, resultItems.length - 1)); markSel(); }
});
function fileItems(raw) {
  if (fileResults.q !== raw.trim()) return [];
  return fileResults.list.filter((f) => f && f.path).map((f) => ({ type: 'smart', group: 'Files', icon: ICONS.file, fileIcon: f.path, label: f.name || pathBase(f.path), sub: (f.path || '').replace(/\\[^\\]+$/, ''), kind: f.kind || 'File', run: () => window.deck.openPath(f.path), menu: f.path }));
}

// ---------- OBS stream card ----------
let obsState = { status: 'off' }, obsArmed = null;
const hms = (ms) => { const s = Math.floor((ms || 0) / 1000); return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((x) => String(x).padStart(2, '0')).join(':'); };
function renderObs(st) {
  obsState = st || { status: 'off' };
  const sec = $('obsSec'), on = obsState.status === 'on';
  const show = obsState.status !== 'off';
  if (show && sec.classList.contains('hidden')) { sec.classList.remove('hidden'); Motion.anim(sec, [{ opacity: 0, transform: 'translateY(-6px) scale(.98)' }, { opacity: 1, transform: 'none' }], { duration: 420 }); }
  else if (!show) sec.classList.add('hidden');
  sec.classList.toggle('live', !!obsState.streaming); sec.classList.toggle('rec', !!obsState.recording);
  const msg = {
    noserver: 'Remote control is off in OBS. Turn it on in OBS → Tools → WebSocket Server Settings → Enable WebSocket server.',
    authfail: "OBS rejected the password in its own settings. Check OBS → Tools → WebSocket Server Settings.",
  }[obsState.status];
  $('obsMsg').classList.toggle('hidden', !msg); if (msg) $('obsMsg').textContent = msg;
  $('obsBtns').classList.toggle('hidden', !on); $('obsScenes').classList.toggle('hidden', !on || !(obsState.scenes || []).length);
  const sub = !on ? ({ connecting: 'Connecting…', noserver: 'Running · remote control off', authfail: 'Couldn’t sign in' }[obsState.status] || '')
    : obsState.streaming ? `Live${obsState.kbps ? ` · ${(obsState.kbps / 1000).toFixed(1)} Mbps` : ''}${obsState.dropped ? ` · ${obsState.dropped} dropped` : ''}`
    : obsState.recording ? (obsState.recPaused ? 'Recording paused' : 'Recording') : 'Offline · ready';
  Motion.swapText($('obsSub'), sub);
  $('obsLive').classList.toggle('show', !!(obsState.streaming || obsState.recording));
  $('obsTime').textContent = hms(obsState.streaming ? obsState.streamTime : obsState.recTime);
  // buttons (going live / ending a stream need a second press)
  const armed = (k) => obsArmed && obsArmed.k === k && Date.now() - obsArmed.at < 4000;
  const sBtn = $('obsStream'); sBtn.classList.toggle('on', !!obsState.streaming); sBtn.classList.toggle('armed', armed('stream'));
  sBtn.querySelector('span').textContent = armed('stream') ? (obsState.streaming ? 'Press again to end' : 'Press again to go live') : obsState.streaming ? 'End stream' : 'Go live';
  const rBtn = $('obsRec'); rBtn.classList.toggle('on', !!obsState.recording);
  rBtn.querySelector('span').textContent = obsState.recording ? 'Stop recording' : 'Record';
  // scenes
  const box = $('obsScenes'), names = obsState.scenes || [];
  if (box.dataset.sig !== names.join('|')) {
    box.dataset.sig = names.join('|'); box.textContent = '';
    names.forEach((n, i) => {
      const b = document.createElement('button'); b.className = 'scene'; b.textContent = n; b.dataset.name = n; b.style.animationDelay = i * 30 + 'ms';
      b.onclick = () => window.deck.obs('scene', n);
      box.appendChild(b);
    });
  }
  box.querySelectorAll('.scene').forEach((b) => b.classList.toggle('on', b.dataset.name === obsState.scene));
  if (obsState.error) { toast(`OBS: ${obsState.error}`); obsState.error = null; }
  if (typeof updateHeaderStatus === 'function') updateHeaderStatus();
}
$('obsStream').onclick = () => {
  if (!(obsArmed && obsArmed.k === 'stream' && Date.now() - obsArmed.at < 4000)) {
    obsArmed = { k: 'stream', at: Date.now() }; renderObs(obsState);
    setTimeout(() => { if (obsArmed?.k === 'stream') { obsArmed = null; renderObs(obsState); } }, 4000); return;
  }
  obsArmed = null; window.deck.obs(obsState.streaming ? 'stream-stop' : 'stream-start'); renderObs(obsState);
};
$('obsRec').onclick = () => window.deck.obs(obsState.recording ? 'rec-stop' : 'rec-start');
window.deck.on('obs', renderObs);

// ---------- favourites folders ----------
const isFolder = (id) => typeof id === 'string' && id.startsWith('folder:');
function saveFolders() { window.deck.saveFolders(folders); }
function folderTile(fid, i) {
  const f = folders[fid];
  const t = document.createElement('button');
  t.className = 'tile folder' + (firstPaint ? ' enter' : ''); t.dataset.id = fid; t.dataset.k = fid;
  if (firstPaint) t.style.animationDelay = Math.min(i * 18, 260) + 'ms';
  const grid = document.createElement('span'); grid.className = 'fgrid';
  const visible = f.apps.filter((id) => byId.has(id) && !hidden.includes(id));
  visible.slice(0, 4).forEach((id) => grid.appendChild(iconEl(byId.get(id))));
  t.appendChild(grid);
  t.onclick = () => openFolder(fid, t);
  t.oncontextmenu = (e) => { e.preventDefault(); hideTip(); Motion.menu([
    { label: 'Open folder', run: () => openFolder(fid, t) },
    { label: 'Rename', run: () => openFolder(fid, t, true) },
    'sep',
    { label: 'Ungroup (apps go back to Favorites)', run: () => ungroup(fid) },
  ], at(e)); };
  t.onmouseenter = () => showTip(t, f.name, { badge: `${visible.length} app${visible.length === 1 ? '' : 's'}` });
  t.onmouseleave = hideTip;
  return t;
}
function detachFromOtherFolders(appId, keepFid) {
  for (const [k, f] of Object.entries(folders)) {
    if (k === keepFid || !f.apps.includes(appId)) continue;
    f.apps = f.apps.filter((x) => x !== appId);
    if (!f.apps.length) { delete folders[k]; pins = (pins || []).filter((p) => p !== k); if (openFid === k) closeFolder(); }
  }
}
function newFolder(appId) {
  const fid = 'folder:' + Date.now().toString(36);
  pins = pins || [];
  detachFromOtherFolders(appId, fid);
  folders[fid] = { name: 'Folder', apps: [appId] };
  const at = pins.indexOf(appId);
  if (at >= 0) pins.splice(at, 1, fid); else pins.push(fid);
  saveFolders(); savePins();
  setTimeout(() => { const t = document.querySelector(`.tile[data-k="${fid}"]`); if (t) openFolder(fid, t, true); }, 450);
}
function addToFolder(fid, appId) {
  const f = folders[fid]; if (!f || f.apps.includes(appId)) return;
  pins = pins || [];
  detachFromOtherFolders(appId, fid);
  f.apps.push(appId);
  pins = pins.filter((p) => p !== appId);       // it now lives in the folder
  saveFolders(); savePins(); renderAll();
  const t = document.querySelector(`.tile[data-k="${fid}"]`); if (t) { t.classList.remove('gulp'); void t.offsetWidth; t.classList.add('gulp'); }
}
function removeFromFolder(fid, appId) {
  const f = folders[fid]; if (!f) return;
  pins = pins || [];
  f.apps = f.apps.filter((x) => x !== appId);
  const idx = pins.indexOf(fid);
  if (!pins.includes(appId)) pins.splice(idx >= 0 ? idx + 1 : pins.length, 0, appId);
  if (!f.apps.length) { delete folders[fid]; pins = pins.filter((p) => p !== fid); closeFolder(); }
  saveFolders(); savePins();
  if (openFid === fid && folders[fid]) drawFolder(fid);
}
function ungroup(fid) {
  const f = folders[fid]; if (!f) return;
  pins = pins || [];
  const idx = pins.indexOf(fid);
  const toRestore = f.apps.filter((a) => !pins.includes(a));
  if (idx >= 0) pins.splice(idx, 1, ...toRestore);
  else pins.push(...toRestore);
  delete folders[fid]; saveFolders(); savePins(); closeFolder();
}
// a drop on a favourite tile (internal reorder handled by the tile itself)
function dropOnFav(e, targetId) {
  e.preventDefault(); document.body.classList.remove('dragging-app');
  const appId = e.dataTransfer.getData('text/deck-app'); if (!appId || isFolder(appId)) return;
  pins = pins || [];
  if (isFolder(targetId)) { addToFolder(targetId, appId); return; }
  if (pins.includes(appId)) return;                      // reorders are done live while dragging
  const idx = pins.indexOf(targetId);
  pins.splice(idx >= 0 ? idx : pins.length, 0, appId);
  savePins(); refreshStars();
}
const favsBox = $('favs');
favsBox.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/deck-app')) { e.preventDefault(); favsBox.classList.add('drop-zone'); } });
favsBox.addEventListener('dragleave', (e) => { if (!favsBox.contains(e.relatedTarget)) favsBox.classList.remove('drop-zone'); });
favsBox.addEventListener('drop', (e) => {
  favsBox.classList.remove('drop-zone'); document.body.classList.remove('dragging-app');
  if (e.defaultPrevented) return;
  const appId = e.dataTransfer.getData('text/deck-app');
  if (appId && !isFolder(appId) && byId.has(appId) && !(pins || []).includes(appId)) { e.preventDefault(); pin(appId); }
});

// folder popover: zooms out of its tile
let openFid = null;
function openFolder(fid, tile, rename) {
  hideTip(); openFid = fid;
  const pop = $('folderPop'), r = tile.getBoundingClientRect(), app = document.querySelector('.app').getBoundingClientRect();
  pop.style.setProperty('--ox', (r.left + r.width / 2 - app.left) + 'px'); pop.style.setProperty('--oy', (r.top + r.height / 2 - app.top) + 'px');
  drawFolder(fid);
  pop.classList.add('open');
  if (rename) setTimeout(() => { const n = $('folderName'); n.focus(); n.select(); }, 350);
}
function drawFolder(fid) {
  const f = folders[fid]; if (!f) return;
  $('folderName').value = f.name;
  const g = $('folderApps'); g.textContent = '';
  f.apps.filter((id) => byId.has(id) && !hidden.includes(id)).forEach((id, i) => {
    const a = byId.get(id), t = tileFor(a, i);
    t.style.animationDelay = (80 + i * 25) + 'ms'; t.classList.add('fin');
    t.oncontextmenu = (e) => { e.preventDefault(); hideTip(); Motion.menu([
      { label: 'Open', run: () => openApp(id) },
      { label: `Take out of “${f.name}”`, run: () => removeFromFolder(fid, id) },
    ], at(e)); };
    g.appendChild(t);
  });
}
function closeFolder() { $('folderPop').classList.remove('open'); openFid = null; }
$('folderName').addEventListener('input', (e) => { if (!openFid || !folders[openFid]) return; folders[openFid].name = e.target.value.trim() || 'Folder'; saveFolders(); });
$('folderName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.target.blur(); } if (e.key === 'Escape') { e.stopPropagation(); closeFolder(); } });
$('folderName').addEventListener('blur', () => { if (openFid) renderFavs(); });
$('folderPop').addEventListener('pointerdown', (e) => { if (e.target === $('folderPop')) closeFolder(); });

// ---------- keyboard: arrows move through every grid, Enter opens ----------
const NAV = '#favs .tile, #open .odock-item, #all .cell, .qt:not(:disabled), .obs-btn, .scene, #ptrack .pplay, #folderApps .tile';
function navTargets() {
  if ($('folderPop').classList.contains('open')) return [...$('folderPop').querySelectorAll('#folderApps .tile')].filter((el) => el.offsetParent !== null);
  return [...document.querySelectorAll(NAV)].filter((el) => el.offsetParent !== null && !el.closest('.hidden, #folderPop, #settings'));
}
function moveFocus(dir) {
  const items = navTargets(); if (!items.length) return;
  const cur = document.activeElement;
  if (!items.includes(cur)) { items[0].focus(); items[0].scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
  const a = cur.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2;
  let best = null, bestD = Infinity;
  for (const el of items) {
    if (el === cur) continue;
    const b = el.getBoundingClientRect(), bx = b.left + b.width / 2, by = b.top + b.height / 2, dx = bx - ax, dy = by - ay;
    const ok = dir === 'ArrowRight' ? dx > 4 && Math.abs(dy) < a.height * 0.6 : dir === 'ArrowLeft' ? dx < -4 && Math.abs(dy) < a.height * 0.6 : dir === 'ArrowDown' ? dy > 4 : dy < -4;
    if (!ok) continue;
    const d = dir === 'ArrowDown' || dir === 'ArrowUp' ? Math.abs(dy) * 1 + Math.abs(dx) * 2.5 : Math.abs(dx) + Math.abs(dy) * 4;
    if (d < bestD) { bestD = d; best = el; }
  }
  if (!best && dir === 'ArrowUp') { $('q').focus(); return; }
  if (best) { best.focus({ preventScroll: true }); best.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
}
document.addEventListener('keydown', (e) => {
  if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key) || Motion.menuOpen || $('settings').classList.contains('open')) return;
  if (e.target === $('q')) { if (e.key === 'ArrowDown' && !$('q').value) { e.preventDefault(); moveFocus('ArrowDown'); } return; }
  if (e.target.tagName === 'INPUT') return;
  e.preventDefault(); moveFocus(e.key);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openFid && e.target !== $('folderName')) closeFolder(); });

// ---------- snap to a side: every screen, left or right; Deck keeps its size and stays there ----------
const snapPop = $('snapPop'), snapBtn = $('btnSnap');
let snapOpenT = null, snapCloseT = null;
function snapMark(info) {
  snapBtn.classList.toggle('on', !!info && info.screens.some((s) => s.on));
  document.body.classList.toggle('side-right', !!info && info.screens.some((s) => s.on === 'right'));   // mirror: the player sticks out inward
}
function drawSnap(info) {
  snapPop.textContent = '';
  const list = info.screens, snapped = list.some((s) => s.on);
  const head = document.createElement('div'); head.className = 'snap-head';
  const t = document.createElement('b'); t.textContent = 'Where should Deck sit?';
  const sub = document.createElement('span');
  const idle = list.length > 1 ? `${list.length} screens` : 'Left or right';
  sub.textContent = info.away ? 'Its screen is unplugged' : idle;
  head.append(t, sub);
  // a map of the screens exactly as they're arranged in Windows (any number, side by side or stacked)
  const minX = Math.min(...list.map((s) => s.x)), minY = Math.min(...list.map((s) => s.y));
  const W = Math.max(...list.map((s) => s.x + s.bw)) - minX, H = Math.max(...list.map((s) => s.y + s.bh)) - minY;
  const scale = Math.min(Math.max(306, Math.min(560, 306 * (W / H) / 2.2)) / W, 170 / H);   // many screens side by side: the flyout grows wider
  const map = document.createElement('div'); map.className = 'snap-map';
  map.style.width = Math.round(W * scale) + 'px'; map.style.height = Math.round(H * scale) + 'px';
  list.forEach((s, i) => {
    const box = document.createElement('div'); box.className = 'snap-scr' + (s.here ? ' here' : '') + (s.on ? ' snapped' : ''); box.style.setProperty('--i', i);
    const w = s.bw * scale, h = s.bh * scale;
    Object.assign(box.style, { left: (s.x - minX) * scale + 2 + 'px', top: (s.y - minY) * scale + 2 + 'px', width: w - 4 + 'px', height: h - 4 + 'px' });
    const num = document.createElement('i'); num.textContent = s.n;
    const res = document.createElement('em'); res.textContent = `${s.w}×${s.h}`;
    box.append(num); if (w > 64 && h > 40) box.append(res);
    const about = `Screen ${s.n}${s.name ? ' · ' + s.name : ''} · ${s.w} × ${s.h}${s.scale !== 1 ? ` · ${Math.round(s.scale * 100)}%` : ''}${s.primary ? ' · main' : ''}${s.here ? ' · Deck is here' : ''}`;
    for (const side of ['left', 'right']) {
      const b = document.createElement('button'); b.className = 'snap-zone side-' + side + (s.on === side ? ' on' : '');
      b.style.width = `calc(${Math.max(16, s.deckFrac * 100)}% - 3px)`;
      b.setAttribute('aria-label', `Snap Deck to the ${side} of screen ${s.n}`);
      b.onmouseenter = () => { sub.textContent = `${about} · ${side}`; };
      b.onmouseleave = () => { sub.textContent = info.away ? 'Its screen is unplugged' : idle; };
      b.onclick = async (e) => { e.stopPropagation(); b.classList.add('pick'); const r = await window.deck.snap(s.id, side); if (r) { snapMark(r); setTimeout(closeSnap, 160); } };
      box.appendChild(b);
    }
    // (the header line describes the spot under the mouse)
    map.appendChild(box);
  });
  snapPop.append(head, map);
  if (snapped || info.away) {
    const off = document.createElement('button'); off.className = 'snap-off'; off.textContent = 'Unsnap';
    off.onclick = async () => { const r = await window.deck.unsnap(); snapMark(r); closeSnap(); };
    snapPop.appendChild(off);
  }
}
async function openSnap() {
  clearTimeout(snapCloseT);
  if (snapPop.classList.contains('open')) return;
  const info = await window.deck.snapInfo(); if (!info) return;
  hideTip(); Motion.closeMenu(true);
  drawSnap(info);
  const r = snapBtn.getBoundingClientRect(), app = document.querySelector('.app').getBoundingClientRect();
  snapPop.style.top = (r.bottom - app.top + 6) + 'px';
  // keep the flyout inside the window: under the button, never past either edge
  const pw = snapPop.offsetWidth, aw = app.width;
  snapPop.style.right = 'auto';
  snapPop.style.left = Math.max(8, Math.min(r.right - app.left + 40 - pw, aw - pw - 8)) + 'px';
  snapPop.classList.add('open'); snapBtn.classList.add('open');
}
function closeSnap() { clearTimeout(snapOpenT); clearTimeout(snapCloseT); snapPop.classList.remove('open'); snapBtn.classList.remove('open'); }
const snapLeaveSoon = () => { clearTimeout(snapOpenT); clearTimeout(snapCloseT); snapCloseT = setTimeout(() => { if (!snapPop.matches(':hover') && !snapBtn.matches(':hover')) closeSnap(); }, 380); };
snapBtn.addEventListener('mouseenter', () => { clearTimeout(snapCloseT); snapOpenT = setTimeout(openSnap, 320); });
snapBtn.addEventListener('mouseleave', snapLeaveSoon);
snapPop.addEventListener('mouseenter', () => clearTimeout(snapCloseT));
snapPop.addEventListener('mouseleave', snapLeaveSoon);
snapBtn.onclick = () => (snapPop.classList.contains('open') ? closeSnap() : openSnap());
addEventListener('pointerdown', (e) => { if (snapPop.classList.contains('open') && !snapPop.contains(e.target) && !snapBtn.contains(e.target)) closeSnap(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && snapPop.classList.contains('open')) { e.stopPropagation(); closeSnap(); } }, true);
window.deck.on('snap', (info) => { snapMark(info); if (snapPop.classList.contains('open') && info) drawSnap(info); });
window.deck.on('will-hide', closeSnap);
window.deck.snapInfo().then(snapMark).catch(() => {});

// ---------- see-through window: clicks beside the column go to whatever is behind Deck ----------
const SOLID = '.card, #topArea .player:not(.hidden), .menu, .sheet.open, .fpop.open .fpanel, .snappop.open, .toast, .tip.show';
let mouseThrough = false;
const setThrough = (v) => { if (v === mouseThrough) return; mouseThrough = v; window.deck.mouseThrough(v); };
addEventListener('mousemove', (e) => { if (e.buttons) return; setThrough(!(e.target instanceof Element && e.target.closest(SOLID))); });
window.deck.on('will-show', () => { mouseThrough = true; setThrough(false); });

// old background: each box knows how far down the window it starts, so the glows line up across both boxes
const placeGlow = () => document.querySelectorAll('.card').forEach((c) => c.style.setProperty('--oy', -c.offsetTop + 'px'));
{ const ro = new ResizeObserver(placeGlow); document.querySelectorAll('.app, .card, .c-band').forEach((el) => ro.observe(el)); placeGlow(); }

// player peeks: fade only the edge that has another song behind it
{ const tr = $('ptrack');
  const edges = () => { const max = tr.scrollWidth - tr.clientWidth; tr.classList.toggle('more-left', tr.scrollLeft > 2); tr.classList.toggle('more-right', tr.scrollLeft < max - 2); };
  tr.addEventListener('scroll', edges, { passive: true }); new ResizeObserver(edges).observe(tr); new MutationObserver(edges).observe(tr, { childList: true }); edges(); }
