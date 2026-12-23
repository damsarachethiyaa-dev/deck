// Deck layouts: the same blocks, arranged per layout. Sidebar is the default.
// Blocks: stats, player, obs, ctrl (quick controls), favs, all (All apps).
const LAYOUTS = {
  sidebar: { name: 'Sidebar', head: ['stats'], top: ['player'], L: ['obs', 'ctrl', 'favs', 'all'], R: [] },
};
const BLOCKS = { stats: 'CPU, GPU and memory', player: 'Music player', obs: 'OBS stream buttons', ctrl: 'Wi-Fi, Bluetooth and volume', favs: 'Favorite apps', all: 'All apps' };
const BLOCK_NOTE = { stats: 'Under the search box', player: 'Appears when something plays', obs: 'Appears when OBS is open' };
const FIXED = ['stats', 'player'];   // these two have their own place; only the list parts can be reordered
const BLOCK_KEY = { stats: 'showStats', player: 'showPlayer', obs: 'showObs', ctrl: 'showControls', favs: 'showFavs', all: 'showAllApps' };
const DEFAULT_ORDER = ['stats', 'player', 'obs', 'ctrl', 'favs', 'all'];
let currentLayout = 'sidebar';

const blockEl = (b) => document.querySelector(`[data-block="${b}"]`);
function orderOf(list) {
  const order = Array.isArray(S.order) && S.order.length ? S.order : DEFAULT_ORDER;
  const idx = (x) => { const i = order.indexOf(x); return i < 0 ? 999 : i; };
  return list.slice().sort((a, b) => idx(a) - idx(b));
}
const blockEnabled = (b) => (b === 'ctrl' ? !!S.showControls : S[BLOCK_KEY[b]] !== false);
function blockOn(b) { const L = LAYOUTS[currentLayout]; return blockEnabled(b) && (!L.only || L.only.includes(b)); }

function applyLayout(name, animate) {
  if (!LAYOUTS[name]) name = 'sidebar';
  const changed = name !== currentLayout;
  currentLayout = name;
  const L = LAYOUTS[name];
  const place = () => {
    for (const k of Object.keys(LAYOUTS)) document.body.classList.toggle('layout-' + k, k === name);
    document.body.classList.toggle('two-col', L.R.length > 0);
    applyBody();
    for (const [area, list] of [[$('headArea'), L.head || []], [$('topArea'), L.top], [$('colL'), L.L], [$('colR'), L.R]]) for (const b of orderOf(list)) { const el = blockEl(b); if (el) area.appendChild(el); }
    for (const b of Object.keys(BLOCKS)) { const el = blockEl(b); if (el) el.classList.toggle('blk-off', !blockOn(b)); }
    applyCols();
    onScroll();
    for (const c of cards.values()) c.el.style.removeProperty('transform');
  };
  if (animate && changed && !Motion.reduce) {
    const a = Motion.anim(document.querySelector('.app'), [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.985)' }], { duration: 160, fill: 'forwards' });
    (a ? a.finished : Promise.resolve()).then(() => {
      if (a) a.cancel();
      place();
      Motion.anim(document.querySelector('.app'), [{ opacity: 0, transform: 'scale(.985)' }, { opacity: 1, transform: 'none' }], { duration: 420 });
    });
  } else place();
}
// icons per row: auto fits the width of whatever layout/column the grid is in
function applyCols() {
  const auto = !S.cols || S.cols === 'auto';
  document.body.classList.toggle('cols-auto', auto);
  if (!auto) document.body.style.setProperty('--cols', S.cols);
  else document.body.style.removeProperty('--cols');
}

// Settings → General → What Deck shows
function blockList() {
  const list = document.createElement('div'); list.className = 'blist';
  for (const b of [...FIXED, ...orderOf(Object.keys(BLOCKS).filter((x) => !FIXED.includes(x)))]) {
    const fixed = FIXED.includes(b);
    const row = document.createElement('div'); row.className = 'brow' + (fixed ? ' fixed' : ''); row.dataset.b = b; row.dataset.k = b; row.draggable = !fixed;
    row.innerHTML = '<span class="grip"><svg viewBox="0 0 16 16"><circle cx="6" cy="4" r="1"/><circle cx="10" cy="4" r="1"/><circle cx="6" cy="8" r="1"/><circle cx="10" cy="8" r="1"/><circle cx="6" cy="12" r="1"/><circle cx="10" cy="12" r="1"/></svg></span><span class="bname"><b></b><small></small></span><button class="sw"></button>';
    row.querySelector('.bname b').textContent = BLOCKS[b];
    row.querySelector('.bname small').textContent = BLOCK_NOTE[b] || '';
    const sw = row.querySelector('.sw'); sw.classList.toggle('on', blockEnabled(b));
    sw.setAttribute('aria-label', 'Show ' + BLOCKS[b]);
    sw.onclick = (e) => { e.stopPropagation(); const v = !blockEnabled(b); sw.classList.toggle('on', v); setOption(BLOCK_KEY[b], v); };
    if (!fixed) {
      row.ondragstart = (e) => { list.dataset.drag = b; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/deck-block', b); };
      row.ondragend = () => { row.classList.remove('dragging'); delete list.dataset.drag; saveOrder(list); };
      row.ondragover = (e) => {
        e.preventDefault(); const d = list.dataset.drag; if (!d || d === b) return;
        const dragged = list.querySelector(`[data-b="${d}"]`), rect = row.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        Motion.flip(list, () => list.insertBefore(dragged, after ? row.nextSibling : row), { duration: 260, enter: false });
      };
    }
    list.appendChild(row);
  }
  return list;
}
function saveOrder(list) {
  const order = [...list.querySelectorAll('.brow')].map((r) => r.dataset.b);
  S.order = order; window.deck.set('order', order); applyLayout(currentLayout);
}
window.deck.on('layout', (name) => { applyLayout(name, true); if ($('settings').classList.contains('open')) drawSettings(); });
