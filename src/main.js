const { app, BrowserWindow, ipcMain, Menu, Tray, globalShortcut, shell, nativeImage, screen, nativeTheme, systemPreferences } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Obs } = require('./obs');

const HOTKEY = 'Control+Alt+Space';
const CACHE = path.join(app.getPath('userData'), 'cache');
const SETTINGS = path.join(app.getPath('userData'), 'settings.json');
const MEMORY = path.join(app.getPath('userData'), 'memory.json');
const START_HIDDEN = process.argv.includes('--hidden');

app.setAppUserModelId('Deck.Launcher');
if (!app.requestSingleInstanceLock()) { app.quit(); }

let menuOpen = false, blurHiddenAt = 0, shownAt = 0, focusedSinceShow = false;
const last = {};
const obs = new Obs((st) => { last.obs = st; send('obs', st); });   // latest audio / radios / sys message, for a freshly loaded page
let win, tray, live, lastMedia = null, lastWindows = [], quitting = false, visOn = false;
function syncVis() {
  const want = !!win && !win.isDestroyed() && win.isVisible() && (lastMedia?.sessions || []).some((s) => s.status === 'Playing');
  if (want === visOn) return;
  visOn = want;
  liveCmd(want ? 'vis on' : 'vis off');
}
const DEFAULT_CLOCK = { on: true, h24: true, scale: 1.25, bounds: null, seconds: true, style: 'mond', locked: true };
let settings = { clock: { ...DEFAULT_CLOCK }, glowStyle: 'colour', screenLayouts: {}, layoutBounds: {}, showStats: true, showSmart: true, showControls: false, showRail: false, pins: null, hidden: [], shown: [], folders: {}, player: 'mini', allView: 'icons', groupAZ: false, iconSize: 'm', hideOnBlur: true, showAll: false, recent: {}, onTop: false, bounds: null, glass: 'acrylic', startupSet: false };
let memory = null;
function atomicWriteSync(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data);
  try { fs.renameSync(tmp, file); } catch { fs.writeFileSync(file, data); try { fs.unlinkSync(tmp); } catch {} }
}
function readJsonSafe(file) {
  for (const f of [file, file + '.bak']) {
    try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch {}
  }
  return null;
}
try {
  const raw = readJsonSafe(SETTINGS);
  if (raw && typeof raw === 'object') {
    settings = {
      ...settings, ...raw,
      clock: { ...DEFAULT_CLOCK, ...(raw.clock && typeof raw.clock === 'object' ? raw.clock : {}) },
      screenLayouts: { ...(raw.screenLayouts && typeof raw.screenLayouts === 'object' ? raw.screenLayouts : {}) },
      layoutBounds: { ...(raw.layoutBounds && typeof raw.layoutBounds === 'object' ? raw.layoutBounds : {}) },
      recent: { ...(raw.recent && typeof raw.recent === 'object' ? raw.recent : {}) },
      folders: { ...(raw.folders && typeof raw.folders === 'object' ? raw.folders : {}) },
    };
  }
} catch {}
memory = readJsonSafe(MEMORY);
// pin: 'off' | 'top' (above every window) | 'desktop' (lives on the desktop like a widget)
if (settings.snap && !settings.snap.side) settings.snap = { display: settings.snap.display, side: settings.snap.zone === 0 ? 'left' : 'right', rect: settings.snap.rect };
if (!['off', 'top', 'desktop'].includes(settings.pinMode)) settings.pinMode = settings.onTop ? 'top' : 'off';
settings.onTop = settings.pinMode === 'top';
let saveTimer = null, saveDirty = false, memTimer = null, memDirty = false;
const save = () => {
  saveDirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null; saveDirty = false;
    try {
      const json = JSON.stringify(settings, null, 2);
      if (fs.existsSync(SETTINGS)) try { fs.copyFileSync(SETTINGS, SETTINGS + '.bak'); } catch {}
      atomicWriteSync(SETTINGS, json);
    } catch {}
  }, 150);
};
const saveMemory = () => {
  if (!memory) return;
  memDirty = true;
  clearTimeout(memTimer);
  memTimer = setTimeout(() => {
    memTimer = null; memDirty = false;
    try { atomicWriteSync(MEMORY, JSON.stringify(memory)); } catch {}
  }, 250);
};
const flushSave = () => {
  if (saveDirty || saveTimer) {
    clearTimeout(saveTimer); saveTimer = null; saveDirty = false;
    try { atomicWriteSync(SETTINGS, JSON.stringify(settings, null, 2)); } catch {}
  }
  if ((memDirty || memTimer) && memory) {
    clearTimeout(memTimer); memTimer = null; memDirty = false;
    try { atomicWriteSync(MEMORY, JSON.stringify(memory)); } catch {}
  }
};

// Native helper (helper/DeckHelper.exe): windows, media, audio, radios, stats, file search, app scan.
function resolveHelper() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'helper', 'DeckHelper.exe');
  const pub = path.join(__dirname, '..', 'helper', 'bin', 'publish', 'DeckHelper.exe');
  const out = path.join(__dirname, '..', 'helper', 'bin', 'out', 'DeckHelper.exe');
  const hasPub = fs.existsSync(pub), hasOut = fs.existsSync(out);
  if (hasPub && hasOut) return fs.statSync(pub).mtimeMs >= fs.statSync(out).mtimeMs ? pub : out;
  return hasPub ? pub : out;
}
const HELPER = resolveHelper();
const helper = (args) => {
  const p = spawn(HELPER, args, { windowsHide: true });
  p.on('error', (e) => console.error('helper spawn failed:', HELPER, e.message));
  return p;
};
const send = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };

// ---------- installed apps ----------
let appsCache = null, scanning = null;
try { appsCache = JSON.parse(fs.readFileSync(path.join(CACHE, 'apps.json'), 'utf8')); } catch {}

function scanApps() {
  if (scanning) return scanning;
  send('scanning', true);
  scanning = new Promise((resolve) => {
    const p = helper(['scan', CACHE]);
    let out = '', done = false;
    const finish = () => {
      if (done) return; done = true;
      send('scanning', false);
      scanning = null;
      resolve(appsCache);
    };
    p.stdout.on('data', (d) => (out += d));
    p.on('error', finish);
    p.on('close', () => {
      if (out.trim()) {
        try {
          const data = JSON.parse(out.trim());
          data.apps = data.apps || [];
          data.scannedAt = Date.now();
          appsCache = data;
          fs.writeFile(path.join(CACHE, 'apps.json'), JSON.stringify(data), () => {});
          send('apps', data);
        } catch (e) { console.error('apps scan failed', e, out.slice(0, 300)); }
      }
      finish();
    });
  });
  return scanning;
}

