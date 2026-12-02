"""Latency benchmark in a real browser (Chromium via Playwright).
apply  : click-to-apply (engine + all three views re-rendered, until the next painted frame)
preview: hover-to-preview (engine + header + atlas), measured from mouseenter to the DOM update, minus the 60 ms debounce
Usage: python3 measure.py <src_dir>
"""
import sys, json, statistics as st
from playwright.sync_api import sync_playwright
src = sys.argv[1]
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={"width": 1440, "height": 900})
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto("file://" + src + "/index.html"); pg.wait_for_timeout(1500)
    apply = pg.evaluate("""async () => {
      const C = window.CC, out = [];
      const sc = C.scen.filter((d, k) => d.group || k % 7 === 0);
      for (const d of sc) {
        const t0 = performance.now();
        C.setBan(d.members, [d.label]);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        out.push(performance.now() - t0);
      }
      return out;
    }""")
    pg.evaluate("document.querySelectorAll('#tabs button')[0].click()")
    prev = []
    rows = pg.locator("#ranking .rrow")
    pg.evaluate("""() => { window.__t = []; const n = document.getElementById('previewnote');
      new MutationObserver(() => { if (n.textContent) window.__t.push(performance.now() - window.__t0); }).observe(n, {childList: true, characterData: true, subtree: true});
      document.getElementById('ranking').addEventListener('mouseover', () => { window.__t0 = performance.now(); }, true); }""")
    for k in range(40):
        pg.mouse.move(5, 5); pg.wait_for_timeout(120)
        rows.nth(k).hover(); pg.wait_for_timeout(250)
    prev = [t - 60 for t in pg.evaluate("window.__t")]
    q = lambda a, f: sorted(a)[int(len(a) * f) - 1]
    print(json.dumps({"apply_n": len(apply), "apply_median_ms": round(st.median(apply), 1), "apply_p95_ms": round(q(apply, .95), 1),
                      "apply_max_ms": round(max(apply), 1), "preview_n": len(prev), "preview_median_ms": round(st.median(prev), 1),
                      "preview_p95_ms": round(q(prev, .95), 1), "errors": errs}))
    b.close()
