"""Crafting Collapse - data pipeline.

Input : Minecraft Java Edition 26.4 Snapshot 5 recipe summary (recipe/data.json)
        and item tags (tags.json).
Output: src/data/data.js  (window.CC_DATA = {...}) used by the D3 interface.

Model (same rules as the proposal):
  * a recipe needs ALL of its slots (AND); a slot accepts ANY ONE candidate (OR);
    an item is craftable if ANY of its recipes is (OR).
  * raw items = never produced by a recipe (auto) + items that only appear inside
    cycles / self-duplication (manual, found by an iterative source-SCC rule).
  * craftable set = least fixed point from the raw items.
  * a ban removes the banned items (as raw items, as candidates and as results).
Outcome of every linked item under a ban (linked = downstream in the item graph):
  lost_direct   : no longer craftable, one of its recipes uses a banned item
  lost_cascade  : no longer craftable, only through other lost items
  saved_alt     : a recipe it used broke, but another recipe still works
  saved_sub     : its touched recipe still works because a slot has another candidate
  shielded      : linked, but none of its recipes touches a banned / lost item
"""
import json, sys, collections

RAW = sys.argv[1]   # folder with recipes.json, tags.json, version.json (src/data/raw)
OUT = sys.argv[2]   # output data.js path

recipes_raw = json.load(open(f"{RAW}/recipes.json"))
tags_raw = json.load(open(f"{RAW}/tags.json"))
version = json.load(open(f"{RAW}/version.json"))

def short(x):
    return x.split(":", 1)[1] if ":" in x else x

memo = {}
def expand(tag):
    if tag in memo:
        return memo[tag]
    memo[tag] = set()
    out = set()
    for v in tags_raw.get(tag, {}).get("values", []):
        out |= expand(v[11:]) if v.startswith("#minecraft:") else {v}
    memo[tag] = out
    return out

USE = {"crafting_shaped", "crafting_shapeless", "stonecutting", "smelting", "blasting",
       "smoking", "campfire_cooking", "crafting_transmute", "smithing_transform", "crafting_dye"}

def slot(x):
    """returns (candidates, kind, tagname)"""
    if isinstance(x, str):
        if x.startswith("#"):
            return sorted(expand(x[11:])), "tag", x[11:]
        return [x], "item", None
    if isinstance(x, list):
        c = []
        for y in x:
            c += slot(y)[0]
        return sorted(set(c)), "list", None
    if isinstance(x, dict):
        if "tag" in x:
            return sorted(expand(x["tag"])), "tag", x["tag"]
        if "item" in x:
            return [x["item"]], "item", None
    return [], "item", None

recipes = {}
excluded = collections.Counter()
for rid, v in recipes_raw.items():
    t = v["type"].split(":")[1]
    r = v.get("result")
    if t not in USE or not isinstance(r, dict) or "id" not in r:
        excluded[t if t not in USE else t + " (no result)"] += 1
        continue
    if t == "crafting_shaped":
        pat = "".join(v["pattern"])
        slots = [(slot(x), pat.count(k)) for k, x in v["key"].items()]
    elif t == "crafting_shapeless":
        cnt = collections.Counter(json.dumps(x, sort_keys=True) for x in v["ingredients"])
        slots = [(slot(json.loads(k)), q) for k, q in cnt.items()]
    elif t == "crafting_transmute":
        slots = [(slot(v["input"]), 1), (slot(v["material"]), 1)]
    elif t == "smithing_transform":
        slots = [(slot(v[k]), 1) for k in ("template", "base", "addition")]
    elif t == "crafting_dye":
        slots = [(slot(v["dye"]), 1), (slot(v["target"]), 1)]
    else:
        slots = [(slot(v["ingredient"]), 1)]
    recipes[rid] = dict(type=t, result=r["id"], count=r.get("count", 1),
                        category=v.get("category", "none"), cook=v.get("cookingtime"),
                        slots=[dict(c=s[0][0], kind=s[0][1], tag=s[0][2], q=s[1]) for s in slots])