// Re-scan automatically whenever apps are installed or removed (Start Menu, Store Packages, local Programs).
const watchers = [];
let scanInterval = null, scanFollowup = null;
function scheduleScan() {
  clearTimeout(scanFollowup);
  clearTimeout(watchDebounce);
  watchDebounce = setTimeout(() => {
    scanApps();
    // Windows sometimes registers shell:AppsFolder entries a few seconds after files land.
    scanFollowup = setTimeout(() => scanApps(), 6000);
  }, 2500);
}
let watchDebounce = null;
function watchStartMenus() {
  const dirs = [
    path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft\\Windows\\Start Menu\\Programs'),
    path.join(app.getPath('appData'), 'Microsoft\\Windows\\Start Menu\\Programs'),
    path.join(app.getPath('home'), 'AppData', 'Local', 'Programs'),
    path.join(app.getPath('home'), 'AppData', 'Local', 'Packages'),
    app.getPath('desktop'),
  ];
  for (const d of dirs) {
    try {
      const recursive = d.includes('Start Menu');
      watchers.push(fs.watch(d, { recursive }, scheduleScan));
    } catch {}
  }
  // Safety refresh every 10 minutes for anything installed outside watched folders.
  scanInterval = setInterval(scanApps, 10 * 60 * 1000);
}

// ---------- HD official music album art pipeline (YouTube Music 600x600 -> iTunes/Deezer 600x600 -> HD YouTube fallback) ----------
const hdArtCache = new Map();     // session key -> dataUrl
const hdArtRetry = new Map();     // session key -> { n, at }
const hdArtPending = new Set();
const HD_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function prepareHdArt(buf, sz) {
  try {
    let img = nativeImage.createFromBuffer(buf);
    if (img.isEmpty()) return null;
    let { width: w, height: h } = img.getSize();
    if (w < 160 || h < 120) return null;
    // Strip standard YouTube 4:3 black letterbox bars on sddefault (640x480) and hqdefault (480x360)
    if (sz === 'sddefault' && w === 640 && h === 480) { img = img.crop({ x: 0, y: 60, width: 640, height: 360 }); w = 640; h = 360; }
    else if (sz === 'hqdefault' && w === 480 && h === 360) { img = img.crop({ x: 0, y: 45, width: 480, height: 270 }); w = 480; h = 270; }
    const maxW = 600;
    if (w > maxW) {
      const nh = Math.max(120, Math.round((h * maxW) / w));
      img = img.resize({ width: maxW, height: nh, quality: 'best' });
    }
    return 'data:image/jpeg;base64,' + img.toJPEG(95).toString('base64');
  } catch { return null; }
}

async function fetchWithTimeout(url, opts = {}, ms = 4500) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(timer); }
}

function needsHdArt(s) {
  if (!s?.title || !s?.key) return false;
  if (!s.art) return true;
  // Always upgrade YouTube / browser thumbnails so songs get crisp 1:1 official YouTube Music / album cover art
  if (/youtube/i.test(`${s.winTitle || ''} ${s.source || ''}`) || !!s.host) return true;
  try {
    const sz = nativeImage.createFromDataURL(s.art).getSize();
    if (Math.min(sz.width, sz.height) >= 320 && Math.abs(sz.width - sz.height) <= 24) return false;
  } catch {}
  return true;
}

const NOISE_LIST = 'official|music|video|audio|lyric|lyrics|visualizer|visualiser|slowed|reverb|sped|up|nightcore|remix|edit|version|hd|4k|uhd|hq|mv|full|song|only|prod|feat|ft|live|topic|vevo|bass|boosted|tiktok|shorts|status|whatsapp|dj|mix|mashup|cover|with';
const NOISE_WORDS = new RegExp(`\\b(${NOISE_LIST})\\b`, 'gi');
const NOISE_TOKEN = new RegExp(`^(${NOISE_LIST})$`, 'i');
function normTokens(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[\(\[][^\)\]]*[\)\]]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !NOISE_TOKEN.test(w))
    .map((w) => w.replace(/w/g, 'v')); // transliteration variants (illawi <-> illavi), after the noise filter
}
function cleanMusicTerms(s) {
  const rawTitle = String(s.title || '')
    .replace(/\s*\|\|\s*.*$/, '')
    .replace(/\s*\|\s*.*$/, '')
    .replace(/\s*[\(\[][^\)\]]*[\)\]]/g, ' ')
    .replace(NOISE_WORDS, ' ')
    .replace(/[^\p{L}\p{N}\s'&\-–—]/gu, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const rawArtist = String(s.artist || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/[^\p{L}\p{N}\s'&]/gu, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const genericChan = /music|chill|beats|lyrics|remix|records|sound|audio|vibe|nation|club|tv|radio|slowed|status|edit|edits|zone|world|archive/i.test(rawArtist);
  const query = !rawArtist || genericChan || rawTitle.toLowerCase().includes(rawArtist.toLowerCase())
    ? rawTitle
    : `${rawTitle} ${rawArtist}`;
  return { rawTitle, rawArtist, query: query.slice(0, 110).trim() };
}
function scoreMusicMatch(qTokens, candTitle, candArtist) {
  if (!qTokens.length) return 0;
  const cTokens = new Set([...normTokens(candTitle), ...normTokens(candArtist)]);
  if (!cTokens.size) return 0;
  let hits = 0;
  for (const t of qTokens) {
    if (cTokens.has(t) || [...cTokens].some((c) => c.length >= 4 && t.length >= 4 && (c.startsWith(t) || t.startsWith(c)))) hits++;
  }
  return hits / qTokens.length;
}

