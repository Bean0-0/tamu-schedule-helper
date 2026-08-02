"""Drive the in-page schedule generator end to end.

Injects the real userscript with GM_* shims (same trick as test_userscript), then
captures the menu command the script registers, invokes it, clicks Generate, and
reads the rendered schedules back out of the panel.

    python -m tools.test_generator            # default filters
    python -m tools.test_generator --only-open
"""
from __future__ import annotations

import sys

from tools.settings import SCHEDULER_BASE, TERM, UA, DATA, SCRIPT, state_file, open_scheduler
from tools.test_userscript import GM_SHIM, gm_fetch

MENU_SHIM = """
(() => {
  window.__menu = {};
  window.GM_registerMenuCommand = (name, fn) => { window.__menu[name] = fn; };
  window.GM_setClipboard = () => {};
})();
"""


def main() -> None:
    from playwright.sync_api import sync_playwright

    only_open = "--only-open" in sys.argv
    src = SCRIPT.read_text(encoding="utf-8")

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(storage_state=str(state_file()), user_agent=UA)
        ctx.expose_function("__gmFetch", gm_fetch)
        ctx.add_init_script(GM_SHIM)
        ctx.add_init_script(MENU_SHIM)
        ctx.add_init_script(src)
        page = ctx.new_page()

        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}")
                if m.type == "error" else None)

        open_scheduler(page)
        page.wait_for_timeout(2500)

        names = page.evaluate("() => Object.keys(window.__menu || {})")
        print("menu commands:", names)
        hit = [n for n in names if "Generate schedules" in n]
        if not hit:
            print("!! generator menu command never registered")
            browser.close()
            return

        page.evaluate("(n) => window.__menu[n]()", hit[0])
        page.wait_for_timeout(500)
        print("panel present:", page.locator("#tshp").count() == 1)

        if only_open:
            page.locator("#tshp [data-open]").check()
        page.locator("#tshp [data-go]").click()

        # loading regblocks for every cart course, then the search itself
        for _ in range(60):
            page.wait_for_timeout(2000)
            txt = page.locator("#tshp .body").inner_text()
            if ".sch" and page.locator("#tshp .sch").count():
                break
            if "Failed" in txt or "No conflict-free" in txt:
                break
        print("\nstatus line:", page.locator("#tshp .body .msg").first.inner_text()[:160])

        cards = page.locator("#tshp .sch")
        print("schedules rendered:", cards.count())
        for i in range(min(2, cards.count())):
            print("\n--- card", i + 1, "---")
            print(cards.nth(i).inner_text()[:900])

        stats = page.evaluate("""() => ({
            badges: document.querySelectorAll('#tshp .tsh').length,
            watch: document.querySelectorAll('#tshp .watch').length,
            full: document.querySelectorAll('#tshp .full').length,
            why: [...document.querySelectorAll('#tshp .why')].slice(0,4).map(e => e.textContent),
        })""")
        print("\nmetric badges:", stats["badges"], "| watch lines:", stats["watch"],
              "| FULL cells:", stats["full"])
        print("disabled reasons shown:", stats["why"])

        page.screenshot(path=str(DATA / "generator_test.png"), full_page=False)
        print(f"screenshot -> {DATA / 'generator_test.png'}")

        if errors:
            print("\n!! page errors:")
            for e in errors[:8]:
                print("  ", e[:200])
        browser.close()


if __name__ == "__main__":
    main()