produced = collections.defaultdict(list)
for rid, r in recipes.items():
    produced[r["result"]].append(rid)
items = set(produced) | {c for r in recipes.values() for s in r["slots"] for c in s["c"]}

# ---------- raw items ----------
def fixpoint(removed, base, pol=None):
    avail = set(base) - set(removed)
    rl = [(r["result"], [s["c"] for s in r["slots"]]) for r in recipes.values()]
    changed = True
    while changed:
        changed = False
        for res, sl in rl:
            if res in avail or res in removed:
                continue
            if all(any(c in avail for c in cs) for cs in sl):
                avail.add(res); changed = True
    return avail

never = {i for i in items if i not in produced}
base = set(never); manual = []
sys.setrecursionlimit(100000)
for _ in range(20):
    U = items - fixpoint(set(), base)
    if not U:
        break
    g = collections.defaultdict(set)
    for r in recipes.values():
        if r["result"] not in U: continue
        for s in r["slots"]:
            for c in s["c"]:
                if c in U and c != r["result"]:
                    g[c].add(r["result"])
    idx, low, st, on, comp = {}, {}, [], set(), {}
    cnt = [0, 0]
    def sc(v):
        idx[v] = low[v] = cnt[0]; cnt[0] += 1; st.append(v); on.add(v)
        for w in g.get(v, ()):
            if w not in idx:
                sc(w); low[v] = min(low[v], low[w])
            elif w in on:
                low[v] = min(low[v], idx[w])
        if low[v] == idx[v]:
            while True:
                w = st.pop(); on.discard(w); comp[w] = cnt[1]
                if w == v: break
            cnt[1] += 1
    for v in sorted(U):
        if v not in idx: sc(v)
    inc = {comp[w] for u, vs in g.items() for w in vs if comp[u] != comp[w]}
    new = sorted(v for v in U if comp[v] not in inc)
    manual += new; base |= set(new)
BASE = base
B0 = fixpoint(set(), BASE)
assert B0 == items, "every item must be craftable from raw"

# ---------- craft step (first_step) ----------
INF = 10**9
step = {i: (0 if i in BASE else INF) for i in items}
changed = True
while changed:
    changed = False
    for r in recipes.values():
        m = max(min(step[c] for c in s["c"]) for s in r["slots"])
        if m < INF and m + 1 < step[r["result"]]:
            step[r["result"]] = m + 1; changed = True

# ---------- primary category for grouping ----------
def rdepth(rid):
    return max(min(step[c] for c in s["c"]) for s in recipes[rid]["slots"]) + 1
cat = {}
for i in items:
    if i in BASE:
        cat[i] = "raw"
    else:
        best = min(produced[i], key=lambda rid: (rdepth(rid), rid))
        c = recipes[best]["category"]
        cat[i] = {"none": "misc", "misc": "misc"}.get(c, c)

# ---------- outcome engine (python reference) ----------
down = collections.defaultdict(set)   # ingredient -> results
for r in recipes.values():
    for s in r["slots"]:
        for c in s["c"]:
            if c != r["result"]:
                down[c].add(r["result"])
def linked_of(ban):
    seen, stack = set(), list(ban)
    while stack:
        u = stack.pop()
        for w in down.get(u, ()):
            if w not in seen and w not in ban:
                seen.add(w); stack.append(w)
    return seen

def outcome(ban):
    ban = set(ban)
    avail = fixpoint(ban, BASE)
    lost = items - avail - ban
    linked = linked_of(ban)
    assert lost <= linked
    gone = ban | lost
    res = {}
    for x in linked:
        rs = produced.get(x, [])
        touched = [rid for rid in rs if any(c in gone for s in recipes[rid]["slots"] for c in s["c"])]
        if x in lost:
            direct = any(c in ban for rid in rs for s in recipes[rid]["slots"] for c in s["c"])
            res[x] = "lost_direct" if direct else "lost_cascade"
        elif x in BASE or not touched:
            res[x] = "shielded"
        else:
            died = [rid for rid in touched if not all(any(c in avail for c in s["c"]) for s in recipes[rid]["slots"])]
            res[x] = "saved_alt" if died else "saved_sub"
    return res