// Tier 1: Official YouTube Music Song search -> crisp 600x600 square album cover (yt3/lh3 googleusercontent)
async function fetchYtMusicCover(query, qTokens) {
  if (!query) return null;
  const r = await fetchWithTimeout('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': HD_UA,
      Origin: 'https://music.youtube.com',
      Referer: 'https://music.youtube.com/',
    },
    body: JSON.stringify({
      context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20260101.01.00', hl: 'en', gl: 'US' } },
      query,
      params: 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D', // Songs tab only -> official square album art
    }),
  }, 4500);
  if (!r.ok) return null;
  const j = await r.json();
  const hits = [];
  const walk = (o) => {
    if (!o || typeof o !== 'object' || hits.length >= 8) return;
    if (o.musicResponsiveListItemRenderer) {
      const m = o.musicResponsiveListItemRenderer;
      const thumbs = m.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
      const bestThumb = thumbs[thumbs.length - 1];
      const cols = (m.flexColumns || []).map((c) => (c.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []).map((x) => x.text).join(''));
      if (bestThumb?.url) hits.push({ title: cols[0] || '', sub: cols[1] || '', url: bestThumb.url, w: bestThumb.width || 0, h: bestThumb.height || 0 });
      return;
    }
    for (const v of Object.values(o)) walk(v);
  };
  walk(j);
  let best = null, bestScore = 0;
  for (const h of hits) {
    const isSquareGoogle = /(yt3|lh3)\.googleusercontent\.com/i.test(h.url) && (!h.w || !h.h || Math.abs(h.w - h.h) <= 12);
    if (!isSquareGoogle) continue;
    const sc = scoreMusicMatch(qTokens, h.title, h.sub);
    if (sc > bestScore) { bestScore = sc; best = h; }
  }
  // Require a real match (>= 50% token overlap, or top hit >= 40% if query has >= 3 tokens)
  const minScore = qTokens.length >= 3 ? 0.4 : 0.5;
  if (!best || bestScore < minScore) return null;
  const hdUrl = best.url.replace(/=w\d+-h\d+[^"\\]*/, '=w600-h600-l95-rj');
  const ir = await fetchWithTimeout(hdUrl, {}, 4000);
  if (!ir.ok) return null;
  return prepareHdArt(Buffer.from(await ir.arrayBuffer()), 'ytmusic');
}

// Tier 2: iTunes + Deezer official 600x600 square album covers
async function fetchStoreCover(query, qTokens) {
  if (!query) return null;
  const minScore = qTokens.length >= 3 ? 0.45 : 0.5;
  try {
    const r = await fetchWithTimeout('https://api.deezer.com/search?limit=5&q=' + encodeURIComponent(query), {}, 3800);
    if (r.ok) {
      const j = await r.json();
      let best = null, bestScore = 0;
      for (const item of j?.data || []) {
        const sc = scoreMusicMatch(qTokens, item.title, item.artist?.name);
        if (sc > bestScore && (item.album?.cover_xl || item.album?.cover_big)) { bestScore = sc; best = item; }
      }
      if (best && bestScore >= minScore) {
        const ir = await fetchWithTimeout(best.album.cover_xl || best.album.cover_big, {}, 4000);
        if (ir.ok) {
          const art = prepareHdArt(Buffer.from(await ir.arrayBuffer()), 'deezer');
          if (art) return art;
        }
      }
    }
  } catch {}
  try {
    const r = await fetchWithTimeout('https://itunes.apple.com/search?media=music&entity=song&limit=5&term=' + encodeURIComponent(query), {}, 3800);
    if (r.ok) {
      const j = await r.json();
      let best = null, bestScore = 0;
      for (const item of j?.results || []) {
        const sc = scoreMusicMatch(qTokens, item.trackName, item.artistName);
        if (sc > bestScore && item.artworkUrl100) { bestScore = sc; best = item; }
      }
      if (best && bestScore >= minScore) {
        const ir = await fetchWithTimeout(best.artworkUrl100.replace(/100x100bb/i, '600x600bb'), {}, 4000);
        if (ir.ok) {
          const art = prepareHdArt(Buffer.from(await ir.arrayBuffer()), 'itunes');
          if (art) return art;
        }
      }
    }
  } catch {}
  return null;
}

// Tier 3: Fallback HD YouTube video thumbnail (for non-music videos: vlogs, podcasts, clips)
async function fetchYtThumbByQuery(query) {
  if (!query) return null;
  const r = await fetchWithTimeout('https://www.youtube.com/results?search_query=' + encodeURIComponent(query), {
    headers: { 'User-Agent': HD_UA, 'Accept-Language': 'en-US,en;q=0.9' },
  }, 4500);
  if (!r.ok) return null;
  const html = await r.text();
  const m = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
  if (!m) return null;
  for (const sz of ['maxresdefault', 'hq720', 'sddefault', 'hqdefault']) {
    const ir = await fetchWithTimeout(`https://i.ytimg.com/vi/${m[1]}/${sz}.jpg`, {}, 3500);
    if (!ir.ok) continue;
    const buf = Buffer.from(await ir.arrayBuffer());
    if (buf.length < 4000) continue;
    const art = prepareHdArt(buf, sz);
    if (art) return art;
  }
  return null;
}

async function resolveHdArt(s) {
  const key = s.key;
  if (settings.onlineArt === false) return;
  if (!key || hdArtCache.has(key) || hdArtPending.has(key) || !needsHdArt(s)) return;
  const retry = hdArtRetry.get(key);
  if (retry && (retry.n >= 3 || Date.now() - retry.at < 7000)) return;
  hdArtPending.add(key);
  try {
    const { rawTitle, query } = cleanMusicTerms(s);
    const qTokens = normTokens(query || s.title);
    const rawQuery = [s.title, s.artist].filter(Boolean).join(' ').slice(0, 120).trim();
    const isYt = /youtube/i.test(`${s.winTitle || ''} ${s.source || ''}`) || !!s.host;

    // 1) Official YouTube Music 600x600 square song artwork FIRST (just like Spotify/YT Music!)
    let art = await fetchYtMusicCover(query || rawTitle, qTokens);
    // 2) Official Deezer / iTunes 600x600 square album artwork
    if (!art) art = await fetchStoreCover(query || rawTitle, qTokens);
    // 3) If still not a matched song (e.g. non-music YouTube video/vlog), upgrade to crisp HD video thumbnail
    if (!art && isYt && rawQuery) {
      art = await fetchYtThumbByQuery(rawQuery);
      if (!art && rawTitle && rawTitle !== rawQuery) art = await fetchYtThumbByQuery(rawTitle);
    }

    if (art) {
      if (hdArtCache.size > 120) hdArtCache.delete(hdArtCache.keys().next().value);
      hdArtCache.set(key, art);
      hdArtRetry.delete(key);
      send('hd-art', { key, art });
    } else {
      hdArtRetry.set(key, { n: (retry?.n || 0) + 1, at: Date.now() });
    }
  } catch {
    hdArtRetry.set(key, { n: (retry?.n || 0) + 1, at: Date.now() });
  } finally {
    hdArtPending.delete(key);
  }
}

function enrichMediaArt(msg) {
  for (const s of msg?.sessions || []) {
    const cached = hdArtCache.get(s.key);
    if (cached) s.art = cached;
    else resolveHdArt(s);
  }
}

// ---------- live helper: open windows + now playing ----------
function ownPids() { return new Set(app.getAppMetrics().map((m) => m.pid)); }
let liveRestartTimer = null;
function startLive() {
  clearTimeout(liveRestartTimer);
  const proc = helper(['live']);
  live = proc;
  visOn = false;
  setTimeout(() => { if (live === proc && win && !win.isDestroyed() && win.isVisible()) { liveCmd('sys on'); syncVis(); } }, 300);
  let buf = '';
  proc.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      if (msg.type === 'windows') {
        const mine = ownPids();
        lastWindows = (msg.list || []).filter((w) => !mine.has(w.pid));
        send('windows', lastWindows);
        obs.setRunning(lastWindows.some((w) => /\\obs(64|32)?\.exe$/i.test(w.exe || '')));
      } else if (msg.type === 'fg') { onForeground(msg);
      } else if (msg.type === 'media') { enrichMediaArt(msg); lastMedia = msg; send('media', msg); syncVis(); }
      else if (msg.type === 'vis') { send('vis', msg); }
      else if (['audio', 'radios', 'sys', 'files', 'notice'].includes(msg.type)) { last[msg.type] = msg; send(msg.type, msg); }
    }
  });
  proc.stderr.on('data', (d) => { const s = String(d).trim(); if (s) console.error('[DeckHelper]', s); });
  const scheduleRestart = () => {
    if (quitting || live !== proc) return;
    live = null;
    liveRestartTimer = setTimeout(() => { if (!quitting) { startLive(); setTimeout(applyPin, 1500); } }, 3000);
  };
  proc.on('error', scheduleRestart);
  proc.on('close', scheduleRestart);
}
// Not pinned → Deck puts itself away when you switch to another app.
// Clicking the desktop, taskbar, tray, Start or a menu doesn't count: those aren't apps.
const NOT_AN_APP = /^(Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd|NotifyIconOverflowWindow|TopLevelWindowForOverflowXamlIsland|Windows\.UI\.Core\.CoreWindow|XamlExplorerHostIslandWindow|Xaml_WindowedPopupClass|#32768|tooltips_class32|ForegroundStaging|MultitaskingViewFrame|TaskSwitcherWnd|Shell_InputSwitchTopLevelWindow)$/;
// ---------- desktop clock (Mond-style): transparent, click-through, lives at the back of the desktop ----------
let clock = null, clockEdit = false, clockPoll = null;
function clockSize() { const s = Math.max(0.6, Math.min(3, Number(settings.clock.scale) || 1.25)); return { width: Math.round(720 * s), height: Math.max(Math.round(215 * s), Math.round(180 * s) + 34) }; }
function clockDefaultBounds() {
  const { width, height } = clockSize();
  let p = null; try { p = screen.screenToDipPoint({ x: 3159, y: 604 }); } catch {}   // where the Mond clock sat
  const inside = p && screen.getAllDisplays().find((d) => p.x >= d.bounds.x && p.x < d.bounds.x + d.bounds.width && p.y >= d.bounds.y && p.y < d.bounds.y + d.bounds.height);
  const d = inside || screen.getPrimaryDisplay(), a = d.workArea;
  const y = inside && p.y > a.y && p.y < a.y + a.height - height ? p.y : a.y + Math.round(a.height * 0.12);
  return { width, height, x: Math.round(a.x + (a.width - width) / 2), y: Math.round(y) };
}
function clockConfig() { return { h24: settings.clock.h24 !== false, scale: Math.max(0.6, Math.min(3, Number(settings.clock.scale) || 1.25)), edit: clockEdit, seconds: settings.clock.seconds !== false, style: settings.clock.style || 'mond', locked: settings.clock.locked !== false }; }
function syncClockPoll() {
  const need = !!clock && !clockEdit && settings.clock.locked === false;
  if (need && !clockPoll) clockPoll = setInterval(checkClockHover, 120);
  else if (!need && clockPoll) { clearInterval(clockPoll); clockPoll = null; }
}
function createClock() {
  if (clock || !settings.clock.on) return;
  let b = settings.clock.bounds;
  const onScreen = b && screen.getAllDisplays().some((d) => { const a = d.workArea; return b.x + b.width / 2 >= a.x && b.x + b.width / 2 < a.x + a.width && b.y >= a.y - 20 && b.y < a.y + a.height; });
  const size = clockSize();
  b = onScreen ? { ...b, ...size } : clockDefaultBounds();
  clock = new BrowserWindow({ ...b, transparent: true, frame: false, resizable: false, movable: true, skipTaskbar: true, focusable: false, hasShadow: false,
    show: false, title: 'Deck clock', backgroundColor: '#00000000', webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: false, backgroundThrottling: true } });
  clock.loadFile(path.join(__dirname, 'clock.html'));
  clock.setIgnoreMouseEvents(true, settings.clock.locked !== false ? undefined : { forward: true });
  clock.once('ready-to-show', () => { if (!clock || clock.isDestroyed()) return; clock.showInactive(); clock.webContents.send('clock-config', clockConfig()); setTimeout(clockToBack, 200); syncClockPoll(); });
  clock.on('minimize', () => setTimeout(() => clock && !clock.isDestroyed() && liveCmd('unmin ' + hwndOf(clock)), 150));       // Win+D: come straight back
  clock.on('moved', () => { if (!clock || clock.isDestroyed()) return; settings.clock.bounds = clock.getBounds(); save(); clockToBack(); });   // wherever you drop it, it stays
  clock.on('closed', () => { clock = null; clockOver = false; clockDragFrom = null; clockResizing = false; syncClockPoll(); });
}
// transparent, non-resizable windows on Windows can ignore size changes: unlock for a moment
function clockSetBounds(b) { if (!clock || clock.isDestroyed()) return; clock.setResizable(true); clock.setBounds(b); clock.setResizable(false); }
function clockToBack() { if (clock && !clock.isDestroyed() && !clockEdit) liveCmd('bottom ' + hwndOf(clock)); }
function destroyClock() { if (clock) { if (!clock.isDestroyed()) clock.destroy(); clock = null; } syncClockPoll(); }
function setClockEdit(on) {
  clockEdit = !!on; if (!clock || clock.isDestroyed()) return;
  if (clockEdit) clock.setIgnoreMouseEvents(false);
  else clock.setIgnoreMouseEvents(true, settings.clock.locked !== false ? undefined : { forward: true });
  clock.setFocusable(clockEdit);
  if (clockEdit) { clock.setAlwaysOnTop(true); clock.show(); } else { clock.setAlwaysOnTop(false); clockToBack(); }
  clock.webContents.send('clock-config', clockConfig());
  syncClockPoll();
}
function applyClock() {
  if (!settings.clock.on) { destroyClock(); return; }
  if (!clock) { createClock(); return; }
  const cur = clock.getBounds(), size = clockSize();
  clockSetBounds({ x: Math.round(cur.x + (cur.width - size.width) / 2), y: cur.y, ...size });   // grow/shrink around its centre
  settings.clock.bounds = clock.getBounds(); save();
  clock.webContents.send('clock-config', clockConfig());
  syncClockPoll();
}

