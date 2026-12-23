// Deck Brain: persistent memory + lightweight local intelligence engine.
// Learns app routines (time-of-day, transitions, query-to-app habits, volume preferences, UI state)
// and predicts what you need right now — 100% local, zero cloud, zero lag.
(() => {
  const DEFAULT_MEM = () => ({
    v: 1,
    totalLaunches: 0,
    lastApp: null,
    lastLaunchAt: 0,
    apps: {},          // id -> { n, at, hours: [24], days: [7], firstAt }
    pairs: {},         // "idA>idB" -> count (apps opened within 15 min of each other)
    queries: {},       // normalized query -> { id -> count }
    recentQueries: [], // latest 8 search queries
    volumes: {},       // exe basename (lc) -> 0..1 preferred volume
    ui: {
      settingsTab: 'general',
      scrollTop: 0,
      lastPlayerKey: null,
    },
  });

  let mem = DEFAULT_MEM();
  let saveTimer = null;

  function load(raw) {
    const base = DEFAULT_MEM();
    if (raw && typeof raw === 'object') {
      mem = {
        ...base,
        ...raw,
        apps: raw.apps && typeof raw.apps === 'object' ? raw.apps : {},
        pairs: raw.pairs && typeof raw.pairs === 'object' ? raw.pairs : {},
        queries: raw.queries && typeof raw.queries === 'object' ? raw.queries : {},
        recentQueries: Array.isArray(raw.recentQueries) ? raw.recentQueries.slice(0, 8) : [],
        volumes: raw.volumes && typeof raw.volumes === 'object' ? raw.volumes : {},
        ui: { ...base.ui, ...(raw.ui && typeof raw.ui === 'object' ? raw.ui : {}) },
      };
    } else {
      mem = base;
    }
  }

  function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      window.deck?.saveMemory?.(mem);
    }, 200);
  }

  function recordLaunch(id, fromQuery) {
    if (!id) return;
    const now = Date.now();
    const d = new Date(now);
    const h = d.getHours(), dow = d.getDay();
    let rec = mem.apps[id];
    if (!rec) {
      rec = { n: 0, at: 0, firstAt: now, hours: Array(24).fill(0), days: Array(7).fill(0) };
      mem.apps[id] = rec;
    }
    if (!Array.isArray(rec.hours) || rec.hours.length !== 24) rec.hours = Array(24).fill(0);
    if (!Array.isArray(rec.days) || rec.days.length !== 7) rec.days = Array(7).fill(0);
    rec.n += 1;
    rec.at = now;
    rec.hours[h] = (rec.hours[h] || 0) + 1;
    rec.days[dow] = (rec.days[dow] || 0) + 1;
    mem.totalLaunches += 1;

    // Learn app-to-app routine pairs (opened within 15 minutes of previous app)
    if (mem.lastApp && mem.lastApp !== id && now - (mem.lastLaunchAt || 0) < 15 * 60 * 1000) {
      const pk = `${mem.lastApp}>${id}`;
      mem.pairs[pk] = (mem.pairs[pk] || 0) + 1;
      // Keep pair table compact (top 300 transitions)
      const keys = Object.keys(mem.pairs);
      if (keys.length > 360) {
        keys.sort((a, b) => mem.pairs[a] - mem.pairs[b]).slice(0, 60).forEach((k) => delete mem.pairs[k]);
      }
    }
    mem.lastApp = id;
    mem.lastLaunchAt = now;

    // Learn query -> app association
    const q = (fromQuery || '').trim().toLowerCase();
    if (q.length >= 2) {
      if (!mem.queries[q]) mem.queries[q] = {};
      mem.queries[q][id] = (mem.queries[q][id] || 0) + 1;
      mem.recentQueries = [q, ...mem.recentQueries.filter((x) => x !== q)].slice(0, 8);
      const qKeys = Object.keys(mem.queries);
      if (qKeys.length > 240) delete mem.queries[qKeys[0]];
    }
    persist();
  }

  function recordQuery(raw) {
    const q = (raw || '').trim();
    if (q.length < 2) return;
    mem.recentQueries = [q, ...mem.recentQueries.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 8);
    persist();
  }

  function rememberVolume(exeBase, vol) {
    if (!exeBase) return;
    const k = String(exeBase).toLowerCase();
    mem.volumes[k] = Math.max(0, Math.min(1, Number(vol) || 0));
    persist();
  }

  function getVolume(exeBase) {
    if (!exeBase) return null;
    const v = mem.volumes[String(exeBase).toLowerCase()];
    return typeof v === 'number' ? v : null;
  }

  function setUi(patch) {
    mem.ui = { ...mem.ui, ...patch };
    persist();
  }

  function getUi() { return mem.ui || {}; }

  // Subsequence fuzzy score: "vsc" matches "Visual Studio Code", "lg" matches "LegionSpace"
  function fuzzyScore(name, q) {
    if (!q || q.length < 2) return 0;
    const n = name.toLowerCase();
    let qi = 0, score = 0, streak = 0;
    for (let i = 0; i < n.length && qi < q.length; i++) {
      if (n[i] === q[qi]) {
        const atWordStart = i === 0 || /[\s\-_.()]/.test(n[i - 1]) || (name[i] >= 'A' && name[i] <= 'Z');
        score += atWordStart ? 10 : 4;
        score += streak * 3;
        streak++;
        qi++;
      } else {
        streak = 0;
      }
    }
    return qi === q.length ? Math.min(48, Math.round(score / q.length * 4)) : 0;
  }

  // Boost search score using learned query->app habits + usage frequency + recency
  function searchBoost(appId, q) {
    let b = 0;
    const nq = (q || '').trim().toLowerCase();
    if (nq && mem.queries[nq]?.[appId]) b += Math.min(40, mem.queries[nq][appId] * 14);
    else if (nq.length >= 2) {
      // Partial prefix match against learned queries
      for (const [k, map] of Object.entries(mem.queries)) {
        if (k.startsWith(nq) && map[appId]) { b += Math.min(20, map[appId] * 6); break; }
      }
    }
    const rec = mem.apps[appId];
    if (rec) {
      b += Math.min(14, rec.n * 1.8);
      const ageHours = (Date.now() - (rec.at || 0)) / 36e5;
      if (ageHours < 1) b += 8;
      else if (ageHours < 24) b += 4;
      else if (ageHours < 168) b += 2;
    }
    return b;
  }

  // Predict top N apps the user is most likely to want right now
  function suggest(appsList, { runningIds = new Set(), hiddenSet = new Set(), recentLegacy = {}, limit = 5 } = {}) {
    const now = Date.now();
    const d = new Date(now);
    const h = d.getHours(), hPrev = (h + 23) % 24, hNext = (h + 1) % 24;
    const dow = d.getDay();
    const scored = [];

    for (const a of appsList) {
      if (hiddenSet.has(a.id)) continue;
      const rec = mem.apps[a.id];
      const leg = recentLegacy[a.id];
      const launches = (rec?.n || 0) + (rec ? 0 : (leg?.n || 0));
      const lastAt = Math.max(rec?.at || 0, leg?.at || 0);
      if (!launches && !runningIds.has(a.id)) continue;

      let s = 0;
      // 1. Frequency (logarithmic so one old app doesn't dominate forever)
      s += Math.log2(launches + 1) * 14;
      // 2. Recency decay (half-life ~18 hours)
      if (lastAt) {
        const ageH = Math.max(0, (now - lastAt) / 36e5);
        s += 28 * Math.exp(-ageH / 18);
      }
      // 3. Time-of-day routine match (current hour ± 1 hour)
      if (rec?.hours) {
        const hourHits = (rec.hours[h] || 0) * 1.0 + (rec.hours[hPrev] || 0) * 0.55 + (rec.hours[hNext] || 0) * 0.55;
        s += Math.min(26, hourHits * 7);
      }
      // 4. Day-of-week routine match
      if (rec?.days?.[dow]) s += Math.min(10, rec.days[dow] * 2.5);
      // 5. Context transition match: paired with currently open apps or last launched app
      let pairHits = 0;
      if (mem.lastApp && mem.lastApp !== a.id) pairHits += (mem.pairs[`${mem.lastApp}>${a.id}`] || 0) * 1.4;
      for (const rid of runningIds) {
        if (rid !== a.id) pairHits += (mem.pairs[`${rid}>${a.id}`] || 0);
      }
      s += Math.min(30, pairHits * 8);

      // Reason tag for subtle UX clarity
      let why = 'Frequent';
      if (pairHits >= 1) why = 'Often next';
      else if (rec?.hours && (rec.hours[h] || 0) >= 2) why = 'Usual now';
      else if (lastAt && (now - lastAt) < 2 * 36e5) why = 'Recent';

      if (s >= 10) scored.push({ app: a, score: s, why });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit);
  }

  function greeting(name) {
    const h = new Date().getHours();
    const first = (name || '').trim().split(/\s+/)[0] || '';
    const part = h < 5 ? 'Late night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : h < 22 ? 'Good evening' : 'Good night';
    return first ? `${part}, ${first}` : part;
  }

  function stats() {
    return {
      launches: mem.totalLaunches || 0,
      appsLearned: Object.keys(mem.apps || {}).length,
      routines: Object.keys(mem.pairs || {}).length,
      queries: Object.keys(mem.queries || {}).length,
    };
  }

  function reset() {
    mem = DEFAULT_MEM();
    window.deck?.saveMemory?.(mem);
  }

  window.Brain = {
    load, recordLaunch, recordQuery, rememberVolume, getVolume,
    setUi, getUi, fuzzyScore, searchBoost, suggest, greeting, stats, reset,
    get recentQueries() { return mem.recentQueries || []; },
  };
})();
