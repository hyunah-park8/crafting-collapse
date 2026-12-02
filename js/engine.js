/* Crafting Collapse — AND/OR craftability engine.
 * A recipe needs ALL of its slots (AND); a slot accepts ANY ONE candidate (OR);
 * an item is craftable if ANY of its recipes works (OR).
 * Everything here is recomputed in the browser for any ban set (single item,
 * tag group or a combination). See tools/build_data.py for the reference
 * implementation that produced the precomputed rankings.
 */
(function () {
  const D = window.CC_DATA;
  const N = D.items.length;
  const KEYS = D.keys; // lost_direct, lost_cascade, saved_alt, saved_sub, shielded

  const isRaw = new Uint8Array(N);
  D.items.forEach((it, i) => { it.i = i; if (it.src !== "craftable") isRaw[i] = 1; });

  const produced = Array.from({ length: N }, () => []);   // item -> recipe indices
  const consumers = Array.from({ length: N }, () => []);  // item -> recipe indices using it
  const down = Array.from({ length: N }, () => new Set()); // item -> result items
  D.recipes.forEach((r, ri) => {
    r.i = ri;
    produced[r.out].push(ri);
    const seen = new Set();
    r.slots.forEach(s => s.c.forEach(c => {
      if (!seen.has(c)) { consumers[c].push(ri); seen.add(c); }
      if (c !== r.out) down[c].add(r.out);
    }));
  });
  const byName = new Map(D.items.map((it, i) => [it.id, i]));

  function craftable(banSet) {
    const avail = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (isRaw[i] && !banSet.has(i)) avail[i] = 1;
    let changed = true;
    while (changed) {
      changed = false;
      for (const r of D.recipes) {
        if (avail[r.out] || banSet.has(r.out)) continue;
        let ok = true;
        for (const s of r.slots) {
          let any = false;
          for (const c of s.c) if (avail[c]) { any = true; break; }
          if (!any) { ok = false; break; }
        }
        if (ok) { avail[r.out] = 1; changed = true; }
      }
    }
    return avail;
  }

  function linkedOf(banSet) {
    const seen = new Uint8Array(N);
    const stack = [...banSet];
    while (stack.length) {
      const u = stack.pop();
      for (const w of down[u]) if (!seen[w] && !banSet.has(w)) { seen[w] = 1; stack.push(w); }
    }
    return seen;
  }

  const recipeAlive = (r, avail) => r.slots.every(s => s.c.some(c => avail[c]));

  /** Full outcome of a ban set. status[i] in
   *  "banned" | "unlinked" | lost_direct | lost_cascade | saved_alt | saved_sub | shielded */
  function evaluate(banArr) {
    const ban = new Set(banArr);
    const avail = craftable(ban);
    const linked = linkedOf(ban);
    const status = new Array(N).fill("unlinked");
    const gone = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (ban.has(i) || !avail[i]) gone[i] = 1;
    const counts = Object.fromEntries(KEYS.map(k => [k, 0]));
    for (const b of ban) status[b] = "banned";
    for (let x = 0; x < N; x++) {
      if (!linked[x] || ban.has(x)) continue;
      const rs = produced[x].map(ri => D.recipes[ri]);
      let st;
      if (!avail[x]) {
        const direct = rs.some(r => r.slots.some(s => s.c.some(c => ban.has(c))));
        st = direct ? "lost_direct" : "lost_cascade";
      } else {
        const touched = rs.filter(r => r.slots.some(s => s.c.some(c => gone[c])));
        if (isRaw[x] || touched.length === 0) st = "shielded";
        else st = touched.some(r => !recipeAlive(r, avail)) ? "saved_alt" : "saved_sub";
      }
      status[x] = st; counts[st]++;
    }
    // shortest distance from the ban through gone items (for "why" chains)
    const depth = new Int32Array(N).fill(-1);
    const q = [...ban]; q.forEach(b => depth[b] = 0);
    for (let h = 0; h < q.length; h++) {
      const u = q[h];
      for (const w of down[u]) if (depth[w] < 0 && gone[w]) { depth[w] = depth[u] + 1; q.push(w); }
    }
    const lost = counts.lost_direct + counts.lost_cascade;
    const linkedN = KEYS.reduce((a, k) => a + counts[k], 0);
    return { ban, avail, status, counts, lost, linked: linkedN, gone, depth };
  }

  /** Why is item x in its state? Returns per-recipe slot detail and a cause chain. */
  function explain(x, ev) {
    const recipes = produced[x].map(ri => {
      const r = D.recipes[ri];
      const slots = r.slots.map(s => {
        const left = s.c.filter(c => ev.avail[c] && !ev.ban.has(c));
        const goneC = s.c.filter(c => ev.gone[c]);
        return { slot: s, left, gone: goneC, ok: left.length > 0 };
      });
      return { r, slots, alive: slots.every(s => s.ok) };
    });
    // chain back to the ban: follow the gone candidate with the smallest depth
    const chain = [x];
    let cur = x, guard = 0;
    while (ev.depth[cur] > 0 && guard++ < 12) {
      let best = -1, bd = 1e9;
      for (const ri of produced[cur]) for (const s of D.recipes[ri].slots) for (const c of s.c)
        if (ev.gone[c] && ev.depth[c] >= 0 && ev.depth[c] < bd) { bd = ev.depth[c]; best = c; }
      if (best < 0) break;
      chain.push(best); cur = best;
      if (ev.ban.has(cur)) break;
    }
    return { recipes, chain: chain.reverse() };
  }

  window.CC = { D, N, KEYS, produced, consumers, byName, evaluate, explain, isRaw };
})();