function onForeground(fg) {
  if (clock && /^(Progman|WorkerW)$/.test(fg.cls || '') && clock.isMinimized()) liveCmd('unmin ' + hwndOf(clock));
  if (clock && !clockEdit) setTimeout(clockToBack, 60);
  if (win && settings.pinMode === 'desktop' && /^(Progman|WorkerW)$/.test(fg.cls || '') && (win.isMinimized() || !win.isVisible())) {
    liveCmd('unmin ' + hwndOf(win)); return;
  }
  if (!win || !win.isVisible() || settings.pinMode !== 'off' || !settings.hideOnBlur || menuOpen) return;
  if (!fg.h || NOT_AN_APP.test(fg.cls || '')) return;
  if (ownPids().has(fg.pid) || win.isFocused()) return;
  if (!focusedSinceShow || Date.now() - shownAt < 400) return;
  blurHiddenAt = Date.now(); hideSoft();
}
const liveCmd = (c) => {
  if (typeof c !== 'string' || !live?.stdin?.writable) return;
  const clean = c.replace(/[\r\n]+/g, ' ').trim();
  if (clean) try { live.stdin.write(clean + '\n'); } catch {}
};

// ---------- window ----------
function createWindow() {
  const b = settings.bounds;
  const onScreen = b && screen.getAllDisplays().some((d) => {
    const a = d.workArea; return b.x >= a.x - 50 && b.y >= a.y - 50 && b.x < a.x + a.width && b.y < a.y + a.height;
  });
  win = new BrowserWindow({
    width: 636, height: 860,
    ...(onScreen ? { ...b, width: 636 } : {}),
    maximizable: false, fullscreenable: false, resizable: false,
    frame: false, backgroundColor: '#00000000',
    transparent: true, hasShadow: false, roundedCorners: false,   // see-through: only the boxes are drawn
    show: false, skipTaskbar: true, alwaysOnTop: settings.onTop,
    title: 'Deck', icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: false, backgroundThrottling: false },
  });
  nativeTheme.themeSource = 'dark';
  win.loadFile(path.join(__dirname, 'index.html'));
  win.once('ready-to-show', () => { if (!START_HIDDEN) win.show(); });
  const remember = () => {
    if (win.isMinimized() || win.isMaximized() || applyingLayout) return;
    settings.bounds = win.getBounds();
    const d = screen.getDisplayMatching(settings.bounds);
    settings.layoutBounds[`${d.id}:${activeLayout}`] = settings.bounds;   // each layout remembers its own size on each screen
    save();
  };
  win.on('resized', () => { remember(); checkUnsnap(); });
  // dragged to another screen: use the layout chosen for that screen (if one was)
  win.on('moved', () => { remember(); checkUnsnap(); });
  setTimeout(() => { setLayout(layoutFor(screen.getDisplayMatching(win.getBounds())), null, false, true); if (settings.snap) setTimeout(resnap, 50); else setTimeout(fitHeight, 50); }, 0);
  // a frameless window can still get maximized (double-click on the top bar, Win+Up, snapping): undo it
  win.on('maximize', () => win.unmaximize());
  win.on('enter-full-screen', () => win.setFullScreen(false));
  win.on('focus', () => { focusedSinceShow = true; send('focus', true); });
  win.on('hide', () => { liveCmd('sys off'); syncVis(); });
  win.on('show', () => {
    liveCmd('sys on');
    syncVis();
    shownAt = Date.now();
    focusedSinceShow = win.isFocused();
    if (appsCache && Date.now() - (appsCache.scannedAt || 0) > 3 * 60 * 1000) scanApps();
  });
  // Not pinned → behave like a flyout: clicking another window puts Deck away.
  win.on('blur', () => {
    send('focus', false);
    // pinned to desktop: when you use another app, Deck steps back onto the desktop instead of hiding
    if (settings.pinMode === 'desktop') setTimeout(() => { if (win && !win.isDestroyed() && !win.isFocused() && !menuOpen) liveCmd('bottom ' + hwndOf(win)); }, 120);
  });
  win.on('minimize', () => { if (settings.pinMode === 'desktop') setTimeout(() => win && !win.isDestroyed() && liveCmd('unmin ' + hwndOf(win)), 150); });
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); hideSoft(); } });
}

