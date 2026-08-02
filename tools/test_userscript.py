"""
Run the real userscript in a real browser against the real site.

Instead of installing Violentmonkey (headed-only + install-dialog automation),
this injects the script at document-start with GM_* shims. GM_xmlhttpRequest is
proxied to Python/httpx, which is exactly what an extension does for us: bypass
the page's CORS policy for anex.us and ratemyprofessors.com.

    python -m tools.test_userscript
"""
from __future__ import annotations

import json
import os
import pathlib
import sys
from urllib.parse import quote

import httpx

from tools.settings import (SCHEDULER_BASE, TERM, UA, DATA, ROOT, SCRIPT, PAGE,
                            state_file, open_scheduler)


GM_SHIM = """
(() => {
  const store = {};
  window.GM_setValue = (k, v) => { store[k] = v; };
  window.GM_getValue = (k, d) => (k in store ? store[k] : d);
  window.GM_xmlhttpRequest = (o) => {
    window.__gmFetch({
      method: o.method || 'GET', url: o.url,
      headers: o.headers || {}, data: o.data || null,
    }).then(r => { window.__gmCalls.push([o.url, r.status]); o.onload && o.onload(r); })
      .catch(e => { window.__gmCalls.push([o.url, 'ERR ' + e]); o.onerror && o.onerror(e); });
  };
  window.__gmCalls = [];
})();
"""


def gm_fetch(opts: dict) -> dict:
    """Server-side HTTP for GM_xmlhttpRequest (no CORS, like an extension)."""
    try:
        with httpx.Client(timeout=25.0, follow_redirects=True) as c:
            r = c.request(
                opts["method"], opts["url"],
                headers={"User-Agent": UA, **(opts.get("headers") or {})},
                content=opts.get("data"),
            )
        return {"status": r.status_code, "responseText": r.text}
    except Exception as e:
        return {"status": 0, "responseText": f"{type(e).__name__}: {e}"}


def main() -> None:
    from playwright.sync_api import sync_playwright

    src = SCRIPT.read_text(encoding="utf-8")

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(storage_state=str(state_file()), user_agent=UA)
        ctx.expose_function("__gmFetch", gm_fetch)
        ctx.add_init_script(GM_SHIM)
        ctx.add_init_script(src)          # @run-at document-start
        page = ctx.new_page()

        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}")
                if m.type == "error" else None)

        open_scheduler(page)
        page.wait_for_timeout(3000)

        print(f"== phase 1: {PAGE} ==")
        report(page)

        # Open a course's section list -> triggers /regblocks -> exercises the CRN map
        btns = page.locator("a,button").filter(has_text="Sections")
        want = sys.argv[1] if len(sys.argv) > 1 else None
        target = btns.filter(has_text=want) if want else btns
        print(f"(sections controls: {btns.count()}, matching {want!r}: {target.count()})")
        if target.count():
            target.first.click()
            page.wait_for_timeout(4000)
            tab = page.get_by_role("tab").filter(has_text="Disabled")
            if tab.count():
                tab.first.click()
                page.wait_for_timeout(12000)
            print("\n== phase 2: after opening a Sections panel ==")
            report(page)

        page.screenshot(path=str(DATA / "userscript_test.png"), full_page=True)
        print(f"\nscreenshot -> {DATA / 'userscript_test.png'}")

        calls = page.evaluate("() => window.__gmCalls || []")
        print(f"\nGM_xmlhttpRequest calls: {len(calls)}")
        for u, s in calls[:12]:
            print(f"  {s}  {u[:80]}")

        if errors:
            print("\n!! page errors:")
            for e in errors[:10]:
                print("  ", e[:200])
        browser.close()


def report(page) -> None:
    data = page.evaluate("""() => {
      const out = [];
      for (const b of document.querySelectorAll('.tsh')) {
        const host = b.closest('.tsh-crn') ? b.closest('.tsh-crn').parentElement : b.parentElement;
        out.push({
          name: (host ? host.childNodes[0].textContent : '').trim(),
          text: b.innerText,
          links: [...b.querySelectorAll('a')].map(a => a.href),
        });
      }
      return out;
    }""")
    print(f"badges: {len(data)}")
    for d in data[:60]:
        flat = " ".join(d["text"].split())
        print(f"  {d['name'][:26]:<26} | {flat}")
        for l in d["links"]:
            print(f"       -> {l}")


if __name__ == "__main__":
    main()
