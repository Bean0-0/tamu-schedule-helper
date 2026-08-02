"""Standalone settings for the test harnesses.

The harnesses need a logged-in TAMU session. They do NOT log in themselves and
never touch credentials: point TSH_STATE at a Playwright storage_state.json, or
drop one at ./data/storage_state.json. See tools/README.md for how to make one.
"""
from __future__ import annotations

import os
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
DATA.mkdir(exist_ok=True)

SCRIPT = pathlib.Path(
    os.environ.get("USERSCRIPT_PATH") or ROOT / "tamu-schedule-helper.user.js"
)

TERM = os.environ.get("TSH_TERM", "Fall 2026 - College Station")
PAGE = os.environ.get("TSH_PAGE", "currentschedule")     # or "options"
SCHEDULER_BASE = "https://tamu.collegescheduler.com"

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
)


def state_file() -> pathlib.Path:
    """Saved SSO cookies. Env var wins, then local data/, then a sibling checkout."""
    candidates = [
        pathlib.Path(os.environ["TSH_STATE"]) if os.environ.get("TSH_STATE") else None,
        DATA / "storage_state.json",
        ROOT.parent / "tamu-scheduler" / "data" / "storage_state.json",
    ]
    for c in candidates:
        if c and c.is_file():
            return c
    raise SystemExit(
        "No storage_state.json found. Set TSH_STATE=/path/to/storage_state.json "
        "or create one with:  python -m tools.login"
    )


def open_scheduler(page, page_name: str | None = None, timeout: int = 90000) -> str:
    """Navigate to a scheduler view, handling the term-selection interstitial.

    With no term chosen for the session the SPA bounces every deep link to
    /entry, which renders a term list and no schedule -- looks exactly like a
    broken userscript. Pick the term, then retry the deep link.
    """
    from urllib.parse import quote

    target = f"{SCHEDULER_BASE}/terms/{quote(TERM)}/{page_name or PAGE}"
    page.goto(target, wait_until="networkidle", timeout=timeout)
    page.wait_for_timeout(2000)

    if "/entry" in page.url or "Select Term" in page.evaluate("document.body.innerText"):
        row = page.get_by_text(TERM, exact=False).first
        if row.count():
            row.click()
            page.wait_for_timeout(1500)
            btn = page.get_by_role("button", name="Save and Continue")
            if not btn.count():
                btn = page.get_by_role("button", name="Select")
            if btn.count():
                btn.first.click()
            page.wait_for_timeout(3000)
        page.goto(target, wait_until="networkidle", timeout=timeout)
        page.wait_for_timeout(2000)
    return page.url
