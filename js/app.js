/* Crafting Collapse — interface (D3 v7). Three task-specific views:
 *  ① Which ban hurts?   (T1) ranked list of every ban, each bar split by outcome
 *  ② What breaks?       (T2) unit atlas of all items by craft step, coloured by outcome
 *  ③ Why?               (T2, T3) one item, recipe by recipe (AND across, OR down)
 */
(function () {
  const { D, N, KEYS, produced, byName, evaluate, explain } = window.CC;
  const items = D.items;

  // ---------------- vocabulary ----------------
  const COLOR = {
    lost_direct: "#b2182b", lost_cascade: "#ef8a62", saved_alt: "#2166ac", saved_sub: "#67a9cf",
    shielded: "#c7cfc4", unlinked: "#ebeae5", banned: "#111111",
  };
  const LABEL = {
    lost_direct: "Lost (uses ban directly)", lost_cascade: "Lost (cascade)", saved_alt: "Saved by another recipe",
    saved_sub: "Saved by a substitute", shielded: "Linked, untouched", unlinked: "Not linked", banned: "Banned",
  };
  const SHORT = { lost_direct: "lost · direct", lost_cascade: "lost · cascade", saved_alt: "saved · other recipe",
    saved_sub: "saved · substitute", shielded: "untouched", unlinked: "not linked", banned: "banned" };
  // Redundant channel so the picture survives greyscale / colour-vision deficiency ("get it right in black and white"):
  // losses = solid fill (the answer, most salient); survivors = hollow outline; untouched = light grey.
  const HOLLOW = new Set(["saved_alt", "saved_sub"]);
  const swatch = k => HOLLOW.has(k) ? `background:#fff;box-shadow:inset 0 0 0 2.5px ${COLOR[k]}` : `background:${COLOR[k]}`;
  const nice = s => s.replace(/_/g, " ");
  const nm = i => nice(items[i].id);
  const fmt = d3.format(",");
  const TYPE = { crafting_shaped: "crafting table", crafting_shapeless: "crafting table", crafting_transmute: "crafting table",
    crafting_dye: "crafting table", smelting: "furnace", blasting: "blast furnace", smoking: "smoker",
    campfire_cooking: "campfire", stonecutting: "stonecutter", smithing_transform: "smithing table" };

  // ---------------- scenarios (all possible bans) ----------------
  const scen = [];
  items.forEach((it, i) => {
    const lost = it.s[0] + it.s[1], linked = d3.sum(it.s);
    scen.push({ key: "i" + i, label: nice(it.id), members: [i], s: it.s, lost, linked, group: false });
  });
  D.groups.forEach(g => {
    const lost = g.s[0] + g.s[1], linked = d3.sum(g.s);
    scen.push({ key: "g" + g.id, label: `${g.id} (${g.members.length})`, members: g.members, s: g.s, lost, linked,
      group: true, onlyTogether: g.onlyTogether, unionSingles: g.unionSingles, sumSingles: g.sumSingles, tag: g.id });
  });
  const maxLinked = d3.max(scen, d => d.linked);
  const TABS = [
    { id: "hurt", name: "Hurts<br>most", note: "Bans ranked by how many items become <b>impossible to craft</b>.",
      rows: () => scen.filter(d => d.lost > 0).sort((a, b) => b.lost - a.lost || b.linked - a.linked),
      rest: n => `The other ${fmt(scen.length - n)} bans make nothing impossible to craft.` },
    { id: "scary", name: "Looks scary,<br>isn’t", note: "Many items depend on these, yet almost nothing is lost: <b>alternatives absorb the ban</b> (long bar right of the line, almost nothing left of it).",
      rows: () => scen.filter(d => d.linked > 0).sort((a, b) => (b.linked - b.lost) - (a.linked - a.lost)),
      rest: n => `The other ${fmt(scen.length - n)} bans have no items depending on them.` },
    { id: "nobackup", name: "No<br>backup", note: "Every linked item is lost (bar lies entirely left of the line): <b>single points of failure</b>, no recipe or substitute helps.",
      rows: () => scen.filter(d => d.lost >= 3 && d.lost === d.linked).sort((a, b) => b.lost - a.lost),
      rest: () => "Bans with fewer than 3 linked items, or with at least one linked item surviving, are left out." },
    { id: "together", name: "Only<br>together", note: "Tag groups banned at once. <span style='color:#6a3d9a'><b>Purple</b></span> = items lost <b>only</b> when the whole group is banned, not by any single member.",
      rows: () => scen.filter(d => d.group).sort((a, b) => b.onlyTogether - a.onlyTogether || b.lost - a.lost),
      rest: () => "These are all tag groups with distinct members." },
    { id: "all", name: "All<br>bans", note: "Every possible ban (1,333 items + 29 tag groups), ranked by loss, then by linked items. Browse it to discover candidates you did not know by name.",
      rows: () => scen.slice().sort((a, b) => b.lost - a.lost || b.linked - a.linked || d3.ascending(a.label, b.label)),
      rest: () => "Nothing is left out." },
  ];

  // ---------------- state ----------------
  const DEFAULT = { ban: D.groups.find(g => g.id === "#logs").members.slice(), label: ["#logs (" + D.groups.find(g => g.id === "#logs").members.length + ")"], target: byName.get("crafting_table") };
  const S = { ban: [], banLabel: [], ev: null, preview: null, target: null, tab: "together", mode: "spread", focus: null, hl: null, search: "" };

  // undo history: every applied ban can be taken back (recover from mistakes)
  const hist = [];
  function setBan(members, labels, keepTarget, fromUndo) {
    if (!fromUndo && S.ev) { hist.push({ ban: S.ban, label: S.banLabel, target: S.target }); if (hist.length > 50) hist.shift(); }
    S.ban = [...new Set(members)];
    S.banLabel = labels;
    S.ev = evaluate(S.ban);
    S.ev.together = togetherInfo(S.ban, S.ev);
    if (!keepTarget) S.target = pickTarget(S.ev);
    renderAll(true);
  }
  function undo() {
    const h = hist.pop();
    if (!h) return;
    S.target = h.target;
    setBan(h.ban, h.label, true, true);
  }
  function togetherInfo(ban, ev) {
    if (ban.length < 2) return null;
    const union = new Set();
    let sum = 0;
    for (const b of ban) {
      const e = evaluate([b]);
      for (let i = 0; i < N; i++) if ((e.status[i] === "lost_direct" || e.status[i] === "lost_cascade") && !ev.ban.has(i)) { union.add(i); } // members are "banned", not "lost", in the group
      sum += e.lost;
    }
    let only = 0;
    for (let i = 0; i < N; i++) if ((ev.status[i] === "lost_direct" || ev.status[i] === "lost_cascade") && !union.has(i)) only++;
    return { only, union: union.size, sum };
  }
  function pickTarget(ev) {
    // the most informative item: a saved one if any (explains absorption), else the most-used lost one
    const order = ["saved_alt", "saved_sub", "lost_cascade", "lost_direct"];
    for (const k of order) {
      const c = d3.range(N).filter(i => ev.status[i] === k);
      if (c.length) return d3.greatest(c, i => items[i].nc);
    }
    return S.ban[0];
  }

  // ---------------- header ----------------
  d3.select("#meta").text(`Minecraft Java ${D.version} · ${fmt(D.recipes.length)} recipes · ${fmt(N)} items · ${fmt(scen.length)} possible bans`);
  d3.select("#reset").on("click", () => { S.target = DEFAULT.target; setBan(DEFAULT.ban, DEFAULT.label, true); });
  d3.select("#undo").on("click", undo);
  d3.select(window).on("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && document.activeElement.tagName !== "INPUT") { e.preventDefault(); undo(); }
  });

  function renderNow() {
    const isDefault = S.banLabel.join() === DEFAULT.label.join();
    d3.select("#nowshowing").text(isDefault ? `Example loaded: all ${DEFAULT.ban.length} logs banned` : `Now: ban ${S.banLabel.join(" + ")}`);
  }
  function renderHeader() {
    renderNow();
    const chips = d3.select("#banchips").selectAll("span.chip").data(S.banLabel, d => d);
    chips.exit().remove();
    const en = chips.enter().append("span").attr("class", "chip");
    en.append("span").text(d => d);
    en.append("button").attr("title", "Remove from ban").text("×").on("click", (e, d) => removeBanLabel(d));
    renderSummary(d3.select("#summary"), S.preview ? S.preview.ev : S.ev, S.preview ? S.preview.label : null);
    d3.select("#undo").property("disabled", !hist.length);
  }
  function removeBanLabel(lbl) {
    const keep = S.banLabel.filter(l => l !== lbl);
    if (!keep.length) return;
    const members = keep.flatMap(l => (scen.find(s => s.label === l) || { members: [] }).members);
    setBan(members, keep, true);
  }
  function renderSummary(sel, ev, previewLabel) {
    sel.html("");
    const w = sel.node().getBoundingClientRect().width || 900, H = 26;
    const svg = sel.append("svg").attr("width", w).attr("height", H + 2);
    // while previewing, the applied ban stays visible as a thin bar on the SAME scale (eyes beat memory)
    const cur = previewLabel ? S.ev : null;
    const x = d3.scaleLinear().domain([0, Math.max(ev.linked, cur ? cur.linked : 0, 1)]).range([0, w - 2]);
    const bar = (e, y, h, labels) => {
      let acc = 0;
      KEYS.forEach(k => {
        const v = e.counts[k];
        if (!v) return;
        const g = svg.append("g").attr("transform", `translate(${x(acc)},${y})`);
        const bw = Math.max(1, x(v) - 1);
        if (HOLLOW.has(k)) g.append("rect").attr("x", 1).attr("y", 1).attr("width", Math.max(0.5, bw - 2)).attr("height", h - 2).attr("rx", 3)
          .attr("fill", "#fff").attr("stroke", COLOR[k]).attr("stroke-width", labels ? 2.2 : 1.4);
        else g.append("rect").attr("width", bw).attr("height", h).attr("rx", 3).attr("fill", COLOR[k]);
        const full = `${v} ${SHORT[k]}`, fits = x(v) > full.length * 7 + 10;
        if (labels && x(v) > 22) g.append("text").attr("x", 6).attr("y", h / 2 + 4.5)
          .attr("fill", HOLLOW.has(k) ? COLOR.saved_alt : k === "shielded" ? "#1d232b" : "#fff")
          .style("font-size", "12px").style("font-weight", 700).text(fits ? full : v);
        acc += v;
      });
    };
    if (cur) { bar(ev, 0, 18, true); bar(cur, 21, 6, false); }
    else bar(ev, 0, H, true);
    const t = sel.append("div").attr("class", "sumtext");
    const saved = ev.counts.saved_alt + ev.counts.saved_sub;
    t.html(`${previewLabel ? `<span class="together">Preview: ${previewLabel} (thin bar = current ban, ${cur.lost} lost) — click to apply.</span> ` : ""}` +
      `<b>${fmt(ev.linked)}</b> items are linked to the ban → <b style="color:${COLOR.lost_direct}">${fmt(ev.lost)} lost</b>, ` +
      `<b style="color:${COLOR.saved_alt}">${saved} saved</b> by an alternative, <b>${fmt(ev.counts.shielded)}</b> untouched.` +
      (ev.together ? ` <span class="together">${ev.together.only} lost only because these are banned together</span> (only ${fmt(ev.lost - ev.together.only)} of the ${fmt(ev.lost)} are also lost when a single one is banned).` : ""));
  }

  // ---------------- ① ranking ----------------
  const tabs = d3.select("#tabs").selectAll("button").data(TABS).join("button").html(d => d.name)
    .on("click", (e, d) => { S.tab = d.id; renderRanking(); });
  d3.select("#search").on("input", e => { S.search = e.target.value.trim().toLowerCase(); renderRanking(); });

  // Every candidate stays reachable by scrolling: no top-N cut-off (an overview must not depend on knowing names).
  // Rows and bars are built once per tab/search/width; applying a ban only moves the highlight.
  let rankKey = "", rankN = 0;
  const rankPos = d3.select("#rankpos");
  function updateRankPos() {
    const el = document.getElementById("ranking"), rowsEl = el.querySelectorAll("div.rrow");
    if (!rowsEl.length) { rankPos.text("No bans to show."); return; }
    const top = el.scrollTop, bot = top + el.clientHeight, base = rowsEl[0].offsetTop;
    let first = 0, last = 0;
    rowsEl.forEach((r, i) => { const y = r.offsetTop - base; if (y + r.offsetHeight <= top + 2) first = i + 1; if (y < bot) last = i + 1; });
    rankPos.html(`Showing <b>${fmt(Math.min(first + 1, rankN))}–${fmt(last)}</b> of <b>${fmt(rankN)}</b>` +
      (last < rankN ? ` · scroll for ${fmt(rankN - last)} more ↓` : " · end of list"));
  }
  d3.select("#ranking").on("scroll", updateRankPos);
  function renderRanking() {
    tabs.classed("on", d => d.id === S.tab);
    const tab = TABS.find(t => t.id === S.tab);
    const box = d3.select("#ranking");
    const bw = Math.max(90, document.getElementById("ranking").clientWidth - 104 - 74 - 12);
    const key = `${S.tab}|${S.search}|${bw}`;
    const cur = S.banLabel.join("|");
    if (key === rankKey) { box.selectAll("div.rrow").classed("on", d => d.label === cur); return; }
    const newList = key.split("|").slice(0, 2).join("|") !== rankKey.split("|").slice(0, 2).join("|");
    rankKey = key;
    let rows = tab.rows();
    if (S.search) rows = scen.filter(d => d.label.toLowerCase().includes(S.search.replace(/^#/, "#")) || d.label.toLowerCase().includes(S.search.replace(/_/g, " ")))
      .sort((a, b) => b.lost - a.lost);
    d3.select("#tabnote").html(S.search
      ? `<b>${fmt(rows.length)}</b> bans match “${S.search}”, ranked by loss.`
      : `${tab.note} <span class="cnt"><b>${fmt(rows.length)}</b> bans, all listed (scroll). ${tab.rest(rows.length)}</span>`);
    const rank = new Map(rows.map((d, i) => [d.key, i + 1]));
    const sel = box.selectAll("div.rrow").data(rows, d => d.key).join(enter => {
      const r = enter.append("div").attr("class", "rrow");
      r.append("span").attr("class", d => "nm" + (d.group ? " grp" : "")).text(d => d.label);
      r.append("svg").attr("class", "bar").attr("height", 14);
      r.append("span").attr("class", "num");
      r.filter(d => d.group).append("span").attr("class", "tog");
      r.on("mouseenter", (e, d) => startPreview(d)).on("mouseleave", endPreview)
        .on("click", (e, d) => {
          endPreview();
          if (e.shiftKey) setBan([...S.ban, ...d.members], [...S.banLabel.filter(l => l !== d.label), d.label]);
          else setBan(d.members, [d.label]);
        });
      return r;
    });
    sel.order();
    sel.classed("on", d => d.label === cur);
    sel.select("span.nm").attr("title", d => `#${rank.get(d.key)} of ${rows.length} · ${d.label}`);
    // LineUp-style re-alignment of the stacked bars: losses grow LEFT from a shared baseline, survivors grow RIGHT,
    // so both "how much is lost" and "how much survives" are read as lengths from a common baseline.
    const maxLost = d3.max(scen, d => d.lost), maxSurv = d3.max(scen, d => d.linked - d.lost);
    const x = d3.scaleLinear().domain([0, maxLost + maxSurv]).range([0, bw]);
    const base = x(maxLost);
    d3.select(".rankhead .rh2 span:first-child").style("width", (base + 2) + "px");
    sel.select("svg.bar").filter(function () { return this.__bw !== bw; }).attr("width", bw + 4).each(function (d) {
      this.__bw = bw;
      const g = d3.select(this); g.selectAll("*").remove();
      const seg = (k, x0, v) => {
        if (!v) return;
        if (HOLLOW.has(k)) g.append("rect").attr("x", x0 + 0.6).attr("y", 2.6).attr("width", Math.max(0.6, x(v) - 1.2)).attr("height", 8.8)
          .attr("fill", "#fff").attr("stroke", COLOR[k]).attr("stroke-width", 1.2);
        else g.append("rect").attr("x", x0).attr("y", 2).attr("width", Math.max(0.8, x(v))).attr("height", 10).attr("fill", COLOR[k]);
      };
      const [ld, lc, sa, ss, sh] = d.s;
      seg("lost_direct", base - x(ld), ld);             // direct loss next to the baseline
      seg("lost_cascade", base - x(ld + lc), lc);       // cascade beyond it
      seg("saved_alt", base, sa);
      seg("saved_sub", base + x(sa), ss);
      seg("shielded", base + x(sa + ss), sh);
      g.append("line").attr("x1", base).attr("x2", base).attr("y1", 0).attr("y2", 14).attr("stroke", "#1d232b").attr("stroke-width", 1);
      if (d.group && d.onlyTogether > 0) {
        // explicit difference: the part of the loss that exists only when the group is banned together (outermost part)
        const lost = ld + lc;
        g.append("rect").attr("x", base - x(lost)).attr("y", 0).attr("width", Math.max(1, x(d.onlyTogether))).attr("height", 14)
          .attr("fill", "none").attr("stroke", "#6a3d9a").attr("stroke-width", 1.6);
      }
    });
    sel.select("span.num").html(d => `<b>${d.lost}</b> / ${d.linked}`);
    // second line only where it answers the tab's question (less text elsewhere)
    sel.select("span.tog").style("display", S.tab === "together" && !S.search ? null : "none")
      .text(d => d.onlyTogether > 0 ? `+${d.onlyTogether} lost only together · alone: ${d.unionSingles}` : "no extra loss when combined");
    if (newList) box.node().scrollTop = 0;
    rankN = rows.length;
    requestAnimationFrame(updateRankPos);
  }
  let previewTimer = null;
  function startPreview(d) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      const ev = evaluate(d.members);
      ev.together = d.group ? { only: d.onlyTogether, union: d.unionSingles } : null;
      S.preview = { ev, label: "ban " + d.label };
      renderHeader(); colorAtlas();
      d3.select("#previewnote").text(`Previewing “ban ${d.label}” — click the row to apply, Shift+click to add it to the current ban.`);
    }, 60);
  }
  function endPreview() {
    clearTimeout(previewTimer);
    if (!S.preview) return;
    S.preview = null; renderHeader(); colorAtlas(); d3.select("#previewnote").text("");
  }

  // ---------------- ② atlas ----------------
  // One control, three views of the same 1,333 squares (object constancy: squares move, they are never redrawn):
  //  spread : where the ban's effect travels. Column = dependency distance from the ban, block = outcome
  //           (aggregates thousands of paths into one picture, like LifeFlow/OutFlow, coloured by outcome)
  //  step   : every item, by craft step and category (overview of the whole game)
  //  damage : every item, coloured by the loss if it alone were banned (find candidates before choosing)
  const CATS = ["raw", "building", "blocks", "redstone", "equipment", "food", "misc"];
  const CATNAME = { raw: "raw", building: "building", blocks: "blocks", redstone: "redstone", equipment: "equipment", food: "food", misc: "other" };
  const STEPNAME = ["step 0 · raw", "step 1", "step 2", "step 3", "step 4"];
  const stepLabel = (s, n) => s === 4 ? `step 4 · ${n}` : `${STEPNAME[s]} (${n})`;
  const MODES = [
    { id: "spread", t: "Spread from the ban", sub: "How far does the ban reach? Column = shortest dependency distance from the ban (potential dependency steps, not the loss path itself); one square = one item." },
    { id: "step", t: "All items by craft step", sub: "All 1,333 items by craft step and category, coloured by the current ban. One square = one item." },
    { id: "damage", t: "Damage if banned alone", sub: "All 1,333 items: darker = more items lost if that item alone were banned. Use it to find candidates." },
  ];
  const modeBtns = d3.select("#colormode").selectAll("button").data(MODES)
    .join("button").text(d => d.t).on("click", (e, d) => { S.mode = d.id; S.focus = null; colorAtlas(false, true); });
  const dmg = d3.scaleSequentialSqrt([0, d3.max(items, it => it.s[0] + it.s[1])], d3.interpolateReds);
  // one-hop neighbourhood in the recipe graph (for the dynamic highlight layer)
  const down = Array.from({ length: N }, () => new Set()), up = Array.from({ length: N }, () => new Set());
  D.recipes.forEach(r => r.slots.forEach(s => s.c.forEach(c => { if (c !== r.out) { down[c].add(r.out); up[r.out].add(c); } })));
  function distanceFrom(ban) {
    const d = new Int32Array(N).fill(-1), q = [...ban];
    q.forEach(b => d[b] = 0);
    for (let h = 0; h < q.length; h++) { const u = q[h]; for (const w of down[u]) if (d[w] < 0) { d[w] = d[u] + 1; q.push(w); } }
    return d;
  }
  let cellPos = [], CS = 10, atlasExtra = null;
  const ORDER = ["banned", "lost_direct", "lost_cascade", "saved_alt", "saved_sub", "shielded"];

  function layoutStep(W, H) {
    const byStep = d3.range(5).map(s => items.filter(it => it.step === s));
    const gap = 16, top = 22, tot = N;
    let best = null;
    for (let cs = 16; cs >= 6; cs--) {
      const per = Math.floor((W - gap * 4) / cs);
      let cpr = byStep.map(a => Math.max(4, Math.floor(per * a.length / tot)));
      while (d3.sum(cpr) > per) { const k = d3.maxIndex(cpr); cpr[k]--; }
      while (d3.sum(cpr) < per) { const k = d3.maxIndex(byStep, (a, s) => a.length / cpr[s]); cpr[k]++; }
      const heights = byStep.map((a, s) => {
        let h = top;
        CATS.forEach(c => { const n = a.filter(it => it.cat === c).length; if (n) h += 13 + Math.ceil(n / cpr[s]) * cs + 4; });
        return h;
      });
      best = { cs, cpr, h: d3.max(heights) };
      if (best.h <= H) break;
    }
    const { cs, cpr } = best, pos = new Array(N), labels = [];
    let x0 = 0;
    byStep.forEach((arr, s) => {
      const colW = cpr[s] * cs;
      labels.push({ x: x0, y: 12, t: stepLabel(s, arr.length), b: true });
      let y = top;
      CATS.forEach(c => {
        const g = arr.filter(it => it.cat === c)
          .sort((a, b) => (b.s[0] + b.s[1]) - (a.s[0] + a.s[1]) || d3.sum(b.s) - d3.sum(a.s) || d3.ascending(a.id, b.id));
        if (!g.length) return;
        labels.push({ x: x0, y: y + 9, t: `${CATNAME[c]} ${g.length}` });
        y += 13;
        g.forEach((it, k) => { pos[it.i] = { x: x0 + (k % cpr[s]) * cs, y: y + Math.floor(k / cpr[s]) * cs }; });
        y += Math.ceil(g.length / cpr[s]) * cs + 4;
      });
      x0 += colW + gap;
    });
    return { pos, labels, cs, h: best.h, extra: null };
  }

  function layoutSpread(W, H, ev) {
    const dist = distanceFrom(ev.ban);
    const maxD = Math.max(1, d3.max(dist));
    const cols = d3.range(maxD + 1).map(d => {
      const its = d3.range(N).filter(i => dist[i] === d);
      const blocks = ORDER.map(k => ({ k, its: its.filter(i => ev.status[i] === k).sort((a, b) => items[b].nc - items[a].nc || a - b) })).filter(b => b.its.length);
      return { d, its, blocks };
    });
    const lastLoss = d3.max(cols, c => c.blocks.some(b => b.k.startsWith("lost")) ? c.d : 0);
    const gap = 14, top = 60;
    const colW = Math.min(170, (W - gap * maxD) / (maxD + 1));
    let best = null;
    for (let cs = 16; cs >= 4; cs--) {
      const cpr = Math.max(1, Math.floor(colW / cs));
      const h = top + d3.max(cols, c => d3.sum(c.blocks, b => Math.ceil(b.its.length / cpr) * cs + 5));
      best = { cs, cpr, h };
      if (h <= H) break;
    }
    const { cs, cpr } = best, pos = new Array(N).fill(null), labels = [];
    labels.push({ x: 0, y: 11, t: "ban", b: true });
    labels.push({ x: colW + gap, y: 11, t: "Shortest dependency distance from the ban (steps) →", b: true });
    cols.forEach(c => {
      const x0 = c.d * (colW + gap);
      labels.push({ x: x0, y: 27, t: c.d === 0 ? `${c.its.length} banned` : `${c.d}`, b: c.d > 0, sz: c.d > 0 ? "13px" : null });
      if (c.d > 0) labels.push({ x: x0 + (String(c.d).length * 8 + 4), y: 27, t: `(${c.its.length})` });
      const lost = c.its.filter(i => ev.status[i].startsWith("lost")).length;
      const sav = c.its.filter(i => HOLLOW.has(ev.status[i])).length;
      if (c.d > 0) labels.push({ x: x0, y: 40, t: `${lost} lost`, fill: lost ? COLOR.lost_direct : "#8b939d", w: 700 });
      if (c.d > 0 && sav) labels.push({ x: x0, y: 52, t: `${sav} saved`, fill: COLOR.saved_alt, w: 700 });
      let y = top;
      c.blocks.forEach(bk => {
        bk.its.forEach((i, k) => { pos[i] = { x: x0 + (k % cpr) * cs, y: y + Math.floor(k / cpr) * cs }; });
        y += Math.ceil(bk.its.length / cpr) * cs + 5;
      });
    });
    // explicit annotation of the answer: where the collapse stops
    const extra = (lastLoss > 0 && lastLoss < maxD) ? { x: (lastLoss + 1) * (colW + gap) - gap / 2, h: best.h, d: lastLoss } : null;
    const hidden = d3.range(N).filter(i => dist[i] < 0).length;
    return { pos, labels, cs, h: best.h, extra, hidden };
  }

  function layoutAtlas() {
    // build the skeleton once; placeCells() moves the squares
    const svg = d3.select("#atlas");
    svg.selectAll("*").remove();
    svg.append("g").attr("class", "labels");
    svg.append("g").attr("class", "frontier");
    svg.append("g").attr("class", "cells").selectAll("rect").data(items).join("rect").attr("class", "cell")
      .on("mouseenter", (e, d) => { showTip(e, d); neighbours(d.i); }).on("mousemove", moveTip)
      .on("mouseleave", () => { hideTip(); neighbours(null); })
      .on("click", (e, d) => {
        if (e.shiftKey) { setBan([...S.ban, d.i], [...S.banLabel, nice(d.id)], true); return; }
        S.target = d.i; renderWhy(); drawChain();
      });
    svg.append("g").attr("class", "holes");
    svg.append("g").attr("class", "marks");
    svg.append("g").attr("class", "nb");
    svg.append("g").attr("class", "chain");
    svg.append("g").attr("class", "hl");
    placeCells(false);
  }

  function placeCells(animate) {
    const wrap = document.getElementById("atlaswrap");
    const W = wrap.clientWidth - 6, H = wrap.clientHeight - 6;
    const ev = S.preview ? S.preview.ev : S.ev;
    const L = S.mode === "spread" ? layoutSpread(W, H, ev) : layoutStep(W, H);
    cellPos = L.pos; CS = L.cs; atlasExtra = L;
    const svg = d3.select("#atlas").attr("width", W).attr("height", L.h + 4);
    svg.select("g.labels").selectAll("text").data(L.labels).join("text").attr("x", d => d.x).attr("y", d => d.y)
      .style("font-size", d => d.sz || (d.b ? "11.5px" : "10px")).style("font-weight", d => d.b ? 700 : (d.w || 400))
      .attr("fill", d => d.fill || (d.b ? "#1d232b" : "#8b939d")).text(d => d.t);
    const fr = svg.select("g.frontier"); fr.selectAll("*").remove();
    if (L.extra) {
      fr.append("line").attr("x1", L.extra.x).attr("x2", L.extra.x).attr("y1", 32).attr("y2", L.extra.h)
        .attr("stroke", "#6a3d9a").attr("stroke-width", 1.5).attr("stroke-dasharray", "4 3");
      fr.append("text").attr("x", L.extra.x + 4).attr("y", L.extra.h - 4).attr("fill", "#6a3d9a").style("font-size", "11px").style("font-weight", 700)
        .text(`No lost items beyond ${L.extra.d} dependency step${L.extra.d > 1 ? "s" : ""}`);
    }
    let changed = false;
    svg.select("g.cells").selectAll("rect").each(function (d) {
      const p = cellPos[d.i], cx = +this.getAttribute("x"), cy = +this.getAttribute("y");
      if (p && (Math.abs(p.x - cx) > 0.5 || Math.abs(p.y - cy) > 0.5 || this.getAttribute("display") === "none")) changed = true;
    });
    const cells = svg.select("g.cells").selectAll("rect").interrupt("pos")
      .attr("display", d => cellPos[d.i] ? null : "none")
      .attr("width", CS - 1).attr("height", CS - 1).attr("rx", Math.min(2, CS / 6));
    (animate && changed ? cells.filter(d => cellPos[d.i]).transition("pos").duration(animate === "fast" ? 220 : 480).ease(d3.easeCubicInOut) : cells.filter(d => cellPos[d.i]))
      .attr("x", d => cellPos[d.i].x).attr("y", d => cellPos[d.i].y);
    d3.select("#p2sub").text(MODES.find(m => m.id === S.mode).sub + (S.mode === "spread" && L.hidden ? ` ${fmt(L.hidden)} unrelated items hidden.` : ""));
    return changed;
  }

  function colorAtlas(animate, relayout) {
    const ev = S.preview ? S.preview.ev : S.ev;
    const svg = d3.select("#atlas");
    const moving = relayout || S.mode === "spread";
    const speed = animate || relayout ? true : "fast";
    const changed = moving ? placeCells(speed) : false;
    const lag = changed ? (speed === true ? 480 : 220) : 0;
    const fillOf = d => S.mode === "damage" ? (d.s[0] + d.s[1] ? dmg(d.s[0] + d.s[1]) : "#f1f0ec") : COLOR[ev.status[d.i]];
    const isLost = d => ev.status[d.i] === "lost_direct" || ev.status[d.i] === "lost_cascade";
    const cells = svg.select("g.cells").selectAll("rect").interrupt("fill")
      .classed("dim", d => S.focus && S.mode !== "damage" && ev.status[d.i] !== S.focus);
    if (animate && S.mode !== "damage") {
      // staggered transition: losses appear in cascade order (distance from the ban), so the propagation is visible
      cells.filter(d => !isLost(d)).attr("fill", fillOf);
      cells.filter(isLost).attr("fill", COLOR.shielded).transition("fill").delay(d => 150 + Math.min(ev.depth[d.i], 8) * 170).duration(220).attr("fill", fillOf);
    } else cells.attr("fill", fillOf);
    const overlays = () => {
      const ins = Math.max(1.6, Math.round(CS * 0.28));
      const saved = S.mode !== "damage" ? d3.range(N).filter(i => HOLLOW.has(ev.status[i]) && cellPos[i]) : [];
      svg.select("g.holes").selectAll("rect").data(saved).join("rect")
        .attr("x", i => cellPos[i].x + ins).attr("y", i => cellPos[i].y + ins)
        .attr("width", Math.max(1, CS - 1 - 2 * ins)).attr("height", Math.max(1, CS - 1 - 2 * ins))
        .attr("fill", "#fff").attr("pointer-events", "none")
        .classed("dim", i => S.focus && ev.status[i] !== S.focus);
      svg.select("g.marks").selectAll("path").data([...ev.ban].filter(i => cellPos[i])).join("path")
        .attr("d", i => { const p = cellPos[i], a = 2, b = CS - 3; return `M${p.x + a},${p.y + a}L${p.x + b},${p.y + b}M${p.x + b},${p.y + a}L${p.x + a},${p.y + b}`; })
        .attr("stroke", S.mode === "damage" ? "#111" : "#fff").attr("stroke-width", 1.5).attr("pointer-events", "none");
      drawChain();
    };
    svg.selectAll("g.holes, g.marks, g.chain").style("opacity", lag ? 0 : 1);
    clearTimeout(colorAtlas.t);
    if (lag) colorAtlas.t = setTimeout(() => { overlays(); svg.selectAll("g.holes, g.marks, g.chain").style("opacity", 1); }, lag);
    else overlays();
    renderLegend();
  }

  // dynamic layer: hovering a square shows its one-hop neighbourhood (ingredients ← · → items it is used in)
  function neighbours(x) {
    const g = d3.select("#atlas g.nb");
    g.selectAll("*").remove();
    const cells = d3.select("#atlas g.cells").selectAll("rect");
    if (x == null) { cells.classed("fade", false); d3.select("#atlas g.holes").classed("fade", false); return; }
    const ins = [...up[x]].filter(i => cellPos[i]), outs = [...down[x]].filter(i => cellPos[i]);
    const keep = new Set([x, ...ins, ...outs]);
    cells.classed("fade", d => !keep.has(d.i));
    const c = i => [cellPos[i].x + CS / 2 - 0.5, cellPos[i].y + CS / 2 - 0.5];
    const p0 = c(x);
    const lines = [...ins.map(i => ({ i, k: "in" })), ...outs.map(i => ({ i, k: "out" }))].slice(0, 400);
    g.selectAll("line").data(lines).join("line").attr("x1", p0[0]).attr("y1", p0[1])
      .attr("x2", d => c(d.i)[0]).attr("y2", d => c(d.i)[1])
      .attr("stroke", d => d.k === "in" ? "#8b939d" : "#2f3842").attr("stroke-width", 1).attr("stroke-opacity", 0.55)
      .attr("pointer-events", "none");
    g.append("rect").attr("x", cellPos[x].x - 2.5).attr("y", cellPos[x].y - 2.5).attr("width", CS + 4).attr("height", CS + 4)
      .attr("fill", "none").attr("stroke", "#111").attr("stroke-width", 2).attr("rx", 3).attr("pointer-events", "none");
  }

  function drawChain() {
    const g = d3.select("#atlas g.chain");
    g.selectAll("*").remove();
    if (S.target == null || S.preview || !cellPos[S.target]) return;
    const p = cellPos[S.target], cs = CS;
    g.append("rect").attr("x", p.x - 2.5).attr("y", p.y - 2.5).attr("width", cs + 4).attr("height", cs + 4)
      .attr("fill", "none").attr("stroke", "#6a3d9a").attr("stroke-width", 2.5).attr("rx", 3).attr("pointer-events", "none");
    const ex = explain(S.target, S.ev);
    if (ex.chain.length > 1 && ex.chain.every(i => cellPos[i])) {
      const pts = ex.chain.map(i => [cellPos[i].x + cs / 2, cellPos[i].y + cs / 2]);
      g.append("path").attr("d", d3.line().curve(d3.curveCatmullRom)(pts)).attr("fill", "none")
        .attr("stroke", "#6a3d9a").attr("stroke-width", 2).attr("stroke-dasharray", "5 3").attr("pointer-events", "none");
      g.selectAll("circle").data(pts.slice(0, -1)).join("circle").attr("cx", d => d[0]).attr("cy", d => d[1]).attr("r", 3)
        .attr("fill", "#6a3d9a").attr("pointer-events", "none");
    }
  }

  function highlightCells(list) {
    const g = d3.select("#atlas g.hl");
    g.selectAll("*").remove();
    if (!list || !list.length) return;
    g.selectAll("rect").data(list.filter(i => cellPos[i])).join("rect").attr("x", i => cellPos[i].x - 2).attr("y", i => cellPos[i].y - 2)
      .attr("width", CS + 3).attr("height", CS + 3).attr("fill", "none").attr("stroke", "#111").attr("stroke-width", 1.6)
      .attr("pointer-events", "none");
  }

  function renderLegend() {
    modeBtns.classed("on", d => d.id === S.mode);
    const L = d3.select("#legend");
    L.html("");
    if (S.mode === "damage") {
      L.append("span").attr("class", "ct").html("Colour = items lost if <b>this item alone</b> is banned (darker = worse). Use it to spot critical items, then Shift+click to ban.");
      return;
    }
    const ev = S.preview ? S.preview.ev : S.ev;
    const keys = S.mode === "spread" ? KEYS : [...KEYS, "unlinked"];
    const unl = d3.range(N).filter(i => ev.status[i] === "unlinked").length;
    L.selectAll("span.lg").data(keys).join("span").attr("class", "lg").classed("on", k => S.focus === k)
      .html(k => `<span class="sw" style="${swatch(k)}"></span>${LABEL[k]} <span class="ct">${k === "unlinked" ? unl : ev.counts[k]}</span>`)
      .on("click", (e, k) => { S.focus = S.focus === k ? null : k; colorAtlas(); });
  }

  // tooltip
  const tip = d3.select("#tip");
  function showTip(e, d) {
    const ev = S.preview ? S.preview.ev : S.ev;
    const st = ev.status[d.i];
    tip.style("display", "block").html(
      `<div class="t">${nice(d.id)}</div>` +
      `<div class="s">step ${d.step} · ${d.cat} · ${d.np} recipe${d.np === 1 ? "" : "s"} make it · used by ${d.nc}</div>` +
      `<div>Under current ban: <b style="color:${st === "unlinked" || st === "shielded" ? "#fff" : COLOR[st]}">${LABEL[st]}</b></div>` +
      `<div class="s">If banned alone: ${d.s[0] + d.s[1]} lost of ${d3.sum(d.s)} linked</div>` +
      `<div class="s">Lines: grey ← its ingredients · dark → items it is used in</div>` +
      `<div class="s">Click: inspect in ③ · Shift+click: add to ban</div>`);
    moveTip(e);
  }
  function moveTip(e) { tip.style("left", (e.clientX + 14) + "px").style("top", (e.clientY + 12) + "px"); }
  function hideTip() { tip.style("display", "none"); }

  // ---------------- ③ why ----------------
  function slotName(s) {
    if (s.t) return "#" + s.t;
    if (s.c.length === 1) return nm(s.c[0]);
    const names = s.c.map(c => items[c].id);
    let suf = names[0];
    for (const n of names) while (!n.endsWith(suf)) suf = suf.slice(1);
    const m = suf.match(/_[a-z_]+$/);
    return m ? `any ${nice(m[0].slice(1))} (${s.c.length})` : `${nm(s.c[0])} +${s.c.length - 1}`;
  }
  function verdict(x, ev, ex) {
    const st = ev.status[x];
    const alive = ex.recipes.filter(r => r.alive), dead = ex.recipes.filter(r => !r.alive);
    const banName = S.banLabel.join(" + ");
    switch (st) {
      case "banned": return ["BANNED", `${nm(x)} is part of the ban.`];
      case "lost_direct": return ["LOST", `All ${ex.recipes.length} recipe${ex.recipes.length > 1 ? "s" : ""} for ${nm(x)} are broken, and at least one needs the banned item directly.`];
      case "lost_cascade": return ["LOST BY CASCADE", `${nm(x)} never uses ${banName} itself, but every recipe needs an item that was lost (see the chain).`];
      case "saved_alt": return ["SAVED BY ANOTHER RECIPE", `${dead.length} recipe${dead.length > 1 ? "s" : ""} broke, but “${nice(alive[0].r.id)}” still works.`];
      case "saved_sub": {
        const r = ex.recipes.find(r => r.alive && r.slots.some(s => s.gone.length));
        const s = r.slots.find(s => s.gone.length);
        return ["SAVED BY A SUBSTITUTE", `In “${nice(r.r.id)}”, slot ${slotName(s.slot)} lost ${s.gone.length} of ${s.slot.c.length} accepted items, but ${s.left.length} ${s.left.length === 1 ? "remains" : "remain"}.`];
      }
      case "shielded": return ["UNTOUCHED", items[x].src !== "craftable" ? `${nm(x)} is a raw item; it does not need crafting.` : `${nm(x)} depends on the ban only through items that survived.`];
      default: return ["NOT AFFECTED", `Nothing ${nm(x)} needs depends on ${banName}.`];
    }
  }
  function ichip(sel, i, ev, opts = {}) {
    const st = ev.status[i];
    const dark = ["lost_direct", "banned"].includes(st);
    const hollow = HOLLOW.has(st);
    return sel.append("span").attr("class", "ichip").style("background", hollow ? "#fff" : COLOR[st]).style("color", dark ? "#fff" : "#1d232b")
      .style("box-shadow", hollow ? `inset 0 0 0 2px ${COLOR[st]}` : null)
      .text(opts.text || nm(i)).attr("title", `${nm(i)} — ${LABEL[st]}`)
      .on("click", (e) => {
        if (e.shiftKey) { setBan([...S.ban, i], [...S.banLabel, nice(items[i].id)], true); return; }
        S.target = i; renderWhy(); drawChain();
      })
      .on("mouseenter", () => highlightCells([i])).on("mouseleave", () => highlightCells(null));
  }

  function renderWhy() {
    const x = S.target, ev = S.ev;
    const box = d3.select("#why");
    box.html("");
    if (x == null) return;
    const ex = explain(x, ev);
    const it = items[x];
    const head = box.append("div").attr("class", "tgt");
    head.append("h3").text(nice(it.id));
    head.append("span").attr("class", "m").text(`step ${it.step} · ${it.cat} · ${it.np} recipe${it.np === 1 ? "" : "s"}`);
    const [big, txt] = verdict(x, ev, ex);
    const st = ev.status[x];
    box.append("div").attr("class", "verdict").style("background", st === "unlinked" ? "#5d6672" : st === "shielded" ? "#7d8a7a" : COLOR[st])
      .style("color", st === "saved_sub" || st === "lost_cascade" ? "#1d232b" : "#fff").html(`<span class="big">${big}</span>${txt}`);

    if (ex.chain.length > 1) {
      box.append("div").attr("class", "sect").text("How the ban reaches it");
      const c = box.append("div").attr("class", "chain");
      ex.chain.forEach((i, k) => { if (k) c.append("span").attr("class", "arrow").text("→"); ichip(c, i, ev); });
    }

    if (ex.recipes.length) {
      box.append("div").attr("class", "sect").text("Recipes · a row works only if every slot has an item left (AND); the item survives if any row works (OR)");
      drawMatrix(box, ex, ev);
    } else {
      box.append("p").attr("class", "muted").text("Raw item: no recipe produces it, so it is obtained outside crafting (mining, farming, drops).");
    }
    const cand = box.append("div").attr("id", "cands");
    cand.append("div").attr("class", "muted").text("Hover a slot to list the items it accepts.");

    const act = box.append("div").attr("class", "actions");
    if (!ev.ban.has(x)) act.append("button").text(`What if ${nice(it.id)} is banned too?`).on("click", () => setBan([...S.ban, x], [...S.banLabel, nice(it.id)], true));
    act.append("button").text(`Ban only ${nice(it.id)}`).on("click", () => setBan([x], [nice(it.id)]));

    // where to go next: one example per outcome class of the current ban
    box.append("div").attr("class", "sect").text("Inspect another outcome of this ban");
    const exb = box.append("div").attr("class", "examples");
    KEYS.forEach(k => {
      const c = d3.range(N).filter(i => ev.status[i] === k).sort((a, b) => items[b].nc - items[a].nc).slice(0, 3);
      if (!c.length) return;
      const row = exb.append("div").attr("class", "row");
      row.append("span").attr("class", "k").text(SHORT[k]);
      c.forEach(i => ichip(row, i, ev));
    });
  }

  function drawMatrix(box, ex, ev) {
    const W = box.node().clientWidth - 4;
    const maxS = d3.max(ex.recipes, r => r.slots.length);
    const nameW = 112, statW = 56, rowH = 34;
    const cw = Math.min(150, (W - nameW - statW) / maxS);
    const svg = box.append("svg").attr("id", "matrix").attr("width", W).attr("height", ex.recipes.length * rowH + 4);
    const rows = svg.selectAll("g").data(ex.recipes).join("g").attr("transform", (d, k) => `translate(0,${k * rowH})`);
    rows.append("text").attr("x", 0).attr("y", 14).style("font-size", "11.5px").style("font-weight", 600)
      .text(d => { const t = nice(d.r.id); return t.length > 18 ? t.slice(0, 17) + "…" : t; }).append("title").text(d => d.r.id);
    rows.append("text").attr("x", 0).attr("y", 27).style("font-size", "10px").attr("fill", "#8b939d").text(d => `${TYPE[d.r.type] || d.r.type} · makes ${d.r.n}`);
    const cells = rows.selectAll("g.mc").data(d => d.slots).join("g").attr("class", "mc mcell")
      .attr("transform", (d, k) => `translate(${nameW + k * cw},2)`);
    cells.append("rect").attr("width", cw - 4).attr("height", rowH - 6).attr("rx", 4)
      .attr("fill", d => !d.ok ? "#f6d2d2" : d.gone.length ? "#d6e8f5" : "#eef1ec")
      .attr("stroke", d => !d.ok ? COLOR.lost_direct : d.gone.length ? COLOR.saved_sub : "#cfd6cc").attr("stroke-width", d => d.ok && !d.gone.length ? 1 : 1.6);
    cells.append("text").attr("x", 5).attr("y", 12).style("font-size", "10.5px").style("font-weight", 600)
      .text(d => { const t = slotName(d.slot) + (d.slot.q > 1 ? ` ×${d.slot.q}` : ""); const m = Math.floor((cw - 10) / 5.6); return t.length > m ? t.slice(0, m - 1) + "…" : t; });
    cells.append("text").attr("x", 5).attr("y", 24).style("font-size", "10px")
      .attr("fill", d => !d.ok ? COLOR.lost_direct : d.gone.length ? COLOR.saved_alt : "#5d6672")
      .text(d => !d.ok ? `0 / ${d.slot.c.length} left ✕` : `${d.left.length} / ${d.slot.c.length} left`);
    cells.on("mouseenter", (e, d) => { highlightCells(d.slot.c); listCands(d, ev); }).on("mouseleave", () => highlightCells(null));
    rows.append("text").attr("x", W - 2).attr("y", 18).attr("text-anchor", "end").style("font-size", "11px").style("font-weight", 800)
      .attr("fill", d => d.alive ? COLOR.saved_alt : COLOR.lost_direct).text(d => d.alive ? "WORKS" : "BROKEN");
  }
  function listCands(d, ev) {
    const c = d3.select("#cands");
    c.html("");
    c.append("div").attr("class", "sect").text(`Slot ${slotName(d.slot)} accepts any one of:`);
    const row = c.append("div").attr("class", "cands");
    d.slot.c.slice().sort((a, b) => (ev.gone[a] - ev.gone[b])).forEach(i => ichip(row, i, ev));
  }

  // ---------------- render ----------------
  function renderAll(animate) { renderHeader(); renderRanking(); colorAtlas(animate); renderWhy(); }
  window.addEventListener("resize", () => { layoutAtlas(); colorAtlas(); renderHeader(); renderWhy(); });

  // default: an interesting state from the first second (no empty screen)
  S.ban = DEFAULT.ban; S.banLabel = DEFAULT.label; S.ev = evaluate(S.ban); S.ev.together = togetherInfo(S.ban, S.ev); S.target = DEFAULT.target;
  layoutAtlas();
  renderAll();
  requestAnimationFrame(() => { layoutAtlas(); colorAtlas(true); renderWhy(); });
  window.CC.state = S; window.CC.setBan = setBan; window.CC.renderAll = renderAll; window.CC.scen = scen;
})();
