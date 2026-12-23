// Deck desktop clock (Mond-style): day · date · time with seconds. Styles: mond | line | big | pulse.
const $ = (id) => document.getElementById(id);
const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const params = new URLSearchParams(location.search);
const preview = params.has('style');                       // samples page: no window, fixed style
let cfg = { h24: true, scale: 1.25, seconds: true, style: params.get('style') || 'mond', locked: true };
let lastDay = '', pulseRaf = null;

// each character sits in a fixed-width slot, so nothing shifts; a changed digit rolls up and out, the new one rises in
function setCells(box, text, force) {
  if (box.dataset.t === text && !force) return;
  const prev = box.dataset.t || '';
  if (force || box.children.length !== text.length) {
    box.textContent = '';
    for (const ch of text) { const c = document.createElement('span'); c.className = 'cell' + (ch === ':' ? ' colon' : ''); const s = document.createElement('span'); s.textContent = ch; c.appendChild(s); box.appendChild(c); }
  } else {
    [...text].forEach((ch, i) => {
      if (prev[i] === ch) return;
      const cell = box.children[i], old = cell.lastElementChild;
      if (old) { old.className = 'out'; old.addEventListener('animationend', () => old.remove(), { once: true }); setTimeout(() => old.remove(), 600); }
      const s = document.createElement('span'); s.className = 'in'; s.textContent = ch; cell.appendChild(s);
    });
  }
  box.dataset.t = text;
}
function render(force) {
  const d = new Date();
  const day = DAYS[d.getDay()];
  if (day !== lastDay || force) {
    lastDay = day;
    const box = $('day'); box.textContent = '';
    [...day].forEach((ch, i) => { const s = document.createElement('span'); s.textContent = ch; s.style.setProperty('--d', i * 60 + 'ms'); s.style.setProperty('--i', i); box.appendChild(s); });
    $('date').textContent = `${d.getDate()}  ${MONTHS[d.getMonth()]},  ${d.getFullYear()}.`;
  }
  const H = cfg.h24 ? String(d.getHours()).padStart(2, '0') : String(d.getHours() % 12 || 12);
  setCells($('hm'), `${H}:${String(d.getMinutes()).padStart(2, '0')}`, force);
  setCells($('sec'), ':' + String(d.getSeconds()).padStart(2, '0'), force);
  $('ap').textContent = cfg.h24 ? '' : (d.getHours() < 12 ? ' AM' : ' PM');
}
function syncPulse() {
  const want = cfg.style === 'pulse' && !document.hidden;
  if (want && !pulseRaf) {
    const frame = () => {
      if (cfg.style !== 'pulse' || document.hidden) { pulseRaf = null; return; }
      const d = new Date(), f = (d.getSeconds() + d.getMilliseconds() / 1000) / 60;
      document.querySelector('.bar u').style.transform = `scaleX(${f.toFixed(4)})`;
      pulseRaf = requestAnimationFrame(frame);
    };
    pulseRaf = requestAnimationFrame(frame);
  } else if (!want && pulseRaf) {
    cancelAnimationFrame(pulseRaf);
    pulseRaf = null;
  }
}
document.addEventListener('visibilitychange', syncPulse);
function apply(c) {
  const prev = cfg;
  cfg = { ...cfg, ...c };
  document.documentElement.style.setProperty('--s', cfg.scale);
  if (cfg.locked && !cfg.edit) over = false;
  document.body.className = [`style-${cfg.style}`, cfg.seconds ? '' : 'no-seconds', cfg.edit ? 'edit' : '', cfg.locked && !cfg.edit ? 'locked' : '', over ? 'hover' : '', preview ? 'preview' : ''].filter(Boolean).join(' ');
  const needForce = !lastDay || prev.h24 !== cfg.h24 || prev.style !== cfg.style;
  render(needForce);
  syncPulse();
}
// tick exactly on each second
(function loop() { render(false); setTimeout(loop, 1000 - (Date.now() % 1000) + 5); })();

