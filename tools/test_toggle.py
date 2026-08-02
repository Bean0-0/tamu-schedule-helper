"""Exercise the Full-classes pill against the live site.

Reads the pill's state, clicks it, waits for the reload, and confirms the server
side actually changed. Always restores whatever state it started in.

    python -m tools.test_toggle
"""
from __future__ import annotations

from tools.settings import UA, SCRIPT, state_file, open_scheduler
from tools.test_userscript import GM_SHIM, gm_fetch
from tools.test_generator import MENU_SHIM

SELECTED = """async () => {
  const r = await fetch('/api/app-data', {credentials: 'same-origin'});
  const j = await r.json();
  return j.courseStatuses.filter(c => c.selected).map(c => c.id);
}"""


def main() -> None:
    from playwright.sync_api import sync_playwright

    src = SCRIPT.read_text(encoding="utf-8")
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(storage_state=str(state_file()), user_agent=UA)
        ctx.expose_function("__gmFetch", gm_fetch)
        for s in (GM_SHIM, MENU_SHIM, src):
            ctx.add_init_script(s)
        page = ctx.new_page()
        page.on("dialog", lambda d: (print("!! alert:", d.message), d.dismiss()))

        open_scheduler(page)
        page.wait_for_timeout(3000)

        pill = page.locator("#tshtoggle")
        print("pill present:", pill.count() == 1)
        page.wait_for_timeout(2000)
        start_server = page.evaluate(SELECTED)
        print("pill says:", pill.inner_text(), "| server says:", start_server)

        pill.click()
        page.wait_for_timeout(6000)          # PUT + location.reload()
        after = page.evaluate(SELECTED)
        print("after click -> server:", after, "| pill:", page.locator("#tshtoggle").inner_text())
        flipped = after != start_server
        print("FLIPPED:", flipped)

        if flipped:                          # put it back exactly as we found it
            page.locator("#tshtoggle").click()
            page.wait_for_timeout(6000)
            print("restored ->", page.evaluate(SELECTED))
        browser.close()


if __name__ == "__main__":
    main()
