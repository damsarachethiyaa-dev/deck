const $ = (id) => document.getElementById(id);
const fileUrl = (p) => (p ? 'file:///' + p.replace(/\\/g, '/').split('/').map((s, i) => (i === 0 ? s : encodeURIComponent(s))).join('/') : '');
const lc = (s) => (s || '').toLowerCase();
const base = (p) => lc(p).split(/[\\/]/).pop();

let apps = [], byId = new Map(), byExe = new Map();
let pins = null, hidden = [], shown = [], recent = {}, folders = {};
let showAll = false;
let S = { glowStyle: 'colour', showPlayer: true, showObs: true, showSmart: true, showFavs: true, showAllApps: true, cols: 'auto', order: null, showStats: true, onlineArt: true, showControls: false, showRail: false, allView: 'icons', groupAZ: false, iconSize: 'm', hideOnBlur: true, onTop: false, pinMode: 'off', player: 'mini', glass: 'acrylic', showAll: false };
let startupOn = false, hotkeyText = '', screensInfo = [];
let windows = [], running = new Map();   // appKey -> {app?, wins:[], exe, title}
let playingKeys = new Set();
let firstPaint = true;
const applyBody = () => {
  // keep transient + layout classes; the small layouts always use the compact player
  const keep = [...document.body.classList].filter((c) => /^(appear|leaving|dragging-app|two-col|cols-auto|layout-|at-rest|mini-sq)/.test(c));
  const lay = typeof currentLayout === 'string' ? currentLayout : 'sidebar';
  const player = lay === 'strip' ? 'compact' : (S.player || 'mini');
  const designed = !['card', 'compact'].includes(player);
  document.body.className = [S.glass, 'player-' + player, designed ? 'pd' : '', 'size-' + S.iconSize, 'glow-' + (S.glowStyle || 'colour'), S.showRail ? 'rail-on' : '', ...keep].filter(Boolean).join(' ');
  // leaving the Record/Round styles must not leave a stale inline rotation on the square cover
  if (!document.body.classList.contains('player-round')) {
    document.querySelectorAll('#ptrack .mthumb img').forEach((img) => { img.style.transform = ''; });
  }
};

// First-run favourites: tried in order, only if actually installed.
const DEFAULT_PINS = [/^Google Chrome$/, /^Microsoft Edge$/, /^File Explorer$/, /^Spotify/, /^Discord$/, /^Visual Studio Code$/, /^Claude$/,
  /^OBS Studio/, /^Steam$/, /^Terminal$/, /^WhatsApp/, /^Settings$/, /^Calculator$/, /^Photos$/];
const SITES = ['YouTube Music', 'YouTube', 'Spotify', 'SoundCloud', 'Twitch', 'Netflix', 'Prime Video', 'Disney+', 'Crunchyroll', 'Apple Music',
  'Deezer', 'TIDAL', 'Kick', 'Facebook', 'Instagram', 'TikTok', 'Vimeo', 'Twitter', 'Bandcamp', 'Audiomack', 'Anghami'];

// ---------- helpers ----------
function iconEl(app) {
  if (app?.icon) { const i = new Image(); i.src = fileUrl(app.icon); i.alt = ''; i.draggable = false; i.decoding = 'async'; return i; }
  const d = document.createElement('div'); d.className = 'letter'; d.textContent = ((app?.name || '?').match(/[A-Za-z0-9]/) || ['?'])[0].toUpperCase(); return d;
}
const visibleApps = () => apps.filter((a) => !hidden.includes(a.id));

// ---------- curation: All apps shows every real installed app; Windows/CLI utilities stay searchable ----------
const KEEP = /^(file explorer|task manager|snipping tool|terminal|settings|calculator|notepad|paint|photos|camera|clock|media player|microsoft store)$/i;
const JUNK_NAME = new RegExp([
  '^about\\b', '^configure\\b', 'check for updates', '^monitor\\b', 'command line client', 'command prompt', 'module docs',
  'language preferences', 'troubleshooter', '\\binstaller\\b', 'install manager', 'install additional', 'feedback', 'user guide',
  'program directory', '\\bfolder\\b', '\\((x86|arm64)\\)', 'private browsing', '\\bhelper\\b', 'imaging tools', 'global flags',
  '^windbg', 'image manager', '^electron$', '^node\\.js$', '^python [\\d.]+ \\(', '^idle \\(', 'powershell', '^run$', '^recycle bin$',
  '^control panel$', '^git (bash|cmd)$',
].join('|'), 'i');
const INBOX_JUNK = new Set(['get started', 'family', 'dev home', 'click to do', 'quick assist', 'steps recorder', 'character map', 'magnifier',
  'narrator', 'on-screen keyboard', 'voice access', 'live captions', 'windows media player legacy', 'windows backup', 'windows file recovery',
  'windows tools', 'recovery drive', 'remote desktop connection', 'microsoft news', 'power automate', 'microsoft clipchamp',
  'solitaire & casual games', 'windows hdr calibration', 'microsoft whiteboard', 'journal', 'sound recorder', 'weather']);
function whyHidden(a) {
  if (KEEP.test(a.name)) return null;
  const t = lc(a.target);
  if (/^[a-z]:\\windows\\/.test(t) || /\.(msc|cpl)$/.test(t)) return 'Windows tool';
  if (/^[a-z]:\\/.test(t) && !/\.[a-z0-9]{2,4}$/.test(t)) return 'folder';
  if (JUNK_NAME.test(a.name)) return 'helper';
  if (INBOX_JUNK.has(lc(a.name))) return 'built-in';
  return null;
}
const curated = (a) => shown.includes(a.id) || (pins || []).includes(a.id) || !whyHidden(a);
const listedApps = () => visibleApps().filter((a) => showAll || curated(a));
function showInList(id) { if (!shown.includes(id)) shown.push(id); window.deck.saveShown(shown); renderAll(); }
const letterOf = (name) => { const c = (name || '').trim()[0]?.toUpperCase() || '#'; return c >= 'A' && c <= 'Z' ? c : '#'; };

const SHARED_EXES = new Set(['explorer.exe', 'cmd.exe', 'powershell.exe', 'pwsh.exe', 'mmc.exe', 'rundll32.exe', 'conhost.exe', 'chrome_proxy.exe', 'msedge_proxy.exe', 'msedgewebview2.exe']);
function setApps(data) {
  if (!data) return;
  const seen = new Set();
  apps = (data.apps || []).filter((a) => {
    const k = 'n:' + lc(a.name);
    if (a.id === 'Deck.Launcher' || seen.has(a.id) || seen.has(k)) return false;
    seen.add(a.id); seen.add(k); return true;
  });
  byId = new Map(apps.map((a) => [a.id, a]));
  // Group apps by exe: skip generic Windows/proxy hosts, and if multiple apps share an exe (e.g. Vireo + its PWAs), pick the host app itself.
  const exeGroups = new Map();
  for (const a of apps) {
    if (!a.exe) continue;
    const b = base(a.exe);
    if (SHARED_EXES.has(b)) continue;
    const k = lc(a.exe);
    if (!exeGroups.has(k)) exeGroups.set(k, []);
    exeGroups.get(k).push(a);
  }
  byExe = new Map();
  for (const [k, group] of exeGroups) {
    if (group.length === 1) byExe.set(k, group[0]);
    else {
      const stem = base(k).replace(/\.exe$/i, '');
      const best = group.find((a) => lc(a.name) === stem) || group.find((a) => lc(a.name).includes(stem));
      if (best) byExe.set(k, best);
    }
  }
  if (data.user) setUser(data.user);
  if (pins == null) {
    pins = [];
    for (const re of DEFAULT_PINS) { const a = apps.find((x) => re.test(x.name)); if (a && !pins.includes(a.id)) pins.push(a.id); }
    if (pins.length) window.deck.savePins(pins);
  }
  computeRunning();
  renderSmart(); renderFavs(); renderAll();
  updateHeaderStatus();
  if ($('q').value) renderResults();
  if (sessions.length) renderSessions(sessions);
  firstPaint = false;
}
let userProfile = null;
function setUser(u) {
  userProfile = u || {};
  $('userName').textContent = userProfile.name || '';
  if (userProfile.avatar) $('avatar').src = fileUrl(userProfile.avatar);
}
function updateHeaderStatus() {}
function savePins() { window.deck.savePins(pins); renderFavs(); refreshStars(); }
function pin(id) { pins = pins || []; if (!pins.includes(id)) { pins.push(id); savePins(); } }
function unpin(id) { pins = (pins || []).filter((p) => p !== id); savePins(); }
function hideApp(id) {
  shown = shown.filter((x) => x !== id); window.deck.saveShown(shown);
  if (!hidden.includes(id)) hidden.push(id); window.deck.saveHidden(hidden);
  let foldersChanged = false;
  for (const [fid, f] of Object.entries(folders)) {
    if (f.apps.includes(id)) {
      f.apps = f.apps.filter((x) => x !== id);
      foldersChanged = true;
      if (!f.apps.length) { delete folders[fid]; pins = (pins || []).filter((p) => p !== fid); if (typeof closeFolder === 'function' && openFid === fid) closeFolder(); }
      else if (typeof drawFolder === 'function' && openFid === fid) drawFolder(fid);
    }
  }
  if (foldersChanged) window.deck.saveFolders(folders);
  unpin(id); renderAll();
}

// ---------- what's running ----------
function matchWindow(w) {
  if (w.aumid && byId.has(w.aumid)) {
    const a = byId.get(w.aumid);
    if (lc(a.name) !== 'recycle bin') return a;
  }
  if (w.exe && /\\explorer\.exe$/i.test(w.exe)) {
    return byId.get('Microsoft.Windows.Explorer') || apps.find((a) => lc(a.name) === 'file explorer') || null;
  }
  if (w.exe && byExe.has(lc(w.exe))) return byExe.get(lc(w.exe));
  if (w.aumid && w.aumid.includes('!')) {
    const pkg = lc(w.aumid).split('!')[0];
    const a = apps.find((x) => x.id.includes('!') && lc(x.id).split('!')[0] === pkg);
    if (a) return a;
  }
  if (w.exe) {
    const b = base(w.exe);
    if (!SHARED_EXES.has(b)) {
      const cands = apps.filter((a) => a.exe && base(a.exe) === b);
      if (cands.length === 1) return cands[0];
    }
  }
  return null;
}
const IGNORE_EXE = /\\(TextInputHost|ShellExperienceHost|SearchHost|StartMenuExperienceHost|LockApp|ApplicationFrameHost|SystemSettingsBroker|Widgets|WidgetService|CrossDeviceResume)\.exe$/i;
const IGNORE_TITLE = /^(Program Manager|Windows Input Experience|Default IME|MSCTFIME UI|NVIDIA GeForce Overlay|PopupHost)$/i;
function computeRunning() {
  running = new Map();
  for (const w of windows) {
    if (!w.title || IGNORE_TITLE.test(w.title.trim())) continue;
    if (w.exe && IGNORE_EXE.test(w.exe) && !w.aumid) continue;
    const a = matchWindow(w);
    const key = a ? a.id : 'exe:' + lc(w.exe || w.title);
    if (!running.has(key)) running.set(key, { key, app: a, wins: [], exe: w.exe, title: w.title });
    running.get(key).wins.push(w);
  }
}
const runOf = (id) => running.get(id);

// ---------- hover tooltip removed (clean hover without covering icons below) ----------
const showTip = () => {};
const hideTip = () => {};

// ---------- opening ----------
function openApp(id, e, fromQuery) {
  Brain.recordLaunch(id, fromQuery);
  const r = runOf(id);
  if (r && !(e && e.shiftKey)) window.deck.focusWindow(r.wins[0].h);   // already open → switch to it
  else window.deck.launch(id);
  renderSmart();
}
const at = (e) => ({ x: e.clientX, y: e.clientY });
function menuFor(id, e, extra = {}) {
  hideTip();
  const r = runOf(id), a = byId.get(id), hwnds = r ? r.wins.map((w) => w.h) : (extra.hwnds || []);
  const fav = (pins || []).includes(id), file = a?.exe || extra.exe;
  const items = [];
  if (a) items.push({ label: hwnds.length ? 'Open new window' : 'Open', run: () => window.deck.launch(id) });
  if (hwnds.length) items.push({ label: 'Switch to', run: () => window.deck.focusWindow(hwnds[0]) });
  if (a?.exe) items.push({ label: 'Run as administrator', run: () => window.deck.launch(id, { admin: true }) });
  if (file) items.push({ label: 'Open file location', run: () => window.deck.showInFolder(file) });
  if (a) {
    items.push('sep');
    items.push(fav ? { label: 'Remove from Favorites', run: () => unpin(id) } : { label: 'Add to Favorites', run: () => pin(id) });
    for (const [fid, f] of Object.entries(folders)) if (!f.apps.includes(id)) items.push({ label: `Add to “${f.name}”`, run: () => addToFolder(fid, id) });
    const inFolder = Object.entries(folders).find(([, f]) => f.apps.includes(id));
    if (inFolder) items.push({ label: `Take out of “${inFolder[1].name}”`, run: () => removeFromFolder(inFolder[0], id) });
    else items.push({ label: 'New folder with this app', run: () => newFolder(id) });
    if (!curated(a)) items.push({ label: 'Show in All apps', run: () => showInList(id) });
    items.push({ label: 'Hide from Deck', run: () => hideApp(id) });
  }
  if (hwnds.length) { items.push('sep'); items.push({ label: hwnds.length > 1 ? `Close ${hwnds.length} windows` : 'Close window', danger: true, run: () => window.deck.closeWindows(hwnds) }); }
  if (items.length) Motion.menu(items, at(e));
}
function markState(el, key) {
  const r = running.get(key);
  el.classList.toggle('run', !!r);
  el.classList.toggle('multi', !!r && r.wins.length > 1);
  el.classList.toggle('playing', !!key && playingKeys.has(key));
}
function refreshMarks() { document.querySelectorAll('[data-id]').forEach((el) => markState(el, el.dataset.id)); }

function renderSmart() {}