// ---------- layouts: size + place the window for each layout, remembered per screen ----------
let activeLayout = 'sidebar', applyingLayout = false;
const layoutFor = (d) => settings.screenLayouts[d.id] || 'sidebar';
const LIMITS = {   // min / max window size per layout (Deck's units)
  sidebar: [360, 480, 720, 0], tower: [560, 700, 0, 0], dashboard: [820, 540, 0, 0], spotlight: [560, 320, 960, 820], strip: [900, 240, 0, 460],
};
function defaultBounds(name, d) {
  const a = d.workArea, m = 12;
  const box = (w, h, x, y) => { w = Math.min(w, a.width - 2 * m); h = Math.min(h, a.height - 2 * m); return { width: Math.round(w), height: Math.round(h), x: Math.round(x(w)), y: Math.round(y(h)) }; };
  switch (name) {
    case 'tower': return box(Math.min(1080, a.width), a.height, (w) => a.x + (a.width - w) / 2, () => a.y + m);
    case 'dashboard': return box(1180, 760, (w) => a.x + (a.width - w) / 2, (h) => a.y + (a.height - h) / 2);
    case 'spotlight': return box(680, 460, (w) => a.x + (a.width - w) / 2, () => a.y + a.height * 0.16);
    case 'strip': return box(Math.min(1760, a.width - 2 * m), 300, (w) => a.x + (a.width - w) / 2, (h) => a.y + a.height - h - m);
    default: return box(440, a.height - 2 * m, (w) => a.x + a.width - w - m, () => a.y + m);
  }
}
// apply a layout on a screen: limits, then its remembered size there (or a fresh one)
function setLayout(name, display, reset, keepBounds) {
  name = 'sidebar';   // Deck keeps one fixed size: always the sidebar
  if (!keepBounds || reset) { const d0 = display || screen.getDisplayMatching(win.getBounds()); activeLayout = name; send('layout', name); placeLocked(sideRect(d0, settings.snap?.side || 'right')); return; }
  const d = display || screen.getDisplayMatching(win.getBounds());
  activeLayout = name;
  applyingLayout = true;
  const saved = settings.layoutBounds[`${d.id}:${name}`];
  const fits = saved && screen.getDisplayMatching(saved).id === d.id;
  void saved; void fits;
  setTimeout(() => { applyingLayout = false; }, 300);
  send('layout', name);
}