// hover over the text → tell Deck so the window becomes grabbable (the rest stays click-through)
let over = false;
function setOver(v) { if (cfg.locked && !cfg.edit) v = false; if (v === over) return; over = v; document.body.classList.toggle('hover', v); if (!preview) window.deck?.clockHover?.(v); }
addEventListener('mousemove', (e) => {
  if (dragging) return;
  const r = $('clock').getBoundingClientRect();
  setOver(e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom);
});
addEventListener('mouseleave', () => { if (!dragging) setOver(false); });
// drag: Deck moves the window while you hold the clock (works even though it never takes focus)
let dragging = null;
// resize: drag the corner handle, or scroll over the clock
let resizing = null, wheelTimer = null;
const clampS = (s) => Math.max(0.6, Math.min(3, s));
function showSize(s) { $('sizeTip').textContent = Math.round(s / 1.25 * 100) + '%'; }
$('grip').addEventListener('pointerdown', (e) => {
  if (preview || e.button !== 0 || (cfg.locked && !cfg.edit)) return;
  e.stopPropagation(); $('grip').setPointerCapture(e.pointerId);
  resizing = { x: e.screenX, y: e.screenY, s: cfg.scale, w: $('clock').offsetWidth }; document.body.classList.add('resizing'); showSize(cfg.scale);
  window.deck.clockResize('start');
});
$('grip').addEventListener('pointermove', (e) => {
  if (!resizing) return;
  const d = Math.max(e.screenX - resizing.x, (e.screenY - resizing.y) * 2.5);    // right or down grows it
  const s = clampS(resizing.s * (1 + d / resizing.w)); showSize(s);
  window.deck.clockResize('scale', +s.toFixed(3));
});
const endResize = () => { if (!resizing) return; resizing = null; document.body.classList.remove('resizing'); window.deck.clockResize('end'); };
$('grip').addEventListener('pointerup', endResize);
$('grip').addEventListener('lostpointercapture', endResize);
addEventListener('wheel', (e) => {
  if (preview || cfg.locked || !(over || cfg.edit)) return;
  e.preventDefault();
  const s = clampS(cfg.scale * (e.deltaY < 0 ? 1.06 : 1 / 1.06)); showSize(s);
  document.body.classList.add('resizing');
  window.deck.clockResize('scale', +s.toFixed(3));
  clearTimeout(wheelTimer); wheelTimer = setTimeout(() => { document.body.classList.remove('resizing'); window.deck.clockResize('end'); }, 700);
}, { passive: false });

$('clock').addEventListener('pointerdown', (e) => {
  if (preview || e.button !== 0 || !(over || cfg.edit)) return;
  $('clock').setPointerCapture(e.pointerId);
  dragging = { x: e.screenX, y: e.screenY }; document.body.classList.add('dragging');
  window.deck.clockDrag('start');
});
$('clock').addEventListener('pointermove', (e) => { if (dragging) window.deck.clockDrag('move', e.screenX - dragging.x, e.screenY - dragging.y); });
const endDrag = () => { if (!dragging) return; dragging = null; document.body.classList.remove('dragging'); window.deck.clockDrag('end'); };
$('clock').addEventListener('pointerup', endDrag);
$('clock').addEventListener('lostpointercapture', endDrag);
document.addEventListener('mouseout', (e) => { if (!e.relatedTarget) setOver(false); });

if (window.deck) {
  window.deck.on('clock-config', (c) => { apply(c); setTimeout(sendRect, 400); });
  window.deck.on('clock-hover', (v) => { if (cfg.locked && !cfg.edit) v = false; over = v; document.body.classList.toggle('hover', v); });
}
// where the text is inside the window (Deck checks the cursor against this)
function sendRect() { if (preview || !window.deck?.clockRect) return; const r = $('clock').getBoundingClientRect(); window.deck.clockRect({ x: r.left - 18, y: r.top - 18, w: r.width + 36, h: r.height + 36 }); }
new ResizeObserver(sendRect).observe(document.getElementById('clock'));
if (preview) apply({ scale: Number(params.get('scale') || 1) });
document.fonts.ready.then(() => render(true));
apply({});