// ---------- favourites ----------
let dragId = null;
function tileFor(a, i) {
  const t = document.createElement('button');
  t.className = 'tile' + (firstPaint ? ' enter' : ''); t.dataset.id = a.id; t.dataset.k = a.id;
  if (firstPaint) t.style.animationDelay = Math.min(i * 18, 260) + 'ms';
  t.appendChild(iconEl(a));
  t.onclick = (e) => openApp(a.id, e);
  if (!t.draggable) { t.draggable = true; t.ondragstart = (e) => { hideTip(); e.dataTransfer.setData('text/deck-app', a.id); document.body.classList.add('dragging-app'); }; t.ondragend = () => document.body.classList.remove('dragging-app'); }
  t.onauxclick = (e) => { if (e.button === 1) window.deck.launch(a.id); };
  t.oncontextmenu = (e) => { e.preventDefault(); menuFor(a.id, e); };
  t.onmouseenter = () => { const r = runOf(a.id); showTip(t, a.name, r ? { run: true, playing: playingKeys.has(a.id), count: r.wins.length } : null); };
  t.onmouseleave = hideTip;
  markState(t, a.id);
  return t;
}
function renderFavs() {
  const g = $('favs');
  if (firstPaint) buildFavs(g); else Motion.flip(g, () => buildFavs(g));
}
function buildFavs(g) {
  g.textContent = '';
  const list = (pins || []).filter((id) => (isFolder(id) ? folders[id] : byId.has(id) && !hidden.includes(id)));
  list.forEach((id, i) => {
    const t = isFolder(id) ? folderTile(id, i) : tileFor(byId.get(id), i);
    t.draggable = true;
    t.ondragstart = (e) => { dragId = id; hideTip(); t.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/deck-app', id); };
    t.ondragend = () => { dragId = null; t.classList.remove('dragging'); savePins(); };
    t.ondragover = (e) => {
      e.preventDefault();
      if (!dragId) { t.classList.add('drop-target'); return; }            // something dragged in from All apps / Open now
      if (dragId === id) return;
      if (isFolder(id) && !isFolder(dragId)) { t.classList.add('drop-target'); return; }   // hovering a folder: drop puts it inside
      const from = (pins || []).indexOf(dragId), to = (pins || []).indexOf(id);
      if (from < 0 || to < 0) return;
      pins.splice(from, 1); pins.splice(to, 0, dragId);
      const dragged = [...g.children].find((c) => c.dataset.id === dragId);
      if (dragged) Motion.flip(g, () => g.insertBefore(dragged, from < to ? t.nextSibling : t), { duration: 300, enter: false });
    };
    t.ondragleave = () => t.classList.remove('drop-target');
    t.ondrop = (e) => { t.classList.remove('drop-target'); dropOnFav(e, id); };
    g.appendChild(t);
  });
  if (!list.length && apps.length) {
    const n = document.createElement('div'); n.className = 'empty-fav'; n.textContent = 'Star any app below to pin it to Favorites.'; g.appendChild(n);
  }
}

// ---------- exe icons cache ----------
const exeIcons = new Map();
function exeIcon(exe) {
  if (!exe) return Promise.resolve(null);
  if (!exeIcons.has(exe)) exeIcons.set(exe, window.deck.exeIcon(exe));
  return exeIcons.get(exe);
}

// ---------- all apps, A–Z ----------
// View options (Settings): icons only | icons + names | list, optional A–Z headers.
function renderAll() {
  const list = listedApps().slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const extra = visibleApps().length - visibleApps().filter(curated).length;
  Motion.count($('allCount'), list.length);
  const moreBtn = $('showAll');
  moreBtn.classList.toggle('hidden', !extra);
  moreBtn.classList.toggle('on', !!showAll);
  moreBtn.innerHTML = showAll
    ? '<svg viewBox="0 0 16 16"><path d="M4.5 10L8 6.5 11.5 10"/></svg><span>Hide tools</span>'
    : `<svg viewBox="0 0 16 16"><path d="M4.5 6.5L8 10l3.5-3.5"/></svg><span>System tools</span><em>${extra}</em>`;
  moreBtn.title = showAll ? 'Hide Windows system tools and utilities' : 'Show Windows system tools and utilities (search always finds them)';
  const box = $('all'); box.textContent = '';
  Motion.resetReveal?.();
  box.className = 'view-' + S.allView + (S.groupAZ ? ' grouped' : '');
  const have = new Set();
  const frag = document.createDocumentFragment();
  if (S.groupAZ) {
    const groups = new Map();
    for (const a of list) { const L = letterOf(a.name); if (!groups.has(L)) groups.set(L, []); groups.get(L).push(a); }
    const order = [...groups.keys()].sort((a, b) => (a === '#') - (b === '#') || a.localeCompare(b));
    for (const L of order) {
      have.add(L);
      const g = document.createElement('div'); g.className = 'group'; g.id = 'g-' + L; g.dataset.anchor = L;
      const h = document.createElement('div'); h.className = 'letterhead'; h.textContent = L; g.appendChild(h);
      const cells = document.createElement('div'); cells.className = 'cells';
      for (const a of groups.get(L)) cells.appendChild(cellFor(a));
      g.appendChild(cells); frag.appendChild(g);
    }
  } else {
    // one continuous grid, still A–Z; the first app of each letter is the rail's jump target
    const cells = document.createElement('div'); cells.className = 'cells';
    const sorted = list.slice().sort((a, b) => (letterOf(a.name) === '#') - (letterOf(b.name) === '#') || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    for (const a of sorted) {
      const c = cellFor(a), L = letterOf(a.name);
      if (!have.has(L)) { have.add(L); c.id = 'g-' + L; c.dataset.anchor = L; }
      cells.appendChild(c);
    }
    frag.appendChild(cells);
  }
  box.appendChild(frag);
  if (!firstPaint) Motion.anim(box, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 380 });
  Motion.reveal($('scroller'), box.querySelectorAll('.cell, .letterhead'));
  renderRail(have);
  onScroll();
}
function cellFor(a) {
  const c = document.createElement('div'); c.className = 'cell'; c.dataset.id = a.id; c.tabIndex = 0; c.draggable = true;
  c.ondragstart = (e) => { hideTip(); e.dataTransfer.setData('text/deck-app', a.id); e.dataTransfer.effectAllowed = 'copy'; document.body.classList.add('dragging-app'); };
  c.ondragend = () => document.body.classList.remove('dragging-app');
  c.onkeydown = (e) => { if (e.key === 'Enter') openApp(a.id, e); };
  const ci = document.createElement('div'); ci.className = 'ci'; ci.appendChild(iconEl(a));
  const s = document.createElement('button'); s.className = 'star';
  s.innerHTML = '<svg viewBox="0 0 16 16"><path d="M8 1.5l1.95 4.05 4.45.62-3.22 3.12.78 4.43L8 11.6l-3.96 2.12.78-4.43L1.6 6.17l4.45-.62z"/></svg>';
  s.onclick = (e) => { e.stopPropagation(); (pins || []).includes(a.id) ? unpin(a.id) : pin(a.id); s.classList.remove('burst'); void s.offsetWidth; s.classList.add('burst'); };
  ci.appendChild(s);
  c.appendChild(ci);
  const n = document.createElement('div'); n.className = 'cname'; n.textContent = a.name; c.appendChild(n);
  setStar(s, a.id);
  c.onclick = (e) => openApp(a.id, e);
  c.onauxclick = (e) => { if (e.button === 1) window.deck.launch(a.id); };
  c.oncontextmenu = (e) => { e.preventDefault(); menuFor(a.id, e); };
  markState(c, a.id);
  return c;
}
function setStar(s, id) { const on = (pins || []).includes(id); s.classList.toggle('on', on); s.title = on ? 'Remove from Favorites' : 'Add to Favorites'; }
function refreshStars() { document.querySelectorAll('.cell').forEach((c) => setStar(c.querySelector('.star'), c.dataset.id)); }

const topIn = (el) => { const sc = $('scroller'); return el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop; };
function renderRail(have) {
  const rail = $('rail'); rail.textContent = '';
  for (const L of [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '#']) {
    const b = document.createElement('button'); b.textContent = L; b.disabled = !have.has(L); b.dataset.l = L;
    b.onclick = () => { const el = $('g-' + L); if (el) $('scroller').scrollTo({ top: topIn(el) - (S.groupAZ ? 2 : 8), behavior: 'smooth' }); };
    rail.appendChild(b);
  }
}
function onScroll() {
  const sc = $('scroller'), all = $('allSec');
  if (!S.showRail || !all || all.offsetParent === null || all.classList.contains('blk-off')) { $('rail').classList.remove('show'); return; }
  const inAll = topIn(all) - sc.scrollTop < sc.clientHeight * 0.6;
  $('rail').classList.toggle('show', inAll && !$('q').value);
  if (!inAll) return;
  let cur = null, curEl = null;
  for (const el of document.querySelectorAll('[data-anchor]')) { if (topIn(el) - sc.scrollTop <= 12) { cur = el.dataset.anchor; curEl = el; } else break; }
  if (S.groupAZ) {
    document.querySelectorAll('.letterhead.stuck').forEach((h) => { if (h.parentNode !== curEl) h.classList.remove('stuck'); });
    if (curEl && topIn(curEl) < sc.scrollTop) curEl.firstChild.classList.add('stuck'); else curEl?.firstChild.classList.remove('stuck');
  }
  document.querySelectorAll('.rail button').forEach((b) => b.classList.toggle('cur', b.dataset.l === cur));
}
$('scroller').addEventListener('scroll', onScroll, { passive: true });

// ---------- search (fuzzy + learned memory ranking) ----------
let sel = 0, resultItems = [];
function score(a, q) {
  const n = lc(a.name); let s = 0;
  if (n === q) s = 100; else if (n.startsWith(q)) s = 80;
  else if (n.split(/[\s\-_.()]+/).some((w) => w.startsWith(q))) s = 62;
  else if (n.split(/[\s\-_.()]+/).filter(Boolean).map((w) => w[0]).join('').startsWith(q)) s = 54;
  else if (n.includes(q)) s = 42;
  else if (q.length > 2 && a.exe && base(a.exe).startsWith(q)) s = 36;
  else s = Brain.fuzzyScore(a.name, q);
  if (!s) return 0;
  s += Brain.searchBoost(a.id, q);
  const r = recent[a.id]; if (r) s += Math.min(8, r.n * 1.5);
  if (running.has(a.id)) s += 4;
  if ((pins || []).includes(a.id)) s += 2;
  return s;
}
function highlight(name, q) {
  const span = document.createElement('span'); span.className = 'rname';
  if (!q) { span.textContent = name; return span; }
  const i = lc(name).indexOf(q);
  if (i < 0) { span.textContent = name; return span; }
  span.append(name.slice(0, i)); const b = document.createElement('b'); b.textContent = name.slice(i, i + q.length); span.append(b, name.slice(i + q.length));
  return span;
}
// ---------- advanced command & search bar (bangs, scope filters, mode pill, fuzzy + memory) ----------
const BANGS = {
  yt:  { name: 'YouTube',   badge: 'YT',  url: (q) => 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q) },
  gh:  { name: 'GitHub',    badge: 'GH',  url: (q) => 'https://github.com/search?q=' + encodeURIComponent(q) },
  g:   { name: 'Google',    badge: 'G',   url: (q) => 'https://www.google.com/search?q=' + encodeURIComponent(q) },
  r:   { name: 'Reddit',    badge: 'R',   url: (q) => 'https://www.reddit.com/search/?q=' + encodeURIComponent(q) },
  w:   { name: 'Wikipedia', badge: 'W',   url: (q) => 'https://en.wikipedia.org/w/index.php?search=' + encodeURIComponent(q) },
  gpt: { name: 'ChatGPT',   badge: 'AI',  url: (q) => 'https://chatgpt.com/?q=' + encodeURIComponent(q) },
};
const SEARCH_SCOPES = [['all', 'All'], ['apps', 'Apps'], ['files', 'Files'], ['cmd', 'Commands'], ['web', 'Web']];
let searchScope = 'all';
const SEARCH_ICO = '<svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>';
function updateSearchMode(raw, hasCalc, hasConv, bang) {
  const el = $('searchMode');
  if (!el) return;
  if (bang) { el.className = 'smode badge'; el.textContent = bang.badge; return; }
  if (hasCalc) { el.className = 'smode badge'; el.textContent = '='; return; }
  if (hasConv) { el.className = 'smode badge'; el.textContent = '⇄'; return; }
  if (raw.startsWith('>')) { el.className = 'smode badge'; el.textContent = '>'; return; }
  if (raw.startsWith('/')) { el.className = 'smode badge'; el.textContent = '/'; return; }
  el.className = 'smode'; el.innerHTML = SEARCH_ICO;
}
function renderSearchChips(searching) {
  const box = $('searchChips');
  if (!box) return;
  box.classList.toggle('show', searching);
  if (!searching) return;
  if (!box.childElementCount) {
    for (const [k, label] of SEARCH_SCOPES) {
      const b = document.createElement('button'); b.className = 'schip'; b.dataset.k = k; b.textContent = label;
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => { searchScope = k; sel = 0; renderResults(); };
      box.appendChild(b);
    }
  }
  box.querySelectorAll('.schip').forEach((b) => b.classList.toggle('on', b.dataset.k === searchScope));
}
let resKeys = new Set();   // rows already on screen: they stay still (or glide), only new ones fade in
function renderResults() {
  const raw = $('q').value.trim(), q = lc(raw);
  const searching = q.length > 0;
  const wasSearching = !$('results').classList.contains('hidden');
  if (!searching) searchScope = 'all';
  $('home').classList.toggle('hidden', searching);
  $('results').classList.toggle('hidden', !searching);
  $('qClear').classList.toggle('show', searching);
  renderSearchChips(searching);
  if (searching !== wasSearching) Motion.anim(searching ? $('results') : $('home'), [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 300 });
  if (!searching) { resKeys = new Set(); updateSearchMode('', false, false, null); onScroll(); return; }
  $('rail').classList.remove('show');

  // Detect quick bangs (yt, gh, g, r, w, gpt) or command/file prefixes (> / /)
  const bm = raw.match(/^(yt|gh|g|r|w|gpt)\s+(.+)$/i);
  const bang = bm ? { ...BANGS[bm[1].toLowerCase()], term: bm[2].trim() } : null;
  const prefixCmd = raw.startsWith('>'), prefixFile = raw.startsWith('/');
  const cleanRaw = (prefixCmd || prefixFile) ? raw.slice(1).trim() : raw;
  const cleanQ = lc(cleanRaw);
  const scope = prefixCmd ? 'cmd' : prefixFile ? 'files' : searchScope;

  const found = (scope === 'all' || scope === 'apps') && !bang && cleanQ
    ? visibleApps().map((a) => [a, score(a, cleanQ)]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1] || a[0].name.localeCompare(b[0].name)).slice(0, 9).map((x) => x[0])
    : [];
  const shown = new Set(found.flatMap((a) => (runOf(a.id)?.wins || []).map((w) => w.h)));
  const wins = (scope === 'all' || scope === 'apps') && !bang && cleanQ
    ? windows.filter((w) => lc(w.title).includes(cleanQ) && !shown.has(w.h)).slice(0, 4)
    : [];
  const smart = !bang ? smartItems(cleanRaw) : [];
  if (scope === 'all' || scope === 'files') requestFiles(cleanRaw);
  const answers = smart.filter((x) => x.group === 'Answer');
  const others = (scope === 'all' || scope === 'cmd') ? smart.filter((x) => x.group !== 'Answer') : [];
  const files = (scope === 'all' || scope === 'files') && !bang ? fileItems(cleanRaw) : [];
  updateSearchMode(raw, answers.some((x) => x.icon === ICONS.calc), answers.some((x) => x.icon === ICONS.conv), bang);

  const webItems = bang
    ? [{ type: 'bang', bang }]
    : (scope === 'all' || scope === 'web') ? [{ type: 'web', q: cleanRaw || raw }] : [];

  resultItems = [...webItems.filter((x) => x.type === 'bang'), ...answers, ...found.map((a) => ({ type: 'app', a })), ...wins.map((w) => ({ type: 'win', w })), ...others, ...files, ...webItems.filter((x) => x.type === 'web')];
  if (!resultItems.length) resultItems = [{ type: 'web', q: cleanRaw || raw }];
  sel = Math.max(0, Math.min(sel, resultItems.length - 1));
  const r = $('results'), prevKeys = resKeys, nextKeys = new Set();
  const keyOf = (it) => it.type === 'app' ? 'a:' + it.a.id : it.type === 'win' ? 'w:' + it.w.h : it.type === 'bang' ? 'b:' + it.bang.name
    : it.type === 'smart' ? 's:' + it.group + ':' + (it.fileIcon || (it.group === 'Answer' ? it.icon : it.label)) : 'web';
  const mark = (el, k) => { el.dataset.k = k; nextKeys.add(k); if (prevKeys.has(k)) el.classList.add('stay'); };
  const build = () => {
  r.textContent = '';
  let lastType = null;
  resultItems.forEach((it, i) => {
    const group = it.type === 'smart' ? it.group : it.type === 'bang' ? 'Quick search' : it.type;
    if (group !== lastType) {
      lastType = group;
      const h = document.createElement('div'); h.className = 'res-head';
      h.textContent = it.type === 'smart' ? it.group : it.type === 'bang' ? 'Quick search' : it.type === 'app' ? 'Apps' : it.type === 'win' ? 'Open windows' : 'Web'; mark(h, 'h:' + h.textContent); r.appendChild(h);
    }
    const row = document.createElement('div');
    row.className = 'row' + (i === sel ? ' sel' : '') + (it.group === 'Answer' ? ' ans-row' : ''); row.dataset.i = i; mark(row, keyOf(it));
    row.style.animationDelay = Math.min(i * 14, 140) + 'ms';
    const kind = document.createElement('span'); kind.className = 'rkind';
    if (it.type === 'app') {
      const run = runOf(it.a.id);
      row.append(iconEl(it.a), highlight(it.a.name, cleanQ));
      kind.textContent = run ? 'Switch' : (pins || []).includes(it.a.id) ? 'Favorite' : 'Open';
      if (run) kind.classList.add('live');
      row.oncontextmenu = (e) => { e.preventDefault(); menuFor(it.a.id, e); };
    } else if (it.type === 'win') {
      const a = matchWindow(it.w);
      if (a) row.appendChild(iconEl(a));
      else {
        const ph = document.createElement('div'); ph.className = 'letter'; ph.textContent = (it.w.title[0] || '?').toUpperCase(); row.appendChild(ph);
        exeIcon(it.w.exe).then((src) => { if (src) { const im = new Image(); im.src = src; ph.replaceWith(im); } });
      }
      row.appendChild(highlight(it.w.title, cleanQ));
      kind.textContent = 'Switch'; kind.classList.add('live');
    } else if (it.type === 'bang') {
      const ic = document.createElement('span'); ic.className = 'webico bangico'; ic.textContent = it.bang.badge; row.appendChild(ic);
      const s = document.createElement('span'); s.className = 'rname'; s.textContent = `Search ${it.bang.name} for “${it.bang.term}”`;
      row.appendChild(s); kind.textContent = it.bang.name;
    } else if (it.type === 'smart') {
      const ic = document.createElement('span'); ic.className = 'webico'; ic.innerHTML = it.icon; row.appendChild(ic);
      if (it.fileIcon) exeIcon(it.fileIcon).then((src) => { if (src) { const im = new Image(); im.src = src; im.className = 'fileico'; ic.replaceWith(im); } });
      const txt = document.createElement('span'); txt.className = 'rtext';
      txt.appendChild(it.group === 'Answer' ? Object.assign(document.createElement('span'), { className: 'rname answer', textContent: it.label }) : highlight(it.label, cleanQ));
      if (it.sub) txt.appendChild(Object.assign(document.createElement('span'), { className: 'rsub', textContent: it.sub }));
      row.appendChild(txt);
      kind.textContent = it.kind; if (it.danger) row.classList.add('danger');
      if (it.menu) row.oncontextmenu = (e) => { e.preventDefault(); Motion.menu([{ label: 'Open', run: () => window.deck.openPath(it.menu) }, { label: 'Open file location', run: () => window.deck.showInFolder(it.menu) }, { label: 'Copy path', run: () => { navigator.clipboard.writeText(it.menu); toast('Path copied'); } }], at(e)); };
    } else {
      row.innerHTML = '<span class="webico"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c-2 2.5-2 8.5 0 11M8 2.5c2 2.5 2 8.5 0 11"/></svg></span>';
      const qv = it.q;
      const looksUrl = (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(qv) && !qv.includes(' ')) || /^https?:\/\//i.test(qv);
      const s = document.createElement('span'); s.className = 'rname'; s.textContent = looksUrl ? `Open ${qv}` : `Search Google for “${qv}”`;
      row.appendChild(s); kind.textContent = looksUrl ? 'Website' : 'Google';
    }
    row.appendChild(kind);
    if (i < 5) { const hk = document.createElement('kbd'); hk.className = 'rhk'; hk.textContent = '⌃' + (i + 1); row.appendChild(hk); }
    row.onclick = (e) => runItem(it, e);
    row.onmousemove = () => { if (sel !== i) { sel = i; markSel(); } };
    r.appendChild(row);
  });
  };
  // while typing, rows that are still there glide to their new place instead of flashing in again
  if (wasSearching && prevKeys.size) Motion.flip(r, build, { duration: 300, enter: false, exitDuration: 130 }); else build();
  resKeys = nextKeys;
}
function markSel() { document.querySelectorAll('.row').forEach((c) => c.classList.toggle('sel', +c.dataset.i === sel)); }
function runItem(it, e) {
  if (!it) return;
  const rawQ = $('q').value.trim();
  if (it.type === 'bang') { Brain.recordQuery(rawQ); window.deck.web(it.bang.url(it.bang.term)); }
  else if (it.type === 'smart') { it.run(); if (it.keep) return; }
  else if (it.type === 'app') openApp(it.a.id, e, rawQ);
  else if (it.type === 'win') window.deck.focusWindow(it.w.h);
  else { Brain.recordQuery(it.q); window.deck.web(it.q); }
  $('q').value = ''; sel = 0; renderResults();
}
$('q').addEventListener('input', () => { sel = 0; renderResults(); });
$('qClear').onclick = () => { $('q').value = ''; sel = 0; renderResults(); $('q').focus(); };
$('q').addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key >= '1' && e.key <= '5' && resultItems.length) {
    const idx = Number(e.key) - 1;
    if (resultItems[idx]) { e.preventDefault(); runItem(resultItems[idx], e); return; }
  }
  if (e.key === 'Tab' && $('q').value.trim()) {
    e.preventDefault();
    const idx = SEARCH_SCOPES.findIndex(([k]) => k === searchScope);
    searchScope = SEARCH_SCOPES[(idx + (e.shiftKey ? -1 : 1) + SEARCH_SCOPES.length) % SEARCH_SCOPES.length][0];
    sel = 0; renderResults(); return;
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault(); if (!resultItems.length) return;
    sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + resultItems.length) % resultItems.length; markSel();
    document.querySelector(`.row[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter' && $('q').value.trim()) { if (!resultItems.length) renderResults(); runItem(resultItems[sel], e); }
  else if (e.key === 'Escape') { if ($('q').value) { $('q').value = ''; renderResults(); } else window.deck.win('close'); }
});

// ---------- now playing ----------
function siteFrom(title) {
  if (!title) return null;
  const exact = SITES.find((s) => lc(s) === lc(title.trim())); if (exact) return exact;
  const parts = title.split(/\s[-–—|·]\s/).map((s) => s.trim());
  for (const p of parts.slice(1)) { const s = SITES.find((x) => lc(x) === lc(p)); if (s) return s; }
  return null;
}
function resolveMedia(m) {
  // 1) a window whose title holds the track → that window's app (+ site from its title)
  if (m.winH) {
    const w = windows.find((x) => x.h === m.winH) || { h: m.winH, title: m.winTitle, exe: m.winExe, aumid: m.winAumid };
    return { app: matchWindow(w), win: w, site: siteFrom(w.title) };
  }
  // 2) sources like msedgewebview2.exe → the app hosting them, and its media-site window if it has one
  if (m.host) {
    const hostWins = windows.filter((w) => lc(w.exe) === lc(m.host));
    const w = hostWins.find((x) => siteFrom(x.title)) || hostWins[0];
    const app = byExe.get(lc(m.host)) || (w && matchWindow(w));
    return { app, win: w, site: w ? siteFrom(w.title) : null, hostName: base(m.host).replace(/\.exe$/, '') };
  }
  // 3) the session's own app id (Spotify, Media Player, ...)
  const app = byId.get(m.source) || matchWindow({ aumid: m.source, exe: null }) || apps.find((a) => a.exe && base(a.exe) === lc(m.source));
  const wins = app ? runOf(app.id)?.wins || [] : [];
  const win = wins.find((w) => siteFrom(w.title)) || wins[0];
  return { app, win, site: win ? siteFrom(win.title) : null };
}
const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
// ---------- music or video? ----------
// Browsers tell Windows "Music" for every tab, so weigh real clues: the app/site, title words, album info, length.
const MUSIC_PLACES = /^(spotify|youtube music|soundcloud|apple music|itunes|deezer|tidal|bandcamp|audiomack|anghami|amazon music|foobar2000|aimp|musicbee|winamp|groove music)$/i;
const VIDEO_PLACES = /^(netflix|prime video|disney\+|crunchyroll|twitch|kick|vlc media player|vlc|potplayer.*|mpv|movies & tv|films & tv|plex|jellyfin.*|hbo max|max|hulu|apple tv)$/i;
const MUSIC_WORDS = /(official (music )?video|official audio|\blyrics?\b|lyric video|\bslowed\b|\breverb\b|\bremix\b|sped up|nightcore|\bft\.|\bfeat\.?\s|\bcover\b|acoustic|instrumental|\bmv\b|\(audio\)|\bvisuali[sz]er\b|\bprod\.)/i;
const VIDEO_WORDS = /(#shorts|shorts?|#\w+.*#\w+|reaction|prank|unboxing|news|interview|\bS\d{1,2}\s?E\d{1,3}\b|\bE\d{1,3}\b|\bep(isode)?\.?\s?\d+|\btrailer\b|full movie|\bvlog\b|gameplay|walkthrough|\breview\b|tutorial|podcast|live ?stream|\bhighlights\b|documentary)/i;
const BROWSER_NAMES = /^(google chrome|chrome|microsoft edge|edge|firefox|brave|opera|vivaldi|zen|zen browser|vireo|arc)$/i;
const MUSIC_EXTRA = /(speed up|phonk|funk|tiktok|ost|song|beat|bass boosted)/i;
function mediaKind(m, where) {
  const place = [where.site, where.app?.name].filter(Boolean);
  let music = 0, video = 0;
  if (place.some((p) => MUSIC_PLACES.test(p))) music += 4;
  if (place.some((p) => VIDEO_PLACES.test(p) && !where.site)) video += 4;
  else if (where.site && VIDEO_PLACES.test(where.site)) video += 4;
  const fromBrowser = !!m.host || /^(chrome|msedge|firefox|brave|opera|zen|vivaldi|msedgewebview2)\.exe$/i.test(m.source || '') || /^(chrome|msedge|firefox)/i.test(m.source || '');
  if (m.ptype === 'Video') video += 3; else if (m.ptype === 'Music' && !fromBrowser) music += 2;
  if (m.album || m.albumArtist || m.trackNo > 0 || (m.genres || []).length) music += 2;
  const text = `${m.title || ''} ${m.artist || ''}`;
  if (MUSIC_WORDS.test(text) || MUSIC_EXTRA.test(text)) music += 2;
  if (VIDEO_WORDS.test(text)) video += 3;
  if (/ - topic$|vevo$/i.test(m.artist || '')) music += 2;
  const d = m.duration || 0;
  if (d > 15 * 60) video += 2;
  else if (d >= 30 && d <= 8 * 60 && (m.artist || MUSIC_WORDS.test(text) || MUSIC_EXTRA.test(text))) music += 2;
  return music > video && music >= 2 ? 'music' : 'video';
}
const artColorCanvas = document.createElement('canvas');
artColorCanvas.width = 20; artColorCanvas.height = 20;
const artColorCtx = artColorCanvas.getContext('2d', { willReadFrequently: true });
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0, s = 0, l = (max + min) / 2;
  if (d) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h, s, l];
}
function hslToRgb(h, s, l) {
  h = ((h % 1) + 1) % 1;
  if (!s) { const v = Math.round(l * 255); return [v, v, v]; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const hue = (t) => { t = ((t % 1) + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [Math.round(hue(h + 1 / 3) * 255), Math.round(hue(h) * 255), Math.round(hue(h - 1 / 3) * 255)];
}
function extractArtPalette(img) {
  try {
    artColorCtx.clearRect(0, 0, 20, 20);
    artColorCtx.drawImage(img, 0, 0, 20, 20);
    const data = artColorCtx.getImageData(0, 0, 20, 20).data;
    // Bucket pixels into 12 hue slices so we find both the primary dominant vibrant hue and a rich secondary hue
    const bins = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
    let avgR = 0, avgG = 0, avgB = 0, n = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 140) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      avgR += r; avgG += g; avgB += b; n++;
      const [h, s, l] = rgbToHsl(r, g, b);
      if (l < 0.14 || l > 0.9 || s < 0.22) continue;
      const w = (0.35 + s * s * 1.8) * (1 - Math.abs(l - 0.52) * 1.15);
      const bi = Math.min(11, Math.floor(h * 12));
      bins[bi].w += w; bins[bi].r += r * w; bins[bi].g += g * w; bins[bi].b += b * w;
    }
    const ranked = bins.map((b, i) => ({ ...b, i })).filter((b) => b.w > 0.45).sort((a, b) => b.w - a.w);
    const polish = (r, g, b) => {
      let [h, s, l] = rgbToHsl(r, g, b);
      s = Math.min(0.86, Math.max(s, 0.58));
      l = Math.min(0.68, Math.max(0.52, l));
      return hslToRgb(h, s, l);
    };
    let c1, c2;
    if (ranked.length) {
      const top = ranked[0];
      c1 = polish(top.r / top.w, top.g / top.w, top.b / top.w);
      const sec = ranked.find((b) => Math.min(Math.abs(b.i - top.i), 12 - Math.abs(b.i - top.i)) >= 2 && b.w > top.w * 0.18);
      if (sec) {
        c2 = polish(sec.r / sec.w, sec.g / sec.w, sec.b / sec.w);
      } else {
        const [h, s, l] = rgbToHsl(c1[0], c1[1], c1[2]);
        c2 = hslToRgb(h + 0.09, Math.min(0.82, s * 0.92), Math.min(0.74, l + 0.08));
      }
    } else {
      // Monochrome / black-and-white artwork -> crisp clean silver-white instead of muddy tint
      c1 = [226, 232, 240]; c2 = [196, 204, 216];
    }
    return { rgb1: `${c1[0]}, ${c1[1]}, ${c1[2]}`, rgb2: `${c2[0]}, ${c2[1]}, ${c2[2]}` };
  } catch { return { rgb1: '125, 211, 252', rgb2: '167, 139, 250' }; }
}
function syncPlayerHalo() {
  const pl = $('player'); if (!pl) return;
  const active = [...cards.values()].find((c) => c.s?.status === 'Playing' && c.palette)
    || [...cards.values()].find((c) => c.palette);
  if (active?.palette) {
    pl.classList.add('has-halo');
    pl.style.setProperty('--art-c', `rgb(${active.palette.rgb1})`);
    pl.style.setProperty('--art-c2', `rgb(${active.palette.rgb2})`);
  } else {
    pl.classList.remove('has-halo');
    pl.style.removeProperty('--art-c');
    pl.style.removeProperty('--art-c2');
  }
}
const KIND_ICON = {
  music: '<svg viewBox="0 0 16 16"><path d="M6 2.5l7-1.5v9.2a2.2 2.2 0 1 1-1.4-2V4.3L7.4 5.2v6.9a2.2 2.2 0 1 1-1.4-2z"/></svg>',
  video: '<svg viewBox="0 0 16 16"><path d="M2 4.2C2 3.5 2.5 3 3.2 3h6.6c.7 0 1.2.5 1.2 1.2v7.6c0 .7-.5 1.2-1.2 1.2H3.2C2.5 13 2 12.5 2 11.8zM12 6.5l3-1.8v6.6l-3-1.8z"/></svg>',
};
// Crystal-clear vector platform/app brand icons for the Mini player header
const BRAND_SVG = {
  spotify: '<svg viewBox="0 0 24 24" class="brand-ic brand-spotify" shape-rendering="geometricPrecision"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.6 14.4a.75.75 0 0 1-1.03.25c-2.82-1.72-6.37-2.11-10.55-1.15a.75.75 0 1 1-.34-1.46c4.58-1.05 8.5-.6 11.67 1.34.35.21.46.67.25 1.02zm1.23-2.73a.94.94 0 0 1-1.29.31c-3.23-1.99-8.15-2.56-11.97-1.4a.94.94 0 0 1-.54-1.8c4.36-1.32 9.79-.68 13.49 1.6.44.27.58.85.31 1.29zm.11-2.84C14.07 8.53 7.68 8.32 3.98 9.44a1.12 1.12 0 1 1-.65-2.15c4.25-1.29 11.31-1.04 15.77 1.61a1.12 1.12 0 0 1-1.16 1.93z"/></svg>',
  'youtube music': '<svg viewBox="0 0 24 24" class="brand-ic brand-yt" shape-rendering="geometricPrecision"><circle cx="12" cy="12" r="10" fill="currentColor"/><circle cx="12" cy="12" r="6.2" fill="none" stroke="#111216" stroke-width="1.4"/><path fill="#111216" d="M10 8.8l5.6 3.2-5.6 3.2z"/></svg>',
  youtube: '<svg viewBox="0 0 24 24" class="brand-ic brand-yt" shape-rendering="geometricPrecision"><rect x="2" y="5" width="20" height="14" rx="4.2" fill="currentColor"/><path fill="#111216" d="M10 8.7l5.8 3.3-5.8 3.3z"/></svg>',
  soundcloud: '<svg viewBox="0 0 24 24" class="brand-ic brand-sc" shape-rendering="geometricPrecision"><path fill="currentColor" d="M17.5 10.5c-.4 0-.8.08-1.15.22A4.8 4.8 0 0 0 11.6 7c-.45 0-.88.07-1.28.18-.2.06-.32.24-.32.45v9.12c0 .25.2.45.45.45h7.05a3.35 3.35 0 0 0 0-6.7zM7.6 9.3c-.33 0-.6.27-.6.6v6.7c0 .33.27.6.6.6s.6-.27.6-.6V9.9c0-.33-.27-.6-.6-.6zm-2.4 1.6c-.33 0-.6.27-.6.6v5.1c0 .33.27.6.6.6s.6-.27.6-.6v-5.1c0-.33-.27-.6-.6-.6zM2.8 12.6c-.33 0-.6.27-.6.6v3.4c0 .33.27.6.6.6s.6-.27.6-.6v-3.4c0-.33-.27-.6-.6-.6z"/></svg>',
  'apple music': '<svg viewBox="0 0 24 24" class="brand-ic brand-am" shape-rendering="geometricPrecision"><path fill="currentColor" d="M18.5 3.2l-9.2 1.9a1.2 1.2 0 0 0-.95 1.17v9.48a3.2 3.2 0 1 0 1.9 2.92V10.1l7.35-1.5v5.15a3.2 3.2 0 1 0 1.9 2.92V4.37c0-.76-.7-1.33-1.0-1.17z"/></svg>',
  twitch: '<svg viewBox="0 0 24 24" class="brand-ic" shape-rendering="geometricPrecision"><path fill="currentColor" d="M4.3 3L3 6.4v12.8h4.5V22l2.8-2.8h3.6L20 13.1V3H4.3zm13.8 9.2l-2.7 2.7h-4.3l-2.4 2.4v-2.4H5.8V4.9h12.3v7.3zM14.5 7.5h1.8v4.8h-1.8zm-4.4 0h1.8v4.8h-1.8z"/></svg>',
  netflix: '<svg viewBox="0 0 24 24" class="brand-ic" shape-rendering="geometricPrecision"><path fill="currentColor" d="M6.5 3h3.2l4.6 12.6V3h3.2v18h-3.1L9.7 8.4V21H6.5z"/></svg>',
  vlc: '<svg viewBox="0 0 24 24" class="brand-ic" shape-rendering="geometricPrecision"><path fill="currentColor" d="M10.4 3h3.2l3.8 14h2.1c.6 0 1 .4 1 1v2c0 .6-.4 1-1 1h-15c-.6 0-1-.4-1-1v-2c0-.6.4-1 1-1h2.1L10.4 3zm-.3 7.5h3.8l-.6-2.3h-2.6l-.6 2.3zm-1.1 4.2h6l-.6-2.2H9.6l-.6 2.2z"/></svg>',
};
function appLogoHtml(where, s, kind) {
  const keys = [where.site, where.app?.name, where.hostName, (s.source || '').replace(/\.exe$/i, '')].filter(Boolean).map((x) => lc(x));
  for (const k of keys) {
    if (BRAND_SVG[k]) return BRAND_SVG[k];
    if (k.includes('spotify')) return BRAND_SVG.spotify;
    if (k.includes('youtube music')) return BRAND_SVG['youtube music'];
    if (k.includes('youtube')) return BRAND_SVG.youtube;
    if (k.includes('soundcloud')) return BRAND_SVG.soundcloud;
    if (k.includes('apple music') || k.includes('itunes')) return BRAND_SVG['apple music'];
    if (k.includes('twitch')) return BRAND_SVG.twitch;
    if (k.includes('netflix')) return BRAND_SVG.netflix;
    if (k.includes('vlc')) return BRAND_SVG.vlc;
  }
  if (where.app?.icon) return `<img class="brand-img" src="${fileUrl(where.app.icon)}" alt="" />`;
  return KIND_ICON[kind];
}
// Smart song title & artist cleanup: strips noisy YouTube/video tags and extracts real artist when embedded in title
function parseSongMeta(s) {
  let title = (s.title || '').trim();
  let artist = (s.artist || '').trim();
  const album = (s.album || '').trim();
  if (!title) return { title: 'Unknown', artist: [artist, album].filter(Boolean).join(' — ') };
  // Strip common YouTube / video noise while keeping remix/slowed/live labels
  title = title
    .replace(/\s*[\(\[]\s*(official\s*(music\s*)?(video|audio|lyric\s*video|visuali[sz]er|mv)|lyrics?|lyric\s*video|hd|4k|uhd|hq|full\s*song|audio\s*only|music\s*video)\s*[\)\]]/gi, '')
    .replace(/\s*\|\|\s*.*$/, '')
    .replace(/\s*\|\s*.*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  // Clean VEVO / YouTube Topic suffixes on artist
  artist = artist
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/([a-z])([A-Z])/g, (m, a, b) => (s.artist && /vevo$/i.test(s.artist) ? `${a} ${b}` : m))
    .trim();
  // If title is "Artist - Song" (e.g. YouTube) split cleanly into Song Title + Artist
  const dash = title.match(/^([^–—\-|]{2,36}?)\s+[\-–—]\s+(.{2,})$/);
  if (dash) {
    const left = dash[1].trim(), right = dash[2].trim();
    const artistL = lc(artist), leftL = lc(left), rightL = lc(right);
    const sameLeft = artistL && (artistL.includes(leftL) || leftL.includes(artistL));
    const sameRight = artistL && (artistL.includes(rightL) || rightL.includes(artistL));
    const looksLikeMix = /\b(remix|slowed|reverb|mix|edit|version|cover|part|ep\.?\s*\d|live|acoustic|instrumental|nightcore|sped up)\b/i;
    if (sameLeft) {
      title = right;
      if (left.length >= 2) artist = left;
    } else if (sameRight) {
      title = left;
      if (right.length >= 2) artist = right;
    } else if (!looksLikeMix.test(left) && left.length <= 28) {
      artist = left;
      title = right;
    }
  }
  const sub = [artist, album && lc(album) !== lc(title) ? album : ''].filter(Boolean).join(' — ');
  return { title: title || s.title || 'Unknown', artist: sub };
}
// ---------- player carousel: one card per media session ----------
const PLAY_PATH = '<path d="M5.2 3.45c0-.68.75-1.1 1.34-.74l6.35 3.8a.86.86 0 0 1 0 1.48l-6.35 3.8c-.59.36-1.34-.06-1.34-.74z"/>';
const PAUSE_PATH = '<rect x="4.5" y="3.2" width="2.6" height="9.6" rx="1.3"/><rect x="8.9" y="3.2" width="2.6" height="9.6" rx="1.3"/>';
const PREV_ICON = '<svg viewBox="0 0 16 16"><rect x="3.2" y="3.5" width="1.6" height="9" rx=".8"/><path d="M12.2 4.1c0-.6-.66-.96-1.18-.64L6.1 6.72a.75.75 0 0 0 0 1.28l4.92 3.26c.52.32 1.18-.04 1.18-.64z"/></svg>';
const NEXT_ICON = '<svg viewBox="0 0 16 16"><rect x="11.2" y="3.5" width="1.6" height="9" rx=".8"/><path d="M3.8 4.1c0-.6.66-.96 1.18-.64l4.92 3.26a.75.75 0 0 1 0 1.28l-4.92 3.26c-.52.32-1.18-.04-1.18-.64z"/></svg>';
const REW10_ICON = '<svg viewBox="0 0 16 16" class="stroke-ic"><path d="M3.6 6.2A5.2 5.2 0 1 1 3 9.2"/><path d="M3.4 3.4v2.9h2.9"/><text x="8.3" y="10.4" text-anchor="middle" class="skip10">10</text></svg>';
const FWD10_ICON = '<svg viewBox="0 0 16 16" class="stroke-ic"><path d="M12.4 6.2A5.2 5.2 0 1 0 13 9.2"/><path d="M12.6 3.4v2.9H9.7"/><text x="7.7" y="10.4" text-anchor="middle" class="skip10">10</text></svg>';
const SHUF_ICON = '<svg viewBox="0 0 16 16"><path d="M1.5 4.5h2.4c1.4 0 2.2.6 3 1.8l2.2 3.4c.8 1.2 1.6 1.8 3 1.8h2.4M12.5 2.6l2 1.9-2 1.9M12.5 9.6l2 1.9-2 1.9M1.5 11.5h2.4c1 0 1.7-.3 2.3-1M14.5 4.5h-2.4c-1 0-1.7.3-2.3 1"/></svg>';
const RESTART_ICON = '<svg viewBox="0 0 16 16"><path d="M3.2 7.5A4.8 4.8 0 1 1 4.4 11"/><path d="M2.8 4.2v3.4h3.4"/></svg>';
const MORE_ICON = '<svg viewBox="0 0 16 16" class="dots-ic"><circle cx="3.5" cy="8" r="1.25"/><circle cx="8" cy="8" r="1.25"/><circle cx="12.5" cy="8" r="1.25"/></svg>';
const cards = new Map();   // session key -> card state
const hdArts = new Map();  // session key -> upgraded HD data URL from main.js
const localLoop = new Set(); // session keys looped locally by Deck when player doesn't expose GSMTC repeat
const visState = { bass: 0, b: [0, 0, 0, 0, 0], at: 0 };
const visSmooth = { bass: 0, b: [0, 0, 0, 0, 0] };
let visT = 0;
let sessions = [];

// ---------- carousel motion: one eased tween at a time, shared by dots / wheel / peek-click ----------
let slideRaf = 0, slideTrack = null;
let wheelAcc = 0, wheelLast = 0, wheelFired = false, wheelDir = 0;
const reducedMotion = () => !!(window.Motion && Motion.reduce) || matchMedia('(prefers-reduced-motion: reduce)').matches;
function liveCards(tr = $('ptrack')) {
  return tr ? [...tr.children].filter((el) => el.classList.contains('media') && !el.classList.contains('removing')) : [];
}
function cardSnapLeft(tr, el) {
  return Math.max(0, el.offsetLeft - tr.offsetLeft);
}
function activeCardIndex(tr = $('ptrack')) {
  const cs = liveCards(tr);
  if (!cs || !cs.length) return 0;
  const x = tr.scrollLeft;
  let best = 0, bestDist = Infinity;
  cs.forEach((el, i) => {
    const d = Math.abs(cardSnapLeft(tr, el) - x);
    if (d < bestDist) { bestDist = d; best = i; }
  });
  return best;
}
function cancelSlide() {
  if (slideRaf) cancelAnimationFrame(slideRaf);
  slideRaf = 0;
  if (slideTrack) slideTrack.classList.remove('sliding');
  slideTrack = null;
}
function slideTo(tr, left, { immediate = false, duration } = {}) {
  cancelSlide();
  const max = Math.max(0, tr.scrollWidth - tr.clientWidth);
  const target = Math.max(0, Math.min(max, left));
  if (immediate || reducedMotion() || Math.abs(target - tr.scrollLeft) < 1) {
    tr.scrollLeft = target;
    renderDots();
    return;
  }
  const start = tr.scrollLeft, delta = target - start;
  const dur = duration || Math.min(620, Math.max(300, 320 + Math.abs(delta) * 0.35));
  const t0 = performance.now();
  tr.classList.add('sliding');
  slideTrack = tr;
  const step = (now) => {
    if (slideTrack !== tr) return;
    const p = Math.min(1, (now - t0) / dur);
    const e = 1 - Math.pow(1 - p, 4); // gentle ease-out, lands exactly on the snap point
    tr.scrollLeft = start + delta * e;
    if (p < 1) slideRaf = requestAnimationFrame(step);
    else {
      slideRaf = 0;
      tr.scrollLeft = target;
      tr.classList.remove('sliding');
      slideTrack = null;
      renderDots();
    }
  };
  slideRaf = requestAnimationFrame(step);
}
let userSwipeAt = 0;   // the last time the user moved the player themselves (peek click, dots, wheel)
function goToCard(tr, index, opts) {
  userSwipeAt = Date.now();
  const cs = liveCards(tr);
  if (!cs.length) return;
  const el = cs[Math.max(0, Math.min(cs.length - 1, index))];
  slideTo(tr, cardSnapLeft(tr, el), opts);
}

function seedWave(card, key) {
  let h = 2166136261; for (const ch of key || '') { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  const rnd = () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 1000) / 1000; };
  const n = 46, w = card.q('.wave'); w.textContent = '';
  let prev = 0.5;
  card.bars = Array.from({ length: n }, (_, i) => {
    prev = prev * 0.45 + rnd() * 0.55;                         // smooth neighbouring bars
    const env = 0.55 + 0.45 * Math.sin(Math.PI * (i + 0.5) / n); // softer at the edges
    const b = document.createElement('i'); b.style.setProperty('--i', i);
    b.style.height = Math.round(18 + 80 * prev * env) + '%';
    w.appendChild(b); return b;
  });
  card.lit = -1;
}
function posOf(s) {
  if (!s?.duration) return 0;
  let p = s.position;
  if (s.status === 'Playing' && s.updated) p += (Date.now() - s.updated) / 1000;
  return Math.max(0, Math.min(s.duration, p));
}
function seekable(card, el, angle) {
  const tip = el.querySelector('.asc-tip');
  if (tip) {
    el.addEventListener('pointermove', (e) => {
      const s = card.s;
      if (!s?.duration) return;
      const r = el.getBoundingClientRect();
      const f = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
      tip.textContent = fmt(f * s.duration);
      tip.style.left = Math.max(8, Math.min(92, f * 100)).toFixed(1) + '%';
    });
  }
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    // only the card in focus can be scrubbed; a peeking card's click should bring it into view
    const tr = $('ptrack');
    if (!slideRaf && card.el !== liveCards(tr)[activeCardIndex(tr)]) return;
    const s = card.s;
    if (!s?.duration) { if (angle) goTo(card); return; }
    el.setPointerCapture(e.pointerId);
    card.el.classList.add('scrubbing');
    const at = (ev) => {
      const r = el.getBoundingClientRect();
      if (angle) { const a = Math.atan2(ev.clientX - (r.left + r.width / 2), -(ev.clientY - (r.top + r.height / 2))); return ((a / (2 * Math.PI)) + 1) % 1; }
      return Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width)));
    };
    card.seeking = at(e);
    startMediaLoop();
    const move = (ev) => {
      card.seeking = at(ev);
      if (tip && card.s?.duration) {
        tip.textContent = fmt(card.seeking * card.s.duration);
        tip.style.left = Math.max(8, Math.min(92, card.seeking * 100)).toFixed(1) + '%';
      }
    };
    const cleanup = () => {
      card.el.classList.remove('scrubbing');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('lostpointercapture', cancel);
    };
    const cancel = () => { card.seeking = null; cleanup(); };
    const up = () => {
      if (card.seeking != null && card.s?.duration) {
        const secs = card.seeking * card.s.duration;
        window.deck.media(`seek ${card.s.idx} ${secs.toFixed(2)}`);
        card.s.position = secs; card.s.updated = Date.now();
      }
      card.seeking = null; cleanup();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('lostpointercapture', cancel);
  });
}
function goTo(card) {
  if (card.where?.win) window.deck.focusWindow(card.where.win.h);
  else if (card.where?.app) window.deck.launch(card.where.app.id);
}
function openTrackMenu(card, e) {
  const s = card.s || {}, q = [s.title, s.artist].filter(Boolean).join(' ');
  const items = [];
  if (card.where?.win || card.where?.app) items.push({ label: 'Go to where it’s playing', run: () => goTo(card) });
  if (s.duration > 0) items.push({ label: 'Restart from 0:00', run: () => { window.deck.media(`seek ${s.idx} 0`); s.position = 0; s.updated = Date.now(); } });
  items.push({ label: 'Copy title', run: () => { navigator.clipboard.writeText(q); toast('Copied'); } });
  items.push('sep');
  items.push({ label: 'Search on YouTube', run: () => window.deck.web('youtube.com/results?search_query=' + encodeURIComponent(q)) });
  items.push({ label: 'Find lyrics', run: () => window.deck.web(q + ' lyrics') });
  Motion.menu(items, { x: e.clientX, y: e.clientY });
}
function pulseBtn(btn, cls = 'tap') {
  if (!btn) return;
  btn.classList.remove(cls);
  void btn.offsetWidth;
  btn.classList.add(cls);
}
function makeCard(key) {
  const el = $('cardTpl').content.firstElementChild.cloneNode(true);
  const card = { key, el, q: (sel) => el.querySelector(sel), kind: null, playing: null, art: null, seeking: null, eqBars: [...el.querySelectorAll('.eq i')], lastLoopAt: 0 };
  el.classList.add('enter');
  const settleEnter = () => el.classList.remove('enter');
  el.addEventListener('animationend', (e) => { if (e.animationName === 'cardIn') settleEnter(); });
  setTimeout(settleEnter, 750);
  card.q('.pplay').onclick = (e) => { pulseBtn(e.currentTarget, 'pop'); if (card.s) window.deck.media(`toggle ${card.s.idx}`); };
  card.q('.pprev').onclick = (e) => {
    pulseBtn(e.currentTarget, 'kick-l');
    const s = card.s; if (!s) return;
    if (!s.canPrev && s.duration > 0) {
      const target = Math.max(0, posOf(s) - 10);
      window.deck.media(`seek ${s.idx} ${target.toFixed(2)}`);
      s.position = target; s.updated = Date.now();
      paintMediaCards();
      return;
    }
    window.deck.media(`prev ${s.idx}`);
  };
  card.q('.pnext').onclick = (e) => {
    pulseBtn(e.currentTarget, 'kick-r');
    const s = card.s; if (!s) return;
    if (!s.canNext && s.duration > 0) {
      const target = Math.min(Math.max(0, s.duration - 1), posOf(s) + 10);
      window.deck.media(`seek ${s.idx} ${target.toFixed(2)}`);
      s.position = target; s.updated = Date.now();
      paintMediaCards();
      return;
    }
    window.deck.media(`next ${s.idx}`);
  };
  card.q('.msrc').onclick = (e) => { pulseBtn(e.currentTarget); goTo(card); };
  card.q('.mthumb').onclick = () => goTo(card);
  // a card peeking from the side is a navigation target; controls on the focused card must always work
  el.addEventListener('click', (e) => {
    const tr = $('ptrack');
    if (slideRaf) return; // a glide is already taking the user where they clicked; let controls respond
    const cs = liveCards(tr);
    const idx = cs.indexOf(el);
    if (idx < 0) return;
    if (idx !== activeCardIndex(tr)) {
      e.stopPropagation();
      e.preventDefault();
      goToCard(tr, idx);
    }
  }, true);
  seekable(card, card.q('.wave'), false);
  seekable(card, card.q('.ltrack'), false);
  card.el.querySelectorAll('.pshuf').forEach((b) => (b.onclick = (e) => {
    e.stopPropagation();
    const s = card.s; if (!s) return;
    if (s.canShuffle) { pulseBtn(b); window.deck.media(`shuffle ${s.idx}`); return; }
    if (b.closest('.mextra') && s.duration > 0) {
      pulseBtn(b, 'spin-ccw');
      window.deck.media(`seek ${s.idx} 0`);
      s.position = 0; s.updated = Date.now();
      paintMediaCards();
      toast('Restarted');
    } else { pulseBtn(b); openTrackMenu(card, e); }
  }));
  card.el.querySelectorAll('.prep').forEach((b) => (b.onclick = (e) => {
    e.stopPropagation();
    pulseBtn(b, 'spin-cw');
    const s = card.s; if (!s) return;
    if (s.canRepeat) { window.deck.media(`repeat ${s.idx}`); return; }
    if (localLoop.has(card.key)) { localLoop.delete(card.key); toast('Loop off'); }
    else { localLoop.add(card.key); toast('Looping track'); }
    syncRepeatButtons(card);
  }));
  card.q('.pgo').onclick = (e) => { e.stopPropagation(); pulseBtn(e.currentTarget); goTo(card); };
  card.q('.pmore').onclick = (e) => { e.stopPropagation(); pulseBtn(e.currentTarget); openTrackMenu(card, e); };
  const mtog = card.q('.mtoggle');
  if (mtog) mtog.onclick = (e) => {
    e.stopPropagation();
    pulseBtn(mtog);
    const tr = $('ptrack');
    const cur = activeCardIndex(tr);
    const sq = document.body.classList.toggle('mini-sq');
    Brain.setUi({ miniSq: sq });
    for (const el of liveCards(tr)) Motion.anim(el, [{ opacity: 0.72, transform: 'scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 320 });
    // split/square cards have different widths: glide the focused card back onto its snap point
    const cs = liveCards(tr);
    if (cs.length) slideTo(tr, cardSnapLeft(tr, cs[Math.max(0, Math.min(cs.length - 1, cur))]), { duration: 420 });
  };
  card.q('.vminus').onclick = () => nudgeVolume(card, -0.1);
  card.q('.vplus').onclick = () => nudgeVolume(card, 0.1);
  seekable(card, card.q('.disc'), true);
  seedWave(card, key);
  setupCardVolume(card);
  return card;
}
function syncRepeatButtons(card) {
  const s = card.s; if (!s) return;
  const nativeRep = s.canRepeat && s.repeat && s.repeat !== 'None';
  const smartLoop = !s.canRepeat && localLoop.has(card.key);
  const isOn = nativeRep || smartLoop;
  const isOne = (s.canRepeat && s.repeat === 'Track') || smartLoop;
  const title = s.canRepeat ? 'Repeat' : (smartLoop ? 'Loop track (On)' : 'Loop track');
  card.el.querySelectorAll('.prep').forEach((b) => {
    b.disabled = false;
    b.title = title;
    b.classList.toggle('on', isOn);
    b.classList.toggle('one', isOne);
  });
}
function updateCard(card, s) {
  card.s = s;
  const where = card.where = resolveMedia(s);
  const rawAppName = where.app?.name || cap(where.hostName) || (s.source || 'Media').replace(/\.exe$/i, '');
  let srcLabel = rawAppName;
  if (where.site) {
    srcLabel = BROWSER_NAMES.test(rawAppName) && lc(rawAppName) !== lc(where.site)
      ? `${where.site} · ${rawAppName.replace(/^Google |^Microsoft /i, '')}`
      : where.site;
  }
  card.q('.msource').textContent = srcLabel;
  card.q('.msrc').title = `${srcLabel} — click to open`;
  card.q('.mstatus').textContent = s.status === 'Playing' ? '' : s.status;
  const playing = s.status === 'Playing';
  card.el.classList.toggle('playing', playing);
  const canGo = !!(where.app || where.win);
  card.q('.msrc').disabled = !canGo; card.q('.mthumb').disabled = !canGo;
  const meta = parseSongMeta(s);
  Motion.swapText(card.q('.mtitle'), meta.title);
  Motion.swapText(card.q('.martist'), meta.artist);
  const kind = mediaKind(s, where);
  const logoKey = `${where.site || ''}|${where.app?.id || ''}|${s.source || ''}|${kind}`;
  if (logoKey !== card.logoKey) {
    card.logoKey = logoKey;
    card.q('.kind').innerHTML = appLogoHtml(where, s, kind);
    card.q('.kind').title = srcLabel;
  }
  if (kind !== card.kind) {
    card.el.classList.toggle('music', kind === 'music'); card.el.classList.toggle('video', kind !== 'music');
    if (card.kind) { card.el.classList.remove('morph'); void card.el.offsetWidth; card.el.classList.add('morph'); }
    card.kind = kind;
  }
  const fallbackArt = where.app?.icon ? fileUrl(where.app.icon) : '';
  const realArt = hdArts.get(card.key) || s.art || '';
  let art = realArt || fallbackArt;
  if (realArt) card.artPending = false;
  else if (card.artPending && card.art && Date.now() < (card.artWaitUntil || 0)) art = card.art; // keep the previous cover while the new track's art loads
  else card.artPending = false;
  if (art !== card.art) {
    const prevArt = card.art;
    card.art = art;
    const cssUrl = (u) => (u ? `url("${String(u).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}")` : '');
    const bg = card.q('.mart-bg');
    if (bg) bg.style.backgroundImage = cssUrl(art);
    let sampled = false;
    const sampleTint = (img) => {
      if (sampled || !(img.naturalWidth > 0)) return;
      sampled = true;
      const pal = extractArtPalette(img);
      card.palette = pal;
      card.el.style.setProperty('--art-rgb', pal.rgb1);
      card.el.style.setProperty('--art-rgb2', pal.rgb2);
      card.el.style.setProperty('--art-c', `rgb(${pal.rgb1})`);
      card.el.style.setProperty('--art-c2', `rgb(${pal.rgb2})`);
      syncPlayerHalo();
    };
    // the cover art cross-fades: the previous frame stays visible as the thumbnail's background
    // while the new image fades in over it (no blank flash, no snap)
    const thumb = card.q('.mthumb');
    const useUnderlay = !!(thumb && prevArt && art);
    if (thumb) {
      if (useUnderlay) {
        thumb.style.backgroundImage = cssUrl(prevArt);
        thumb.style.backgroundSize = 'cover';
        thumb.style.backgroundPosition = 'center';
        thumb.style.backgroundRepeat = 'no-repeat';
      } else if (!art) {
        thumb.style.backgroundImage = '';
      }
    }
    for (const img of card.el.querySelectorAll('.mthumb img')) {
      img.onload = null; img.onerror = null;
      img.classList.remove('ready');
      if (!art) {
        img.removeAttribute('src');
        img.style.removeProperty('opacity');
        img.style.removeProperty('transition');
        continue;
      }
      if (useUnderlay) { img.style.transition = 'none'; img.style.opacity = '0'; }
      const finish = () => {
        img.onload = null; img.onerror = null;
        if (thumb && img.classList.contains('mthumb-fg') && img.naturalWidth > 0 && img.naturalHeight > 0) {
          const ratio = img.naturalWidth / img.naturalHeight;
          thumb.classList.toggle('is-wide', ratio > 1.18 || ratio < 0.85);
          clearTimeout(card.underlayTimer);
          card.underlayTimer = setTimeout(() => { if (card.art === art) thumb.style.backgroundImage = ''; }, 650);
        }
        img.classList.add('ready');
        img.style.removeProperty('opacity');
        img.style.removeProperty('transition');
        if (!img.classList.contains('mthumb-bg')) sampleTint(img);
      };
      img.onload = finish;
      img.onerror = () => {
        img.onload = null; img.onerror = null;
        if (fallbackArt && img.src !== fallbackArt) {
          img.onload = finish;
          img.onerror = finish;
          img.src = fallbackArt;
          if (img.complete && img.naturalWidth > 0) finish();
        } else finish();
      };
      img.src = art;
      if (img.complete && img.naturalWidth > 0) finish();
    }
    for (const img of card.el.querySelectorAll('.disc img')) {
      img.classList.remove('ready');
      img.onload = null; img.onerror = null;
      if (!art) { img.removeAttribute('src'); continue; }
      const finish = () => { img.onload = null; img.onerror = null; img.classList.add('ready'); sampleTint(img); };
      img.onload = finish;
      img.onerror = () => {
        if (fallbackArt && img.src !== fallbackArt) { img.onerror = null; img.src = fallbackArt; }
      };
      img.src = art;
      if (img.complete && img.naturalWidth > 0) finish();
    }
    if (!art) {
      if (thumb) thumb.classList.remove('is-wide');
      card.palette = null;
      card.el.style.removeProperty('--art-rgb');
      card.el.style.removeProperty('--art-rgb2');
      card.el.style.removeProperty('--art-c');
      card.el.style.removeProperty('--art-c2');
      syncPlayerHalo();
    }
  }
  if (playing !== card.playing) {
    const ic = card.q('.pplay svg');
    clearTimeout(card.playSwapTimer);
    if (card.playing === null) ic.innerHTML = playing ? PAUSE_PATH : PLAY_PATH;
    else {
      ic.classList.add('swap');
      const pb = card.q('.pplay'); pb.classList.remove('pop'); void pb.offsetWidth; pb.classList.add('pop');
      card.playSwapTimer = setTimeout(() => { ic.innerHTML = card.s?.status === 'Playing' ? PAUSE_PATH : PLAY_PATH; ic.classList.remove('swap'); }, 160);
    }
    card.playing = playing;
  }
  // Every visible button stays active & genuinely functional
  const prevBtn = card.q('.pprev'), nextBtn = card.q('.pnext');
  const prevMode = s.canPrev || !s.duration ? 'prev' : 'rew10';
  if (card.prevMode !== prevMode) {
    card.prevMode = prevMode;
    prevBtn.innerHTML = prevMode === 'prev' ? PREV_ICON : REW10_ICON;
    prevBtn.title = prevMode === 'prev' ? 'Previous' : 'Back 10s';
  }
  prevBtn.disabled = false;
  const nextMode = s.canNext || !s.duration ? 'next' : 'fwd10';
  if (card.nextMode !== nextMode) {
    card.nextMode = nextMode;
    nextBtn.innerHTML = nextMode === 'next' ? NEXT_ICON : FWD10_ICON;
    nextBtn.title = nextMode === 'next' ? 'Next' : 'Forward 10s';
  }
  nextBtn.disabled = false;
  card.el.querySelectorAll('.pshuf').forEach((b) => {
    const inExtra = !!b.closest('.mextra');
    const mode = s.canShuffle ? 'shuf' : (inExtra && s.duration > 0 ? 'restart' : 'more');
    if (b.dataset.mode !== mode) {
      b.dataset.mode = mode;
      b.innerHTML = mode === 'shuf' ? SHUF_ICON : (mode === 'restart' ? RESTART_ICON : MORE_ICON);
      b.title = mode === 'shuf' ? 'Shuffle' : (mode === 'restart' ? 'Restart track' : 'Track options');
    }
    b.disabled = false;
    b.classList.toggle('on', s.canShuffle && !!s.shuffle);
  });
  syncRepeatButtons(card);
  card.q('.mline').classList.toggle('nseek', !s.duration);
  card.q('.wave').classList.toggle('nseek', !s.duration);
  card.el.querySelectorAll('.tend').forEach((n) => (n.textContent = fmt(s.duration)));
  cardVolume(card);
}
function renderSessions(list) {
  sessions = (list || []).filter((s) => s.title || s.artist);
  // playing first, then the one Windows calls current, then the rest
  const order = sessions.slice().sort((a, b) => (b.status === 'Playing') - (a.status === 'Playing') || b.current - a.current || a.idx - b.idx);
  const tr = $('ptrack'), player = $('player');
  if (!tr || !player) return;
  const beforeCards = liveCards(tr);
  const beforeActive = beforeCards[activeCardIndex(tr)] || null;
  const beforeScroll = tr.scrollLeft;
  const beforeActiveVis = beforeActive ? beforeActive.offsetLeft - beforeScroll : 0;
  const beforePlayingEl = [...cards.values()].find((c) => c.s?.status === 'Playing')?.el || null;

  // Same app just moved on to another track: keep the card and cross-fade its content
  // instead of removing it and popping a new card in (smoother, and keeps the carousel steady).
  const orderKeys = new Set(order.map((s) => s.key));
  const oldUnmatched = [...cards.entries()].filter(([k]) => !orderKeys.has(k));
  const newUnmatched = order.filter((s) => !cards.has(s.key));
  for (const s of newUnmatched) {
    if (cards.has(s.key)) continue;
    let hit = oldUnmatched.find(([, c]) => c.s && c.s.source === s.source && c.s.idx === s.idx);
    if (!hit) {
      const sameOld = oldUnmatched.filter(([, c]) => c.s && c.s.source === s.source);
      const sameNew = newUnmatched.filter((n) => n.source === s.source && !cards.has(n.key));
      if (sameOld.length === 1 && sameNew.length === 1) hit = sameOld[0];
    }
    if (!hit) continue;
    const [oldKey, card] = hit;
    cards.delete(oldKey);
    localLoop.delete(oldKey);
    hdArts.delete(oldKey);
    card.key = s.key;
    card.s = s;
    card.seeking = null;
    card.visF = null;
    card.sec = -1;
    card.lit = -1;
    card.t = 0;
    card.lastLoopAt = 0;
    card.artPending = true;
    card.artWaitUntil = Date.now() + 2600;
    card.el.classList.remove('scrubbing');
    cards.set(s.key, card);
    oldUnmatched.splice(oldUnmatched.indexOf(hit), 1);
  }

  // mark vanished sessions for their exit fade, update every live card
  const exiting = [];
  for (const [k, c] of cards) {
    if (orderKeys.has(k)) continue;
    cards.delete(k);
    c.el.classList.add('removing');
    c.el.inert = true;
    exiting.push(c);
  }
  order.forEach((s) => {
    let card = cards.get(s.key);
    if (!card) { card = makeCard(s.key); cards.set(s.key, card); }
    updateCard(card, s);
  });
  // move only what actually changed: exiting cards leave the live row, live cards are reordered in place
  for (const c of exiting) tr.appendChild(c.el);
  const currentLive = liveCards(tr);
  const desiredLive = order.map((s) => cards.get(s.key)?.el).filter(Boolean);
  for (let i = 0; i < desiredLive.length; i++) {
    if (currentLive[i] === desiredLive[i]) continue;
    tr.insertBefore(desiredLive[i], currentLive[i] || null);
    const from = currentLive.indexOf(desiredLive[i]);
    if (from >= 0) currentLive.splice(from, 1);
    currentLive.splice(i, 0, desiredLive[i]);
  }
  for (const c of exiting) {
    // calm exit; when the last card leaves, it stays until the player band has closed
    const allGone = !order.length;
    const a = Motion.anim(c.el, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.98)' }], { duration: allGone ? 1450 : 800, easing: 'cubic-bezier(.37, 0, .63, 1)' });
    (a ? a.finished : Promise.resolve()).then(() => { c.el.remove(); renderDots(); }, () => { c.el.remove(); renderDots(); });
  }

  player.classList.toggle('hidden', !order.length);
  player.classList.toggle('multi', order.length > 1);
  const live = liveCards(tr);
  const sliding = !!slideRaf || tr.classList.contains('sliding');
  if (!live.length) {
    cancelSlide();
    renderDots();
  } else if (!beforeCards.length) {
    // first paint: land directly on the active card
    tr.scrollLeft = cardSnapLeft(tr, live[0]);
    renderDots();
  } else if (sliding) {
    // never interrupt a user-triggered glide because a periodic media/window tick came in
    renderDots();
  } else {
    // keep the card the user was looking at in place across reorders, then glide it onto its snap point
    let targetEl = null;
    if (beforeActive && live.includes(beforeActive)) {
      const keep = beforeActive.offsetLeft - beforeActiveVis;
      const max = Math.max(0, tr.scrollWidth - tr.clientWidth);
      tr.scrollLeft = Math.max(0, Math.min(max, keep));
      targetEl = beforeActive;
    } else {
      targetEl = live[Math.min(live.length - 1, activeCardIndex(tr))] || live[0];
    }
    // if the now-playing session changed while the user was watching the lead / old now-playing card,
    // glide over to the newly playing card; if they swiped away to another card, leave their view alone
    const newPlayingEl = cards.get(order.find((s) => s.status === 'Playing')?.key)?.el || null;
    // a song started playing: it always comes to the front, unless the user just swiped somewhere themselves
    if (newPlayingEl && newPlayingEl !== beforePlayingEl && (Date.now() - userSwipeAt > 5000 || beforeActive === beforePlayingEl || beforeActive === beforeCards[0])) {
      targetEl = newPlayingEl;
    }
    const targetLeft = targetEl ? cardSnapLeft(tr, targetEl) : 0;
    if (Math.abs(targetLeft - tr.scrollLeft) > 1) slideTo(tr, targetLeft);
    else renderDots();
  }

  const prev = [...playingKeys].join('|');
  playingKeys = new Set(order.filter((s) => s.status === 'Playing').map((s) => cards.get(s.key)?.where?.app?.id).filter(Boolean));
  if (!playingKeys.size && order[0]) { const id = cards.get(order[0].key)?.where?.app?.id; if (id) playingKeys.add(id); }
  if ([...playingKeys].join('|') !== prev) { refreshMarks(); }
  updateHeaderStatus();
  syncPlayerHalo();
  paintMediaCards();
  startMediaLoop();
}
function renderDots() {
  const dots = $('pdots'), tr = $('ptrack');
  if (!dots || !tr) return;
  const cs = liveCards(tr);
  const n = cs.length;
  if (dots.children.length !== n) {
    dots.textContent = '';
    for (let i = 0; i < n; i++) {
      const d = document.createElement('button');
      d.type = 'button';
      d.setAttribute('aria-label', `Show track ${i + 1}`);
      d.onclick = () => goToCard(tr, i);
      dots.appendChild(d);
    }
  }
  const cur = activeCardIndex(tr);
  [...dots.children].forEach((d, i) => {
    d.classList.toggle('on', i === cur);
    d.setAttribute('aria-pressed', i === cur ? 'true' : 'false');
  });
}
$('ptrack').addEventListener('scroll', renderDots, { passive: true });
// a horizontal trackpad swipe / touch drag takes over immediately if a tween is running
$('ptrack').addEventListener('touchmove', cancelSlide, { passive: true, capture: true });
// mouse wheel / trackpad vertical scroll steps one card per gesture with a single smooth tween
$('ptrack').addEventListener('wheel', (e) => {
  const tr = $('ptrack');
  if (liveCards(tr).length < 2) return;
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) { cancelSlide(); wheelFired = false; wheelDir = 0; return; }
  e.preventDefault();
  const now = performance.now();
  if (now - wheelLast > 170) { wheelAcc = 0; wheelFired = false; wheelDir = 0; }
  wheelLast = now;
  const dirNow = Math.sign(e.deltaY || 0);
  if (wheelFired && dirNow && wheelDir && dirNow !== wheelDir) { wheelAcc = 0; wheelFired = false; }
  if (wheelFired || slideRaf) return;
  wheelAcc += e.deltaY;
  if (Math.abs(wheelAcc) < 20) return;
  const dir = Math.sign(wheelAcc);
  wheelAcc = 0;
  wheelFired = true;
  wheelDir = dir;
  const cur = activeCardIndex(tr);
  const next = Math.max(0, Math.min(liveCards(tr).length - 1, cur + dir));
  if (next !== cur) goToCard(tr, next);
}, { passive: false });
let mediaRaf = null, windowHidden = false;
function paintMediaCards() {
  let active = false;
  const nowPerf = performance.now();
  const dtVis = Math.min(0.08, (nowPerf - (visT || nowPerf)) / 1000);
  visT = nowPerf;
  const visFresh = nowPerf - visState.at < 320;
  const anyPlaying = [...cards.values()].some((c) => c.s?.status === 'Playing');
  // frame-rate independent smoothing: quick, soft attack and a slower, fluid release
  const follow = (cur, tgt, up, down) => cur + (tgt - cur) * (1 - Math.exp(-dtVis / (tgt > cur ? up : down)));
  const tgtBass = anyPlaying && visFresh ? visState.bass : 0;
  visSmooth.bass = follow(visSmooth.bass, tgtBass, 0.09, 0.26);
  if (visSmooth.bass < 0.006) visSmooth.bass = 0;
  let visMoving = visSmooth.bass > 0.006;
  for (let i = 0; i < 5; i++) {
    const tgt = anyPlaying && visFresh ? (visState.b[i] || 0) : 0;
    visSmooth.b[i] = follow(visSmooth.b[i], tgt, 0.07, 0.22);
    if (visSmooth.b[i] < 0.006) visSmooth.b[i] = 0;
    if (visSmooth.b[i] > 0.006) visMoving = true;
  }

  for (const card of cards.values()) {
    const s = card.s, d = s?.duration || 0;
    const isPlaying = s?.status === 'Playing';
    const curPos = d ? posOf(s) : 0;
    // Smart Deck Loop: seamlessly loop tracks when the player (e.g. YouTube) lacks native GSMTC repeat
    if (!s?.canRepeat && localLoop.has(card.key) && d > 3 && card.seeking == null) {
      const nearEnd = curPos >= d - (isPlaying ? 1.15 : 0.35); // paused: only when it really ended, not a manual pause
      if (nearEnd && nowPerf - (card.lastLoopAt || 0) > 2200) {
        card.lastLoopAt = nowPerf;
        window.deck.media(`seek ${s.idx} 0`);
        if (!isPlaying) window.deck.media(`toggle ${s.idx}`);
        s.position = 0; s.updated = Date.now();
      }
    }
    const dt = Math.min(0.05, (nowPerf - (card.t || nowPerf)) / 1000); card.t = nowPerf;
    const rawF = card.seeking ?? (d ? curPos / d : 0);
    // True frame-rate-independent exponential glide: liquid smooth across seeks & timeline syncs, instant while scrubbing
    if (card.visF == null || card.seeking != null || Math.abs(rawF - card.visF) > 0.35) card.visF = rawF;
    else card.visF += (rawF - card.visF) * (1 - Math.exp(-dt * 14));
    if (Math.abs(rawF - card.visF) < 0.00015) card.visF = rawF;
    const f = Math.max(0, Math.min(1, card.visF));
    const lit = Math.round(f * card.bars.length);
    if (lit !== card.lit) { card.bars.forEach((b, i) => b.classList.toggle('on', i < lit)); card.lit = lit; }
    // Real bass-reactive 5-bar wave next to source + ambient bass glow
    if (card.eqBars?.length) {
      for (let i = 0; i < card.eqBars.length; i++) {
        const v = isPlaying ? (visSmooth.b[i] || 0) : 0;
        card.eqBars[i].style.transform = `scaleY(${(0.18 + v * 0.82).toFixed(3)})`;
      }
    }
    const bassNow = Math.round((isPlaying ? visSmooth.bass : 0) * 500) / 500;
    if (card.bassShown !== bassNow) { card.bassShown = bassNow; card.el.style.setProperty('--bass', bassNow.toFixed(3)); }

    card.q('.ring-fill').style.strokeDashoffset = (226.2 * (1 - f)).toFixed(1);
    // Pure GPU sub-pixel translate3d progress bar (zero layout reflow, zero 1px stair-stepping)
    const ltrack = card.q('.ltrack');
    const lfill = card.q('.lfill');
    const lknob = card.q('.lknob');
    if (lfill) lfill.style.transform = `translate3d(${((f - 1) * 100).toFixed(4)}%, 0, 0)`;
    if (lknob && ltrack) {
      const tw = ltrack.clientWidth || 0;
      lknob.style.setProperty('--kx', (f * tw).toFixed(2) + 'px');
    }
    // vinyl: spins up and winds down like a real turntable instead of stopping dead
    const target = isPlaying ? 40 : 0;                     // degrees per second
    card.speed = (card.speed || 0) + (target - (card.speed || 0)) * Math.min(1, dt * 2.2);
    if (card.speed < 0.05 && target === 0) card.speed = 0;
    if (card.speed > 0 || card.angle === undefined) {
      card.angle = ((card.angle || 0) + card.speed * dt) % 360;
      card.q('.disc img').style.transform = `rotate(${card.angle.toFixed(2)}deg)`;
    }
    const roundArt = document.body.classList.contains('player-round') ? `rotate(${((card.angle || 0) * 0.5).toFixed(2)}deg)` : '';
    const thumbImg = card.q('.mthumb-fg');
    if (thumbImg && thumbImg.style.transform !== roundArt) thumbImg.style.transform = roundArt;
    const sec = Math.floor(rawF * d);
    if (sec !== card.sec) { card.sec = sec; card.el.querySelectorAll('.tnow').forEach((n) => (n.textContent = fmt(sec))); }
    if (isPlaying || card.speed > 0 || card.seeking != null || visMoving || Math.abs(rawF - card.visF) > 0.0005) active = true;
  }
  return active;
}
function startMediaLoop() {
  if (mediaRaf || windowHidden || !cards.size) return;
  const step = () => {
    mediaRaf = null;
    if (windowHidden || !cards.size) return;
    if (paintMediaCards()) mediaRaf = requestAnimationFrame(step);
  };
  mediaRaf = requestAnimationFrame(step);
}
function stopMediaLoop() { if (mediaRaf) { cancelAnimationFrame(mediaRaf); mediaRaf = null; } }

// ---------- header ----------
// ---------- settings ----------
const PLAYERS = [['mini', 'Mini', '◧'], ['aura', 'Aura', '✦'], ['card', 'Auto', '◐'], ['compact', 'Compact', '▭'], ['classic', 'Classic', '▣'], ['side', 'Side', '◫'], ['bar', 'Bar', '▬'],
  ['outline', 'Outline', '▢'], ['frame', 'Frame', '⬚'], ['record', 'Record', '◉'], ['round', 'Round', '◯']];
function playerPicker() {
  const g = document.createElement('div'); g.className = 'ppick';
  for (const [k, name, glyph] of PLAYERS) {
    const b = document.createElement('button'); b.className = 'popt' + (S.player === k ? ' on' : '') + (k === 'mini' ? ' primary' : '');
    b.innerHTML = k === 'mini' ? '<i></i><span></span><em class="pbadge">Best</em>' : '<i></i><span></span>';
    b.querySelector('i').textContent = glyph; b.querySelector('span').textContent = name;
    b.onclick = () => { g.querySelectorAll('.popt').forEach((x) => x.classList.toggle('on', x === b)); setOption('player', k); };
    g.appendChild(b);
  }
  return g;
}
// What Deck does when you use another app. 'stay' is the unpinned mode that doesn't hide itself.
const PIN_MODES = [
  ['off', 'Hide itself', 'Deck goes away when you click another app. Best if you open it, pick something and leave.', '<svg viewBox="0 0 16 16"><path d="M2.5 5.5A2 2 0 0 1 4.5 3.5h7a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2z"/><path d="M5.5 8h5"/></svg>'],
  ['stay', 'Stay like a normal window', 'Deck stays open until you close it. Other windows can cover it.', '<svg viewBox="0 0 16 16"><rect x="2" y="2.8" width="12" height="10.4" rx="2"/><path d="M2 6h12"/></svg>'],
  ['top', 'Stay above everything', 'Deck is always visible, on top of every other window.', '<svg viewBox="0 0 24 24"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>'],
  ['desktop', 'Sit on the desktop', 'Deck stays behind your windows, like part of the wallpaper.', '<svg viewBox="0 0 16 16"><rect x="2" y="2.5" width="12" height="9" rx="1.6"/><path d="M5.5 13.5h5M8 11.5v2"/></svg>'],
];
const stayMode = () => (S.pinMode !== 'off' ? S.pinMode : S.hideOnBlur === false ? 'stay' : 'off');
async function setStay(mode) {
  if (mode === 'off' || mode === 'stay') { await setOption('hideOnBlur', mode === 'off'); await setOption('pinMode', 'off'); }
  else await setOption('pinMode', mode);
}
function pinPicker() {
  const wrap = document.createElement('div'); wrap.className = 'pmodes';
  for (const [mode, title, desc, icon] of PIN_MODES) {
    const b = document.createElement('button');
    b.className = 'pmode' + (stayMode() === mode ? ' on' : '');
    b.innerHTML = `<span class="pmico">${icon}</span><span class="pmtxt"><b></b><small></small></span><span class="pmchk"></span>`;
    b.querySelector('b').textContent = title;
    b.querySelector('small').textContent = desc;
    b.onclick = () => { wrap.querySelectorAll('.pmode').forEach((x) => x.classList.toggle('on', x === b)); setStay(mode); };
    wrap.appendChild(b);
  }
  return wrap;
}
let placeText = 'Not fixed to a side yet';
const placeName = (info) => { const s = info?.screens.find((x) => x.on); return s ? `${s.on === 'left' ? 'Left' : 'Right'} side of screen ${s.n}` : info?.away ? 'Its screen is unplugged, waiting on the main one' : 'Not fixed to a side yet'; };
const noClock = () => clockCfg.on === false;
const ICON = {
  general: '<svg viewBox="0 0 16 16"><rect x="2.2" y="2.2" width="5" height="5" rx="1.3"/><rect x="8.8" y="2.2" width="5" height="5" rx="1.3"/><rect x="2.2" y="8.8" width="5" height="5" rx="1.3"/><rect x="8.8" y="8.8" width="5" height="5" rx="1.3"/></svg>',
  look: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5"/><path d="M8 2.5v11M8 8l4.5-2.6"/></svg>',
  apps: '<svg viewBox="0 0 16 16"><rect x="2.5" y="2.5" width="4.4" height="4.4" rx="1.2"/><rect x="9.1" y="2.5" width="4.4" height="4.4" rx="1.2"/><rect x="2.5" y="9.1" width="4.4" height="4.4" rx="1.2"/><circle cx="11.3" cy="11.3" r="2.2"/></svg>',
  clock: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.6"/><path d="M8 4.8V8l2.4 1.6"/></svg>',
  window: '<svg viewBox="0 0 16 16"><rect x="2" y="2.8" width="12" height="10.4" rx="2"/><path d="M2 6h12"/></svg>',
};
const SETTINGS_TABS = [
  { id: 'general', label: 'General', icon: ICON.general, groups: [
    { title: 'Starting and opening', rows: [
      { key: 'startup', label: 'Start with Windows', hint: 'Deck opens by itself when you turn on your PC.', type: 'switch' },
      { type: 'info', label: 'Shortcut key', hint: 'Press these keys in any app to show or hide Deck.', value: () => hotkeyText },
    ] },
    { title: 'What Deck shows', rows: [
      { type: 'custom', label: 'Turn parts on or off', hint: 'Drag the ones with dots to change their order.', build: () => blockList() },
    ] },
    { title: 'Song pictures', rows: [
      { key: 'onlineArt', label: 'Find sharper covers online', hint: 'Sends the song or video title to YouTube, Deezer and Apple to look for a better picture.', type: 'switch' },
    ] },
  ] },
  { id: 'appearance', label: 'Look', icon: ICON.look, groups: [
    { title: 'App icons', rows: [
      { key: 'iconSize', label: 'Icon size', type: 'seg', options: [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']] },
      { key: 'cols', label: 'Icons in one row', hint: 'Auto fits as many as look good.', type: 'seg', options: [['auto', 'Auto'], [4, '4'], [5, '5'], [6, '6']] },
    ] },
    { title: 'Background', rows: [
      { key: 'glass', label: 'How see-through', hint: 'How much of your desktop shows through Deck.', type: 'seg', options: [['acrylic', 'Solid'], ['mica', 'A little'], ['tabbed', 'More']] },
      { key: 'glowStyle', label: 'Moving colour lights', hint: 'Soft lights that drift slowly behind your apps.', type: 'seg', options: [['colour', 'Colour'], ['white', 'White'], ['off', 'Off']] },
    ] },
    { title: 'Music player', rows: [
      { type: 'custom', label: 'Player design', hint: 'How the song card looks. Mini is the one made for Deck.', build: () => playerPicker() },
    ] },
  ] },
  { id: 'apps', label: 'Apps', icon: ICON.apps, groups: [
    { title: 'The All apps list', rows: [
      { key: 'allView', label: 'Show apps as', type: 'seg', options: [['icons', 'Icons'], ['names', 'Icons and names'], ['list', 'List']] },
      { key: 'groupAZ', label: 'Sort under letters', hint: 'Puts an A, B, C heading above each group.', type: 'switch' },
      { key: 'showRail', label: 'Letter strip on the side', hint: 'Click a letter to jump to it.', type: 'switch' },
      { key: 'showAll', label: 'Include Windows tools', hint: 'Also lists admin tools such as Registry Editor.', type: 'switch' },
    ] },
    { title: 'Fix the list', rows: [
      { type: 'button', label: 'A new app is missing?', hint: () => `Deck knows ${apps.length} apps on this PC.`, text: 'Scan again', run: () => { window.deck.rescan(); toast('Looking for your apps…'); } },
      { type: 'button', label: 'Apps you hid', hint: () => hidden.length ? `${hidden.length} app${hidden.length === 1 ? ' is' : 's are'} hidden.` : 'You have not hidden any app.', text: 'Show again', run: () => { hidden = []; window.deck.saveHidden([]); renderAll(); renderFavs(); drawSettings(false); toast('Hidden apps are back'); }, off: () => !hidden.length },
    ] },
    { title: 'Search memory', rows: [
      { type: 'button', label: 'Forget my habits', hint: () => { const st = Brain.stats(); return `Deck remembers what you open (${st.launches} times so far) to put it first. It stays on this PC.`; }, text: 'Forget', run: () => { Brain.reset(); drawSettings(false); toast('Deck forgot your habits'); } },
    ] },
  ] },
  { id: 'clock', label: 'Clock', icon: ICON.clock, groups: [
    { title: 'Desktop clock', rows: [
      { key: 'clockOn', label: 'Show a clock on the desktop', hint: 'Day, date and time on your wallpaper.', type: 'switch' },
      { key: 'clockStyle', label: 'Design', type: 'seg', options: [['mond', 'Classic'], ['line', 'With line'], ['big', 'Big time'], ['pulse', 'Pulse']], off: noClock },
      { key: 'clockScale', label: 'Size', type: 'seg', options: [[1, 'Small'], [1.25, 'Medium'], [1.6, 'Large'], [2, 'Huge']], off: noClock },
      { key: 'clockSeconds', label: 'Show seconds', type: 'switch', off: noClock },
      { key: 'clockH24', label: '24-hour time', hint: 'Off shows 12-hour time with AM and PM.', type: 'switch', off: noClock },
    ] },
    { title: 'Moving the clock', rows: [
      { key: 'clockLocked', label: 'Lock the clock', hint: () => (clockCfg.locked !== false ? 'Locked. Turn off to drag it or resize it.' : 'Unlocked. Drag to move, scroll on it to resize, then lock it again.'), type: 'switch', off: noClock },
      { type: 'button', label: 'Lost the clock?', hint: 'Puts it back where it started.', text: 'Put back', run: () => { window.deck.set('clockReset', true); toast('Clock moved back'); }, off: noClock },
    ] },
  ] },
  { id: 'window', label: 'Window', icon: ICON.window, groups: [
    { title: 'Where Deck sits', rows: [
      { type: 'button', label: 'Screen and side', hint: () => placeText, text: 'Choose', run: () => { closeSettings(); setTimeout(openSnap, 380); } },
    ] },
    { title: 'When you use another app', rows: [
      { type: 'custom', label: 'What should Deck do?', build: () => pinPicker() },
    ] },
  ] },
];
let activeSettingsTab = 'general';
let clockEditing = false;
const valOf = (key) => (key === 'startup' ? startupOn : key in CLOCK_KEYS ? CLOCK_KEYS[key]() : S[key]);
const CLOCK_KEYS = { clockOn: () => clockCfg.on !== false, clockH24: () => clockCfg.h24 !== false, clockScale: () => clockCfg.scale || 1.25, clockSeconds: () => clockCfg.seconds !== false, clockStyle: () => clockCfg.style || 'mond', clockLocked: () => clockCfg.locked !== false };
let clockCfg = {};
function drawSettingsTabs() {
  const nav = $('settingsTabs');
  if (!nav) return;
  nav.textContent = '';
  for (const tab of SETTINGS_TABS) {
    const b = document.createElement('button');
    b.className = 'stab' + (tab.id === activeSettingsTab ? ' on' : '');
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', tab.id === activeSettingsTab ? 'true' : 'false');
    b.innerHTML = `${tab.icon}<span></span>`;
    b.querySelector('span').textContent = tab.label;
    b.onclick = () => {
      if (activeSettingsTab === tab.id) return;
      activeSettingsTab = tab.id;
      Brain.setUi({ settingsTab: tab.id });
      drawSettings(true);
    };
    nav.appendChild(b);
  }
}
function drawSettings(animateTab = false) {
  drawSettingsTabs();
  const body = $('settingsBody');
  const tab = SETTINGS_TABS.find((t) => t.id === activeSettingsTab) || SETTINGS_TABS[0];
  body.textContent = '';
  body.scrollTop = 0;
  for (const g of tab.groups) {
    const sg = document.createElement('div'); sg.className = 'sgroup';
    sg.innerHTML = '<div class="sgroup-title"></div><div class="scard"></div>';
    sg.firstChild.textContent = g.title;
    for (const r of g.rows) sg.lastChild.appendChild(rowFor(r));
    sg.style.setProperty('--gi', body.children.length);
    body.appendChild(sg);
  }
  if (animateTab) Motion.anim(body, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 300 });
  requestAnimationFrame(() => document.querySelectorAll('.seg').forEach(placeThumb));
}
function label(r) {
  const l = document.createElement('div'); l.className = 'slabel';
  const b = document.createElement('b'); b.textContent = r.label; l.appendChild(b);
  const hint = typeof r.hint === 'function' ? r.hint() : r.hint;
  if (hint) { const sm = document.createElement('small'); sm.textContent = hint; l.appendChild(sm); }
  return l;
}
function rowFor(r) {
  const row = document.createElement('div'); row.className = 'srow' + (r.type === 'seg' ? ' stack' : '');
  if (r.off && r.off()) row.classList.add('off');
  row.appendChild(label(r));
  if (r.type === 'seg') {
    const seg = document.createElement('div'); seg.className = 'seg';
    seg.appendChild(Object.assign(document.createElement('span'), { className: 'thumb' }));
    for (const [v, t] of r.options) {
      const b = document.createElement('button'); b.textContent = t; b.classList.toggle('on', valOf(r.key) === v);
      b.onclick = () => { seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); placeThumb(seg); setOption(r.key, v); };
      seg.appendChild(b);
    }
    row.appendChild(seg);
  } else if (r.type === 'switch') {
    row.dataset.key = r.key;
    const sw = document.createElement('button'); sw.className = 'sw' + (valOf(r.key) ? ' on' : '');
    row.onclick = () => { const v = !valOf(r.key); sw.classList.toggle('on', v); setOption(r.key, v); };
    row.style.cursor = 'pointer'; row.appendChild(sw);
  } else if (r.type === 'button') {
    const b = document.createElement('button'); b.className = 'sbtn'; b.textContent = typeof r.text === 'function' ? r.text() : r.text; b.onclick = r.run; row.appendChild(b);
  } else if (r.type === 'custom') {
    row.classList.add('stack'); row.appendChild(r.build());
  } else if (r.type === 'info') {
    const k = document.createElement('kbd'); k.className = 'k'; k.textContent = r.value(); row.appendChild(k);
  }
  return row;
}
function placeThumb(seg) {
  const on = seg.querySelector('button.on'), th = seg.querySelector('.thumb');
  if (!th) return;
  if (!on) { th.style.opacity = '0'; return; }
  th.style.opacity = '1';
  th.style.width = on.offsetWidth + 'px'; th.style.transform = `translateX(${on.offsetLeft - 3}px)`;
}
async function setOption(key, v) {
  if (key in CLOCK_KEYS) { clockCfg[{ clockOn: 'on', clockH24: 'h24', clockScale: 'scale', clockSeconds: 'seconds', clockStyle: 'style', clockLocked: 'locked' }[key]] = v; if (key === 'clockLocked' || key === 'clockOn') drawSettings(false); await window.deck.set(key, v); return; }
  if (key === 'startup') { startupOn = await window.deck.set('startup', v); return; }
  S[key] = v; await window.deck.set(key, v);
  applySettings(key);
}
function applySettings(changed) {
  showAll = !!S.showAll;
  applyBody();
  $('btnPin').classList.toggle('on', S.pinMode !== 'off');
  $('btnPin').classList.toggle('desk', S.pinMode === 'desktop');
  $('btnPin').title = { off: 'Keep Deck open…', top: 'Staying above everything · click to change', desktop: 'Sitting on the desktop · click to change' }[S.pinMode];
  if (!changed || ['allView', 'groupAZ', 'showAll', 'iconSize'].includes(changed)) renderAll();
  if (changed === 'iconSize') renderFavs();
  if (changed === 'player' && !$('player').classList.contains('hidden')) Motion.anim($('player'), [{ opacity: 0, transform: 'translateY(6px) scale(.98)' }, { opacity: 1, transform: 'none' }], { duration: 480 });
  if (!changed || /^(show(?!All$|Rail$)|cols|order)/.test(changed)) applyLayout(currentLayout);
  if (changed === 'showRail') onScroll();
  if (changed === 'showSmart') renderSmart();
  if (typeof renderControls === 'function') renderControls();
  if (sys) renderStats(sys); else $('stats').classList.toggle('hidden', S.showStats === false);
  if (changed === 'onTop' || changed === 'pinMode') { if ($('settings').classList.contains('open')) drawSettings(false); }
}
function openSettings() {
  hideTip(); drawSettings(false); $('settings').classList.add('open');
  window.deck.snapInfo().then((i) => { const t = placeName(i); if (t !== placeText) { placeText = t; if (activeSettingsTab === 'window') drawSettings(false); } });
}
function closeSettings() { $('settings').classList.remove('open'); if (clockEditing) { clockEditing = false; window.deck.set('clockEdit', false); } }
$('btnSettings').onclick = () => ($('settings').classList.contains('open') ? closeSettings() : openSettings());
$('settingsClose').onclick = closeSettings;

$('btnPin').onclick = (e) => {
  hideTip(); const r = $('btnPin').getBoundingClientRect();
  Motion.menu(PIN_MODES.map(([mode, label]) => ({ label, radio: true, checked: stayMode() === mode, run: () => setStay(mode) })), { x: r.right, y: r.bottom + 6 });
};
window.deck.on('pin-mode', (mode) => { S.pinMode = mode; S.onTop = mode === 'top'; applyBody(); applySettings('pinMode'); });
$('btnMore').onclick = () => {
  hideTip(); const r = $('btnMore').getBoundingClientRect();
  Motion.menu([
    { label: 'Settings', run: openSettings },
    { label: 'Refresh app list', run: () => window.deck.rescan() },
    { label: `Show hidden apps (${hidden.length})`, disabled: !hidden.length, run: () => { hidden = []; window.deck.saveHidden([]); renderAll(); renderFavs(); } },
    'sep',
    { label: 'Show / hide', hint: hotkeyText, disabled: true },
    'sep',
    { label: 'Quit Deck', danger: true, run: () => window.deck.quit() },
  ], { x: r.right, y: r.bottom + 6 });
};
$('btnMin').onclick = () => window.deck.win('min');
$('btnClose').onclick = () => window.deck.win('close');

// ---------- wiring ----------
let deckBooted = false, pendingMedia = null;
window.deck.on('apps', setApps);
window.deck.on('media', (m) => { if (deckBooted) renderSessions(m.sessions); else pendingMedia = m.sessions; });
window.deck.on('hd-art', ({ key, art }) => {
  if (!key || !art) return;
  hdArts.set(key, art);
  const card = cards.get(key);
  if (card?.s) updateCard(card, card.s);
});
window.deck.on('vis', (v) => {
  if (!v) return;
  visState.bass = Number(v.bass) || 0;
  if (Array.isArray(v.b) && v.b.length >= 5) {
    for (let i = 0; i < 5; i++) visState.b[i] = Number(v.b[i]) || 0;
  }
  visState.at = performance.now();
  startMediaLoop();
});
window.deck.on('windows', (list) => {
  windows = list || []; computeRunning(); renderSmart(); refreshMarks(); updateHeaderStatus();
  if (deckBooted && sessions.length) renderSessions(sessions);
  if ($('q').value) { const s = sel; renderResults(); sel = Math.max(0, Math.min(s, resultItems.length - 1)); markSel(); }
});
window.deck.on('screens', (list) => { screensInfo = list || []; if ($('settings').classList.contains('open')) drawSettings(); });
window.deck.on('pin', pin);
window.deck.on('clock-scale', (v) => { clockCfg.scale = v; if ($('settings').classList.contains('open')) drawSettings(); });
window.deck.on('accent', (c) => document.body.style.setProperty('--accent', c));
window.deck.on('unpin', unpin);
window.deck.on('hide-app', hideApp);
window.deck.on('show-app', showInList);
$('showAll').onclick = () => setOption('showAll', !S.showAll);
window.deck.on('open-settings', openSettings);
window.deck.on('hidden', (h) => { hidden = h; renderAll(); renderFavs(); });
window.deck.on('recent', (r) => (recent = r));
window.deck.on('scanning', (on) => $('scanNote').classList.toggle('hidden', !on));
window.deck.on('focus-search', () => { $('q').focus(); $('q').select(); });
let restTimer = null;
window.deck.on('will-hide', () => {
  windowHidden = true;
  stopMediaLoop();
  Motion.closeMenu(true); hideTip();
  document.body.classList.remove('appear'); document.body.classList.add('leaving');
  clearTimeout(restTimer);
  restTimer = setTimeout(() => { restTimer = null; if (windowHidden) document.body.classList.add('at-rest'); }, 200);
});
window.deck.on('will-show', () => {
  windowHidden = false;
  clearTimeout(restTimer); restTimer = null;
  document.body.classList.remove('leaving', 'appear', 'at-rest');
  void document.body.offsetWidth;
  document.body.classList.add('appear');
  updateHeaderStatus();
  renderSmart();
  paintMediaCards();
  startMediaLoop();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && Motion.menuOpen) { Motion.closeMenu(); return; }
  if (e.key === 'Escape' && $('settings').classList.contains('open')) { closeSettings(); return; }
  if ($('settings').classList.contains('open') || $('folderPop').classList.contains('open')) return;
  if (e.target.tagName !== 'INPUT' && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) $('q').focus();
});

// start only once every script (features.js too) has run
let scrollSaveTimer = null;
$('scroller').addEventListener('scroll', () => {
  clearTimeout(scrollSaveTimer);
  scrollSaveTimer = setTimeout(() => { if (!$('q').value) Brain.setUi({ scrollTop: Math.round($('scroller').scrollTop) }); }, 400);
}, { passive: true });
window.addEventListener('DOMContentLoaded', () => window.deck.init().then((s) => {
  deckBooted = true;
  Brain.load(s.memory);
  const uiMem = Brain.getUi();
  if (uiMem.miniSq) document.body.classList.add('mini-sq');
  if (uiMem.settingsTab && SETTINGS_TABS.some((t) => t.id === uiMem.settingsTab)) activeSettingsTab = uiMem.settingsTab;
  pins = s.settings.pins; clockCfg = s.settings.clock || {}; folders = s.settings.folders || {}; hidden = s.settings.hidden || []; shown = s.settings.shown || []; recent = s.settings.recent || {};
  for (const k of Object.keys(S)) if (s.settings[k] !== undefined) S[k] = s.settings[k];
  startupOn = !!s.startup; screensInfo = s.screens || [];
  if (s.accent) document.body.style.setProperty('--accent', s.accent);
  hotkeyText = s.hotkey.replace(/Control/, 'Ctrl').replace(/\+/g, ' ');
  $('kbd').textContent = hotkeyText;
  windows = s.windows || [];
  currentLayout = s.layout || 'sidebar';
  applySettings();
  if (s.apps) setApps(s.apps); else { renderFavs(); $('scanNote').classList.remove('hidden'); }
  if (s.audio) { audio = s.audio; } if (s.radios) { radios = s.radios; } renderControls();
  if (s.sys) renderStats(s.sys);
  if (s.obs) renderObs(s.obs);
  const bootMedia = pendingMedia || s.media?.sessions || null;
  pendingMedia = null;
  if (bootMedia) renderSessions(bootMedia);
  updateHeaderStatus();
  if (uiMem.scrollTop > 0) requestAnimationFrame(() => { $('scroller').scrollTop = uiMem.scrollTop; });
  document.body.classList.add('appear');
  $('q').focus();
}));