// ---------- snap to a side: Deck keeps one fixed size and sits on the left or right edge of any screen ----------
const DECK_W = 636;          // window width: the 448px column plus the player band that sticks out on both sides; height fills the screen
const SNAP_GAP = 8;
const sideRect = (d, side) => { const a = d.workArea, g = SNAP_GAP, w = Math.min(DECK_W, a.width - 2 * g); return { x: side === 'left' ? a.x + g : a.x + a.width - w - g, y: a.y + g, width: w, height: a.height - 2 * g }; };
// screens in reading order (left to right, then top to bottom), any number of them
const sortedDisplays = () => screen.getAllDisplays().slice().sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
// the screen Deck was snapped to: by id, else the same monitor under a new id (reconnected), else none
function snapDisplay(s) {
  const all = screen.getAllDisplays();
  return all.find((d) => d.id === s.display)
    || (s.label ? all.find((d) => d.label === s.label && d.size.width === s.size?.w && d.size.height === s.size?.h) : null)
    || null;
}
// the window's size is locked: unlock for a moment to move/resize it, then lock again
function placeLocked(b) { if (!win) return; win.setResizable(true); win.setMinimumSize(1, 1); win.setMaximumSize(100000, 100000); win.setBounds(b); win.setResizable(false); }
function snapInfo() {
  const here = screen.getDisplayMatching(win.getBounds()), all = sortedDisplays(), primary = screen.getPrimaryDisplay().id;
  const s = settings.snap, snapD = s ? snapDisplay(s) : null;
  return { screens: all.map((d, i) => ({ id: d.id, n: i + 1, name: d.label || (d.internal ? 'Built-in display' : ''), primary: d.id === primary, w: Math.round(d.size.width * d.scaleFactor), h: Math.round(d.size.height * d.scaleFactor), scale: d.scaleFactor,
    x: d.bounds.x, y: d.bounds.y, bw: d.bounds.width, bh: d.bounds.height, here: d.id === here.id,
    deckFrac: Math.min(0.45, (DECK_W + SNAP_GAP) / d.workArea.width), on: snapD && snapD.id === d.id ? s.side : null })),
    away: !!s && !snapD };   // snapped to a screen that isn't connected right now
}
let snapping = false;
function snapTo(d, side) {
  if (!d || !['left', 'right'].includes(side)) return false;
  const r = sideRect(d, side);
  snapping = true; applyingLayout = true;
  placeLocked(r);
  settings.snap = { display: d.id, side, rect: r, label: d.label || '', size: { w: d.size.width, h: d.size.height } };
  settings.bounds = r; save();
  send('snap', snapInfo());
  setTimeout(() => { snapping = false; applyingLayout = false; }, 400);
  return true;
}
// dragged away by hand: no longer snapped (the size stays locked)
function checkUnsnap() {
  const s = settings.snap; if (!s || snapping || !win || !snapDisplay(s)) return;
  const b = win.getBounds();
  if (Math.abs(b.x - s.rect.x) > 6 || Math.abs(b.y - s.rect.y) > 6) { settings.snap = null; save(); send('snap', snapInfo()); }
}
// the screen changed (resolution, scaling, taskbar, plugged in or out) or Deck just started: back to its side.
// If its screen is unplugged, Deck waits on the same side of the main screen and goes back when it returns.
function resnap() {
  const s = settings.snap; if (!s || !win) return;
  const d = snapDisplay(s);
  if (!d) {
    const p = screen.getPrimaryDisplay(), r = sideRect(p, s.side);
    snapping = true; applyingLayout = true; placeLocked(r); send('snap', snapInfo());
    setTimeout(() => { snapping = false; applyingLayout = false; }, 400);
    return;
  }
  const r = sideRect(d, s.side), b = win.getBounds();
  if (d.id !== s.display || r.x !== b.x || r.y !== b.y || r.width !== b.width || r.height !== b.height) snapTo(d, s.side);
}
// not fixed to a side: keep the spot, but use the whole height of the screen (first run: the right side)
function fitHeight() {
  if (!win || settings.snap) return;
  if (!settings.bounds) { snapTo(screen.getPrimaryDisplay(), 'right'); return; }
  const b = win.getBounds(), a = screen.getDisplayMatching(b).workArea, h = a.height - 2 * SNAP_GAP;
  if (b.height !== h || b.y !== a.y + SNAP_GAP) placeLocked({ x: b.x, y: a.y + SNAP_GAP, width: b.width, height: h });
}
ipcMain.handle('snap-info', () => (win ? snapInfo() : null));
// the see-through parts beside the column let clicks pass to whatever is behind Deck
ipcMain.on('mouse-through', (_e, on) => { if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(!!on, { forward: true }); });
ipcMain.handle('snap', (_e, displayId, side) => { if (!win) return null; const d = screen.getAllDisplays().find((x) => x.id === Number(displayId)); return snapTo(d, side) ? snapInfo() : null; });
ipcMain.handle('unsnap', () => { if (settings.snap) { settings.snap = null; save(); } return win ? snapInfo() : null; });

// Not pinned to the desktop: open on the screen the mouse is on (same spot relative to that screen).
function followMouse() {
  if (settings.pinMode === 'desktop' || !win) return;
  const cur = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const b = win.getBounds(), here = screen.getDisplayMatching(b);
  if (cur.id === here.id) return;
  if (settings.snap && snapTo(cur, settings.snap.side)) return;   // snapped: same side on that screen
  const fx = (b.x - here.workArea.x) / Math.max(1, here.workArea.width - b.width), fy = (b.y - here.workArea.y) / Math.max(1, here.workArea.height - b.height);
  const w = Math.min(DECK_W, cur.workArea.width), h = cur.workArea.height - 2 * SNAP_GAP;   // always the full height of the screen it lands on
  placeLocked({ x: Math.round(cur.workArea.x + Math.max(0, Math.min(1, fx)) * (cur.workArea.width - w)), y: Math.round(cur.workArea.y + Math.max(0, Math.min(1, fy)) * (cur.workArea.height - h)), width: w, height: h });
}
function showWindow() {
  if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
  if (!win.isVisible()) followMouse();
  send('will-show');
  // Briefly topmost so Windows lets Deck take focus, then back to the user's pin setting.
  win.setAlwaysOnTop(true); win.show(); win.focus(); win.moveTop();
  setTimeout(() => win.setAlwaysOnTop(settings.onTop), 60);
  send('focus-search');
}
function toggleWindow() {
  if (!win) return;
  if (win.isVisible() && win.isFocused()) hideSoft();
  else if (Date.now() - blurHiddenAt < 350) return;   // the click that hid it (tray icon) shouldn't reopen it
  else showWindow();
}
// Fade the page out, then hide the window (so Deck never just blinks away).
let hideTimer = null;
function hideSoft() {
  if (!win || !win.isVisible() || hideTimer) return;
  send('will-hide');
  hideTimer = setTimeout(() => { hideTimer = null; win.hide(); }, 170);
}
const afterLaunch = () => { if (settings.pinMode === 'off') setTimeout(hideSoft, 120); };

