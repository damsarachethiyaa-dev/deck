// Deck motion kit (v4): nothing fades. Things spring, slide, scale and roll; exits roll away behind a clip.
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const EASE = 'cubic-bezier(.16, 1, .3, 1)';
  const SPRING = 'cubic-bezier(.25, 1, .35, 1)';   // calm: a long soft settle, no bounce
  const ROLL_OUT = ['inset(0 0 0 0)', 'inset(0 0 100% 0)'];
  // strip opacity / blur from any caller's frames; a frame that went to opacity 0 becomes a roll-up exit
  function clean(frames) {
    const exit = frames.length > 1 && frames[frames.length - 1].opacity === 0;
    const out = frames.map(({ opacity, filter, ...f }) => f);
    if (exit) { out[0].clipPath = ROLL_OUT[0]; out[out.length - 1].clipPath = ROLL_OUT[1]; }
    return out;
  }
  const anim = (el, frames, opts) => (reduce || !el.animate ? null : el.animate(clean(frames), { easing: EASE, fill: 'both', ...opts }));

  // FLIP: record positions, change the DOM, then glide everything from where it was to where it is.
  function flip(container, mutate, { duration = 300, enter = true, exitDuration = 160 } = {}) {
    const before = new Map(), looks = new Map();
    for (const el of container.children) if (el.dataset.k) { before.set(el.dataset.k, el.getBoundingClientRect()); looks.set(el.dataset.k, el.cloneNode(true)); }
    const ghosts = [];
    // elements about to disappear: fade a copy of them out in place
    const keep = new Set();
    mutate();
    for (const el of container.children) if (el.dataset.k) keep.add(el.dataset.k);
    for (const [k, r] of before) {
      if (keep.has(k)) continue;
      const g = looks.get(k);
      Object.assign(g.style, { margin: 0, position: 'fixed', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', pointerEvents: 'none', zIndex: 3 });
      g.classList.add('flip-ghost');
      document.body.appendChild(g);
      ghosts.push(g);
      const a = anim(g, [{ transform: 'scale(1)', clipPath: ROLL_OUT[0] }, { transform: 'scale(.94)', clipPath: ROLL_OUT[1] }], { duration: exitDuration });
      (a ? a.finished : Promise.resolve()).then(() => g.remove(), () => g.remove());
    }
    for (const el of container.children) {
      const k = el.dataset.k; if (!k) continue;
      const r0 = before.get(k), r1 = el.getBoundingClientRect();
      if (r0) {
        const dx = r0.left - r1.left, dy = r0.top - r1.top;
        if (dx || dy) anim(el, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration });
      } else if (enter) {
        anim(el, [{ transform: 'scale(.94)' }, { transform: 'none' }], { duration: duration + 260, delay: 30, easing: SPRING, fill: 'backwards' });
      }
    }
  }

  // Reveal: crisp scale-settle ripple as icons enter view.
  let io;
  function reveal(root, els) {
    if (reduce) return;
    if (!io) {
      io = new IntersectionObserver((entries) => {
        let i = 0;
        for (const en of entries) {
          if (!en.isIntersecting) continue;
          const el = en.target; io.unobserve(el);
          el.style.animationDelay = Math.min(i++ * 14, 160) + 'ms';
          el.classList.add('revealed');
        }
      }, { root, rootMargin: '0px 0px -4% 0px', threshold: 0.01 });
    }
    for (const el of els) { if (el.classList.contains('revealed')) continue; el.classList.add('to-reveal'); io.observe(el); }
  }
  function resetReveal() { if (io) { io.disconnect(); io = null; } }

  // Count-up for small numbers (section counts).
  function count(el, to) {
    const from = Number(el.dataset.n || 0); el.dataset.n = to;
    if (reduce || from === to || !to) { el.textContent = to || ''; return; }
    const t0 = performance.now(), d = 520;
    (function step(t) {
      const p = Math.min(1, (t - t0) / d), e = 1 - Math.pow(1 - p, 3);
      el.textContent = Math.round(from + (to - from) * e);
      if (p < 1) requestAnimationFrame(step);
    })(t0);
  }

  // Swap content with a soft cross-fade (text that changes: titles, labels).
  // Updates that arrive mid-swap are queued, so rapid metadata corrections never race or flicker.
  const textSwaps = new WeakMap();
  function swapText(el, text) {
    const st = textSwaps.get(el);
    if (el.textContent === text && !st?.busy) return;
    if (reduce || !el.textContent || !el.animate) {
      if (st?.anim) { try { st.anim.cancel(); } catch {} }
      el.textContent = text;
      if (st) { st.busy = false; st.pending = null; st.anim = null; }
      return;
    }
    let s = st;
    if (!s) { s = { busy: false, pending: null, anim: null }; textSwaps.set(el, s); }
    if (s.busy) { s.pending = text; return; }
    s.busy = true;
    const run = (next) => {
      s.pending = null;
      const out = anim(el, [{ transform: 'translateY(0)', clipPath: 'inset(0 0 0 0)' }, { transform: 'translateY(-20%)', clipPath: 'inset(0 0 100% 0)' }], { duration: 170, fill: 'forwards', easing: 'cubic-bezier(.55, 0, .7, .2)' });
      const commit = () => {
        if (out) { try { out.cancel(); } catch {} }
        el.textContent = next;
        const back = anim(el, [{ transform: 'translateY(20%)', clipPath: 'inset(100% 0 0 0)' }, { transform: 'none', clipPath: 'inset(0 0 0 0)' }], { duration: 460, easing: SPRING });
        const done = () => {
          if (back) { try { back.cancel(); } catch {} }
          s.anim = null;
          if (s.pending != null && s.pending !== el.textContent) run(s.pending);
          else { s.busy = false; s.pending = null; }
        };
        if (back) { s.anim = back; back.finished.then(done, done); } else done();
      };
      if (out) { s.anim = out; out.finished.then(commit, commit); } else commit();
    };
    run(text);
  }

  // ---------- in-app menus (animated, replace the plain Windows menus) ----------
  let openMenu = null;
  function closeMenu(instant) {
    if (!openMenu) return;
    const m = openMenu; openMenu = null;
    window.deck?.menuState?.(false);
    if (instant || reduce) { m.remove(); return; }
    const from = m.dataset.up ? 'inset(100% 0 0 0 round 12px)' : 'inset(0 0 100% 0 round 12px)';
    const a = anim(m, [{ transform: 'scale(1)', clipPath: 'inset(0 0 0 0 round 12px)' }, { transform: 'scale(.97)', clipPath: from }], { duration: 140, easing: 'cubic-bezier(.55, 0, .7, .2)' });
    (a ? a.finished : Promise.resolve()).then(() => m.remove());
  }
  // items: [{label, hint, icon, checked, radio, disabled, danger, run}] or 'sep'
  function menu(items, at) {
    closeMenu(true);
    const m = document.createElement('div'); m.className = 'menu'; m.setAttribute('role', 'menu');
    let i = 0;
    for (const it of items) {
      if (it === 'sep') { const s = document.createElement('div'); s.className = 'menu-sep'; m.appendChild(s); continue; }
      const b = document.createElement('button'); b.className = 'menu-item' + (it.danger ? ' danger' : ''); b.disabled = !!it.disabled; b.setAttribute('role', 'menuitem');
      const mark = document.createElement('span'); mark.className = 'menu-mark' + (it.radio ? ' radio' : '') + (it.checked ? ' on' : ''); b.appendChild(mark);
      const l = document.createElement('span'); l.className = 'menu-label'; l.textContent = it.label; b.appendChild(l);
      if (it.hint) { const h = document.createElement('span'); h.className = 'menu-hint'; h.textContent = it.hint; b.appendChild(h); }
      b.style.animationDelay = (i++ * 18) + 'ms';
      b.onclick = (e) => { e.stopPropagation(); closeMenu(); it.run && setTimeout(it.run, 60); };
      m.appendChild(b);
    }
    document.body.appendChild(m);
    // place inside the window, growing from the click point
    const w = m.offsetWidth, h = m.offsetHeight;
    let x = at.x, y = at.y, ox = 'left', oy = 'top';
    if (x + w > innerWidth - 8) { x = Math.max(8, at.x - w); ox = 'right'; }
    if (y + h > innerHeight - 8) { y = Math.max(8, at.y - h); oy = 'bottom'; }
    y = Math.max(8, Math.min(y, Math.max(8, innerHeight - h - 8)));
    Object.assign(m.style, { left: x + 'px', top: y + 'px', transformOrigin: `${oy} ${ox}` });
    if (oy === 'bottom') m.dataset.up = '1';
    anim(m, [{ transform: 'scale(.96)', clipPath: oy === 'bottom' ? 'inset(100% 0 0 0 round 12px)' : 'inset(0 0 100% 0 round 12px)' }, { transform: 'scale(1)', clipPath: 'inset(0 0 0 0 round 12px)' }], { duration: 380, fill: 'backwards' });
    openMenu = m;
    window.deck?.menuState?.(true);
    const first = m.querySelector('.menu-item:not(:disabled)'); first && first.focus({ preventScroll: true });
    m.addEventListener('keydown', (e) => {
      const list = [...m.querySelectorAll('.menu-item:not(:disabled)')];
      if (!list.length) { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } return; }
      const idx = list.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); list[(idx + 1) % list.length].focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); list[(idx - 1 + list.length) % list.length].focus(); }
      if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); }
    });
  }
  addEventListener('pointerdown', (e) => { if (openMenu && !openMenu.contains(e.target)) closeMenu(); }, true);
  addEventListener('blur', () => closeMenu(true));
  addEventListener('resize', () => closeMenu(true));

  window.Motion = { SPRING, anim, flip, reveal, resetReveal, count, swapText, menu, closeMenu, get menuOpen() { return !!openMenu; }, reduce, EASE };
})();
