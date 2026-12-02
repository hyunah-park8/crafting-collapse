// Node check: JS engine must reproduce the Python precomputed summaries exactly.
global.window = {};
const path = require('path'), root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
require(root + '/data/data.js');
require(root + '/js/engine.js');
const { D, KEYS, evaluate, byName } = window.CC;
let bad = 0, t0 = Date.now();
D.items.forEach((it, i) => {
  const ev = evaluate([i]);
  const s = KEYS.map(k => ev.counts[k]);
  if (s.join() !== it.s.join()) { bad++; if (bad < 5) console.log('MISMATCH', it.id, s, it.s); }
});
const ms = (Date.now() - t0) / D.items.length;
D.groups.forEach(g => {
  const ev = evaluate(g.members);
  const s = KEYS.map(k => ev.counts[k]);
  if (s.join() !== g.s.join()) { bad++; console.log('GROUP MISMATCH', g.id, s, g.s); }
});
console.log('items', D.items.length, 'groups', D.groups.length, 'mismatches', bad, 'avg ms/ban', ms.toFixed(2));
const logs = D.groups.find(g => g.id === '#logs');
const ev = evaluate(logs.members);
const ct = byName.get('crafting_table');
console.log('crafting_table under #logs:', ev.status[ct]);
const ex = window.CC.explain(ct, ev);
ex.recipes.forEach(r => console.log(' ', r.r.id, r.alive, r.slots.map(s => (s.slot.t || D.items[s.slot.c[0]].id) + ' ' + s.left.length + '/' + s.slot.c.length)));
const ww = byName.get('white_wool'); const ev2 = evaluate([byName.get('string')]);
const ex2 = window.CC.explain(ww, ev2);
console.log('white_wool under string:', ev2.status[ww], 'chain', ex2.chain.map(c => D.items[c].id).join(' > '));
ex2.recipes.forEach(r => console.log(' ', r.r.id, r.alive, r.slots.map(s => (s.slot.t || D.items[s.slot.c[0]].id) + ' ' + s.left.length + '/' + s.slot.c.length)));