const hwndOf = (w) => { const b = w.getNativeWindowHandle(); return (b.length >= 8 ? b.readBigUInt64LE(0) : BigInt(b.readUInt32LE(0))).toString(); };
function applyPin() {
  if (!win) return;
  const mode = settings.pinMode;
  settings.onTop = mode === 'top';
  win.setAlwaysOnTop(mode === 'top');
  if (mode === 'desktop') { if (!win.isVisible()) win.showInactive(); if (!win.isFocused()) liveCmd('bottom ' + hwndOf(win)); }
  send('pin-mode', mode);
}
function setPin(mode) { settings.pinMode = mode; save(); applyPin(); }

// installed: Deck.exe --hidden · dev: electron.exe "<app folder>" --hidden
const loginArgs = () => (app.isPackaged ? ['--hidden'] : [app.getAppPath(), '--hidden']);
function startupEnabled() {
  return app.getLoginItemSettings({ path: process.execPath, args: loginArgs() }).openAtLogin;
}
function setStartup(on) {
  app.setLoginItemSettings({ openAtLogin: on, path: process.execPath, args: loginArgs() });
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png')));
  tray.setToolTip(`Deck  ·  ${HOTKEY.replace(/\+/g, ' + ')}`);
  tray.on('click', toggleWindow);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show Deck', click: showWindow },
    { label: 'Refresh app list', click: () => scanApps() },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
}

