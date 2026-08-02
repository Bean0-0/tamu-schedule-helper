"""Save a TAMU session for the harnesses.

Opens a real browser, you log in by hand (Entra + Duo), and the cookies are
written to data/storage_state.json. Nothing is typed for you and no credentials
are stored -- only the resulting session cookies, which are as sensitive as being
logged in. data/ is gitignored.

    python -m tools.login
"""
from __future__ import annotations

from urllib.parse import quote

from playwright.sync_api import sync_playwright

from tools.settings import DATA, SCHEDULER_BASE, TERM, UA


def main() -> None:
    out = DATA / "storage_state.json"
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=False)
        ctx = browser.new_context(user_agent=UA)
        page = ctx.new_page()
        page.goto(f"{SCHEDULER_BASE}/terms/{quote(TERM)}/currentschedule")
        print("Log in in the browser window, wait until the schedule renders,")
        input("then press Enter here to save the session... ")
        ctx.storage_state(path=str(out))
        print(f"saved -> {out}")
        browser.close()


if __name__ == "__main__":
    main()
