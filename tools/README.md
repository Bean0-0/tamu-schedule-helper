# Test harnesses

Two levels. Use the fast one while iterating, the slow one before releasing.

| | `test_userscript.py` | `test_extension.py` |
|---|---|---|
| runs the script in | page context, GM_* shims | **real Violentmonkey** |
| speed | ~30 s, headless | ~90 s, headed |
| catches | logic, matching, DOM, network | sandbox, `@grant`, `@connect`, install |

The page-context harness cannot see sandbox bugs. v0.11.0 fixed one it was blind
to: with `@grant`, `window` is not the page's window, so hooking `window.fetch`
wrapped a copy the SPA never calls and every badge read "no grades".

## Setup
    pip install -r requirements-dev.txt
    playwright install chromium
    python -m tools.login          # log in by hand once; saves data/storage_state.json

`data/` is gitignored. The session cookie is as sensitive as being logged in --
do not commit or share it.

## Run
    python -m tools.test_userscript            # fast
    python -m tools.test_extension             # real extension
    python -m tools.test_extension options     # a different view
    python -m tools.test_extension --keep      # leave the browser open

Env: `TSH_PAGE` (currentschedule|options), `TSH_TERM`, `TSH_STATE`,
`USERSCRIPT_PATH`.

## Notes on the extension harness
- Chromium runs extensions only in a **headed persistent context**.
- Chromium 138+ gates `chrome.userScripts` behind the per-extension
  **Allow User Scripts** toggle, stored in MAC-signed *Secure Preferences*.
  Hand-writing that pref makes Chromium reject and reset it, so the harness
  clones the signed files (`Local State` + both Preferences) from the real Brave
  profile. Cookies and history are deliberately not copied.
- Chrome downloads `.user.js` rather than navigating, and the confirm page bounces
  without an internal payload, so the script is installed by sending
  Violentmonkey's own `ParseScript` command from its privileged dashboard page.
- Violentmonkey re-registers userScripts asynchronously; the harness waits and
  reloads once, otherwise the first page load runs nothing.