// ---------- launching ----------
function launch(id, opts = {}) {
  const a = appsCache?.apps?.find((x) => x.id === id);
  if (opts.admin && a?.exe) {
    spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', `Start-Process -FilePath '${a.exe.replace(/'/g, "''")}' -Verb RunAs`], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('explorer.exe', [`shell:AppsFolder\\${id}`], { detached: true, stdio: 'ignore' }).unref();
  }
  settings.recent[id] = { at: Date.now(), n: (settings.recent[id]?.n || 0) + 1 };
  save(); send('recent', settings.recent);
  afterLaunch();
}

// ---------- IPC ----------
// Settings → Layout: use this layout on the screen Deck is on now (reset = fresh size for that screen)
ipcMain.on('apply-layout', () => {});   // Deck has one fixed size now (snap it to a side instead)
// Windows accent colour for the glow (Vireo teal if Windows doesn't give one)
function accentColor() { try { const c = systemPreferences.getAccentColor(); return c ? '#' + c.slice(0, 6) : '#3DDBB9'; } catch { return '#3DDBB9'; } }
systemPreferences.on?.('accent-color-changed', () => send('accent', accentColor()));
const screenList = () => screen.getAllDisplays().map((d) => ({ id: d.id, w: d.size.width, h: d.size.height, scale: d.scaleFactor }));
ipcMain.handle('init', () => ({ accent: accentColor(), layout: activeLayout, screens: screenList(),
  apps: appsCache, media: lastMedia, windows: lastWindows, audio: last.audio, radios: last.radios, sys: last.sys, obs: last.obs, settings, memory, hotkey: HOTKEY, startup: startupEnabled(),
}));
ipcMain.on('memory', (_e, m) => { if (m && typeof m === 'object') { memory = m; saveMemory(); } });
ipcMain.handle('rescan', () => scanApps());
ipcMain.on('launch', (_e, id, opts) => { if (typeof id === 'string' && id.length) launch(id, opts); });
ipcMain.on('focus-window', (_e, h) => { if (/^-?\d+$/.test(String(h))) { liveCmd('focus ' + h); afterLaunch(); } });
ipcMain.on('web', (_e, q) => {
  if (typeof q !== 'string' || !q.trim()) return;
  shell.openExternal(/^https?:\/\//i.test(q) || (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(q) && !q.includes(' '))
    ? (/^https?:\/\//i.test(q) ? q : 'https://' + q)
    : 'https://www.google.com/search?q=' + encodeURIComponent(q));
  afterLaunch();
});
ipcMain.on('pins', (_e, pins) => { settings.pins = pins; save(); });
ipcMain.on('folders', (_e, f) => { settings.folders = f; save(); });
ipcMain.on('hidden', (_e, hidden) => { settings.hidden = hidden; save(); });
ipcMain.on('shown', (_e, ids) => { settings.shown = ids; save(); });
const MEDIA_CMDS = /^(toggle|next|prev|shuffle|repeat) \d+$|^seek \d+ \d+(\.\d+)?$/;
ipcMain.on('media', (_e, cmd) => { if (typeof cmd === 'string' && MEDIA_CMDS.test(cmd.trim())) liveCmd(cmd.trim()); });
// one channel for the other helper commands (volume, output device, radios, stats, file search, power)
const HELPER_CMDS = /^(vol|mute|mastervol|mastermute|output|radio|sys|files|power) /;
ipcMain.on('helper', (_e, cmd) => { if (typeof cmd === 'string' && !/[\r\n]/.test(cmd) && HELPER_CMDS.test(cmd)) liveCmd(cmd); });
const CLOCK_STYLES = new Set(['mond', 'line', 'big', 'pulse']);
const GLASS_MODES = new Set(['acrylic', 'mica', 'tabbed', 'none']);
ipcMain.handle('set', (_e, key, value) => {
  if (key === 'startup') { setStartup(!!value); return startupEnabled(); }
  if (key === 'pinMode') { const m = ['off', 'top', 'desktop'].includes(value) ? value : 'off'; setPin(m); return m; }
  if (key === 'clockOn') { settings.clock.on = !!value; save(); applyClock(); return settings.clock.on; }
  if (key === 'clockH24') { settings.clock.h24 = !!value; save(); applyClock(); return settings.clock.h24; }
  if (key === 'clockScale') { settings.clock.scale = Math.max(0.6, Math.min(3, Number(value) || 1.25)); save(); applyClock(); return settings.clock.scale; }
  if (key === 'clockEdit') { setClockEdit(value); return clockEdit; }
  if (key === 'clockSeconds') { settings.clock.seconds = !!value; save(); applyClock(); return settings.clock.seconds; }
  if (key === 'clockStyle') { settings.clock.style = CLOCK_STYLES.has(value) ? value : 'mond'; save(); applyClock(); return settings.clock.style; }
  if (key === 'clockLocked') {
    settings.clock.locked = !!value; save();
    if (clock && !clock.isDestroyed()) {
      if (settings.clock.locked) { clockOver = false; clock.setIgnoreMouseEvents(true); clock.webContents.send('clock-hover', false); clockToBack(); }
      else clock.setIgnoreMouseEvents(true, { forward: true });
      clock.webContents.send('clock-config', clockConfig());
    }
    syncClockPoll();
    return settings.clock.locked;
  }
  if (key === 'clockReset') { settings.clock.bounds = null; save(); destroyClock(); createClock(); return true; }
  if (key === 'onTop') { setPin(value ? 'top' : 'off'); return !!value; }
  if (key === 'glass') {
    const g = GLASS_MODES.has(value) ? value : 'acrylic';
    void g;   // the window is see-through now; the setting only changes how solid the boxes are (renderer)
    settings.glass = g; save(); return g;
  }
  settings[key] = value; save();
  return value;
});
ipcMain.handle('ontop', () => { setPin(settings.pinMode === 'top' ? 'off' : 'top'); return settings.onTop; });
ipcMain.on('win', () => hideSoft());   // no taskbar button: minimize and close both tuck Deck into the tray
ipcMain.handle('exe-icon', async (_e, exe) => {
  try { return (await app.getFileIcon(exe, { size: 'large' })).toDataURL(); } catch { return null; }
});

// The menus are drawn by the page (animated); these are the actions behind them.
ipcMain.on('obs', (_e, cmd, arg) => { if (/^(stream-start|stream-stop|rec-start|rec-stop|rec-pause|scene|retry)$/.test(cmd)) obs.command(cmd, arg); });
// the clock page reports when the mouse is over the text: then it can be grabbed and dragged
let clockDragFrom = null, clockResizing = false;
// resize from the clock itself: scale grows/shrinks around its centre, saved when you let go
ipcMain.on('clock-resize', (_e, what, s) => {
  if (!clock) return;
  if (what === 'start') clockResizing = true;
  else if (what === 'scale') {
    clockResizing = true;
    const cur = clock.getBounds(); settings.clock.scale = Math.max(0.6, Math.min(3, Number(s) || 1.25));
    const size = clockSize();
    clockSetBounds({ x: Math.round(cur.x + (cur.width - size.width) / 2), y: cur.y, ...size });
    clock.webContents.send('clock-config', clockConfig());
  } else if (what === 'end') { clockResizing = false; settings.clock.bounds = clock.getBounds(); save(); clockToBack(); send('clock-scale', settings.clock.scale); }
});
ipcMain.on('clock-drag', (_e, what, dx, dy) => {
  if (!clock) return;
  if (what === 'start') clockDragFrom = clock.getPosition();
  else if (what === 'move' && clockDragFrom) clock.setPosition(Math.round(clockDragFrom[0] + dx), Math.round(clockDragFrom[1] + dy));
  else if (what === 'end') { clockDragFrom = null; settings.clock.bounds = clock.getBounds(); save(); clockToBack(); }
});
ipcMain.on('clock-hover', () => {});
// the page tells us where its text is; we watch the cursor and make only that part grabbable
let clockTextRect = null, clockOver = false;
ipcMain.on('clock-rect', (_e, r) => { clockTextRect = r; });
function checkClockHover() {
  if (!clock || clock.isDestroyed() || clockEdit || clockDragFrom || clockResizing || !clockTextRect || !clock.isVisible() || settings.clock.locked !== false) return;   // locked: never grabbable
  const p = screen.getCursorScreenPoint(), b = clock.getBounds(), r = clockTextRect;
  const over = p.x >= b.x + r.x && p.x <= b.x + r.x + r.w && p.y >= b.y + r.y && p.y <= b.y + r.y + r.h;
  if (over === clockOver) return;
  clockOver = over;
  if (over) clock.setIgnoreMouseEvents(false); else clock.setIgnoreMouseEvents(true, { forward: true });
  clock.webContents.send('clock-hover', over);
}
ipcMain.on('menu-state', (_e, open) => { menuOpen = !!open; });
ipcMain.on('show-in-folder', (_e, file) => { if (typeof file === 'string' && file) shell.showItemInFolder(file); });
ipcMain.on('close-windows', (_e, hwnds) => (hwnds || []).forEach((h) => { if (/^-?\d+$/.test(String(h))) liveCmd('close ' + h); }));
ipcMain.on('set-pin', (_e, mode) => { if (['off', 'top', 'desktop'].includes(mode)) setPin(mode); });
ipcMain.on('quit', () => { quitting = true; app.quit(); });
// Windows settings pages only (ms-settings:…), from smart search
ipcMain.on('open-uri', (_e, uri) => { if (typeof uri === 'string' && /^ms-settings:[a-z0-9-]*$/i.test(uri)) { shell.openExternal(uri); afterLaunch(); } });
// files only from the helper's latest search results
ipcMain.on('open-path', (_e, p) => { if (typeof p === 'string' && last.files?.list?.some((f) => f.path === p)) { shell.openPath(p); afterLaunch(); } });

// Start-menu shortcut: Deck shows in Windows search, and the taskbar uses Deck's own icon.
function ensureShortcut() {
  const lnk = path.join(app.getPath('appData'), 'Microsoft\\Windows\\Start Menu\\Programs\\Deck.lnk');
  const want = { target: process.execPath, args: app.isPackaged ? '' : `"${app.getAppPath()}"`, icon: app.isPackaged ? process.execPath : path.join(__dirname, 'assets', 'icon.ico'), iconIndex: 0,
    appUserModelId: 'Deck.Launcher', description: 'Deck launcher', cwd: path.dirname(process.execPath) };
  try {
    const cur = fs.existsSync(lnk) ? shell.readShortcutLink(lnk) : null;
    if (!cur || cur.target !== want.target || cur.args !== want.args || cur.icon !== want.icon) shell.writeShortcutLink(lnk, cur ? 'replace' : 'create', want);
  } catch (e) { console.error('shortcut', e); }
}

app.on('second-instance', showWindow);
app.whenReady().then(() => {
  fs.mkdirSync(CACHE, { recursive: true });
  if (!settings.startupSet || (app.isPackaged && !settings.installedStartupSet)) { setStartup(true); settings.startupSet = true; if (app.isPackaged) settings.installedStartupSet = true; save(); }
  ensureShortcut();
  createWindow();
  createTray();
  globalShortcut.register(HOTKEY, toggleWindow);
  startLive();
  setTimeout(createClock, 1200);
  win.once('ready-to-show', () => setTimeout(applyPin, 800));
  scanApps();
  watchStartMenus();
  const pushScreens = () => { send('screens', screenList()); setTimeout(() => { resnap(); fitHeight(); if (win) send('snap', snapInfo()); }, 300); };
  screen.on('display-added', pushScreens);
  screen.on('display-removed', pushScreens);
  screen.on('display-metrics-changed', pushScreens);
});
app.on('before-quit', () => {
  quitting = true;
  flushSave();
  clearTimeout(liveRestartTimer);
  clearTimeout(watchDebounce);
  clearTimeout(scanFollowup);
  clearInterval(scanInterval);
  for (const w of watchers) try { w.close(); } catch {}
  obs.close();
  destroyClock();
  try { live?.kill(); } catch {}
});
app.on('will-quit', () => globalShortcut.unregisterAll());