KEYS = ["lost_direct", "lost_cascade", "saved_alt", "saved_sub", "shielded"]
def summary(res):
    c = collections.Counter(res.values())
    return [c.get(k, 0) for k in KEYS]

# ---------- export ----------
order = sorted(items, key=lambda i: (step[i], cat[i], short(i)))
IX = {i: k for k, i in enumerate(order)}
single = {}
for i in order:
    single[i] = outcome({i})
lost_set = {i: {x for x, o in single[i].items() if o.startswith("lost")} for i in order}

groups = []
seen_sets = set()
for tg in sorted({s["tag"] for r in recipes.values() for s in r["slots"] if s["tag"]}, key=lambda t: (len(t), t)):
    mem = sorted(m for m in expand(tg) if m in items)
    if len(mem) < 2 or tuple(mem) in seen_sets:
        continue   # skip singletons and tags with exactly the same members as an earlier tag
    seen_sets.add(tuple(mem))
    res = outcome(set(mem))
    glost = {x for x, o in res.items() if o.startswith("lost")}
    union_single = set().union(*(lost_set[m] for m in mem)) - set(mem)
    groups.append(dict(id="#" + tg, members=[IX[m] for m in mem], s=summary(res),
                       sumSingles=sum(len(lost_set[m]) for m in mem),
                       unionSingles=len(union_single),
                       onlyTogether=len(glost - union_single)))

nCons = collections.Counter(c for r in recipes.values() for c in {c for s in r["slots"] for c in s["c"]})
data = dict(
    version=version["name"],
    keys=KEYS,
    items=[dict(id=short(i), step=step[i], cat=cat[i],
                src="auto" if i in never else ("manual" if i in BASE else "craftable"),
                np=len(produced.get(i, [])), nc=nCons.get(i, 0),
                s=summary(single[i])) for i in order],
    recipes=[dict(id=rid, type=r["type"], out=IX[r["result"]], n=r["count"], cat=r["category"],
                  cook=r["cook"],
                  slots=[dict(c=[IX[c] for c in s["c"]], k=s["kind"], t=s["tag"], q=s["q"]) for s in r["slots"]])
             for rid, r in sorted(recipes.items())],
    groups=groups,
    meta=dict(nRecipeEntries=len(recipes_raw), excluded=dict(excluded),
              nRaw=len(BASE), nAuto=len(never), nManual=len(manual), manual=[short(m) for m in manual]),
)
with open(OUT, "w") as f:
    f.write("window.CC_DATA = ")
    json.dump(data, f, separators=(",", ":"))
    f.write(";\n")

# ---------- report numbers ----------
tot = collections.Counter(r["type"] for r in recipes.values())
print("version", version["name"])
print("recipes", len(recipes), "items", len(items), "raw", len(BASE), "auto", len(never), "manual", len(manual))
print("excluded", dict(excluded), sum(excluded.values()))
print("steps", sorted(collections.Counter(step.values()).items()))
print("cats", collections.Counter(cat.values()).most_common())
print("slots", sum(len(r["slots"]) for r in recipes.values()))
S = {short(i): (sum(single[i] and [1 for _ in single[i]]), summary(single[i])) for i in order}
for name in ["string", "bamboo", "stick", "acacia_log", "oak_planks", "iron_ingot", "white_wool", "redstone"]:
    sm = summary(single["minecraft:" + name]); print(name, "linked", sum(sm), dict(zip(KEYS, sm)))
for gr in groups:
    if gr["id"] in ("#planks", "#logs", "#wool", "#coals", "#stone_crafting_materials"):
        print(gr["id"], "linked", sum(gr["s"]), dict(zip(KEYS, gr["s"])), "sumSingles", gr["sumSingles"], "union", gr["unionSingles"], "onlyTogether", gr["onlyTogether"])
print("size KB", round(len(open(OUT).read()) / 1024))
