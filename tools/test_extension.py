"""End-to-end test inside the REAL Violentmonkey extension.

tools/test_userscript.py runs in page context and therefore cannot see
extension-specific breakage: the @grant sandbox, GM_* permissions, @connect.
This loads the actual Violentmonkey build from the Brave profile, installs the
userscript through Violentmonkey's own install flow, injects the saved TAMU
session cookies, and reports the badges.

Chromium supports extensions only in a headed persistent context.

    python -m tools.test_extension [page] [--keep]
"""
from __future__ import annotations

import functools
import http.server
import json
import os
import pathlib
import shutil
import socketserver
import sys
import tempfile
import threading
from urllib.parse import quote

from playwright.sync_api import sync_playwright

from tools.settings import (SCHEDULER_BASE, TERM, ROOT, DATA, SCRIPT, PAGE,
                            state_file, open_scheduler)

VM_ID = "jinjaccalgkegednnccohejagnlnfdag"
VM_DIR = (pathlib.Path(os.environ["LOCALAPPDATA"])
          / "BraveSoftware/Brave-Browser/User Data/Default/Extensions" / VM_ID)


def newest_violentmonkey() -> pathlib.Path:
    versions = sorted(p for p in VM_DIR.iterdir() if p.is_dir())
    if not versions:
        raise SystemExit(f"Violentmonkey not found under {VM_DIR}")
    return versions[-1]


def serve(directory: pathlib.Path) -> int:
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(directory))
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd.server_address[1]


BRAVE = pathlib.Path(os.environ["LOCALAPPDATA"]) / "BraveSoftware/Brave-Browser/User Data"


def clone_profile(dest: pathlib.Path) -> pathlib.Path:
    """Copy just enough of the real Brave profile to inherit the extension state.

    Chromium 138+ gates chrome.userScripts behind a per-extension
    "Allow User Scripts" toggle stored in Secure Preferences, which is MAC-signed
    against a seed in Local State. Hand-writing the pref makes Chromium reject it
    and reset the toggle, so copy the signed files together instead. Cookies and
    history are deliberately left behind.
    """
    (dest / "Default").mkdir(parents=True, exist_ok=True)
    shutil.copy(BRAVE / "Local State", dest / "Local State")
    for name in ("Preferences", "Secure Preferences"):
        shutil.copy(BRAVE / "Default" / name, dest / "Default" / name)
    for sub in ("Local Extension Settings", "Extension Rules", "Extension Scripts",
                "Extension State", "Sync Extension Settings"):
        src = BRAVE / "Default" / sub / VM_ID
        if src.is_dir():
            shutil.copytree(src, dest / "Default" / sub / VM_ID, dirs_exist_ok=True)
    print(f"cloned profile -> {dest}")
    return dest


def enable_user_scripts(page, ext_id: str) -> bool:
    """Flip chrome://extensions -> Allow User Scripts for the extension.

    Chromium 138+ gates chrome.userScripts behind this per-extension switch, and
    it lives in MAC-signed Secure Preferences, so copying the file from the real
    profile does NOT carry it over -- Chromium rejects the signature and resets it
    to off. Without it Violentmonkey installs scripts and injects nothing, which
    looks exactly like a broken userscript. So drive the actual UI.
    """
    page.goto(f"chrome://extensions/?id={ext_id}", wait_until="domcontentloaded")
    page.wait_for_timeout(2000)
    js = """() => {
      let row = null;
      const walk = (root, depth) => {
        if (!root || depth > 12 || row) return;
        for (const el of root.querySelectorAll('*')) {
          if (el.id === 'allow-user-scripts') { row = el; return; }
          if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
        }
      };
      walk(document, 0);
      if (!row) return {found: false};
      const before = !!row.checked;
      if (!before) {
        const t = row.shadowRoot && row.shadowRoot.querySelector('cr-toggle');
        (t || row).click();
      }
      return {found: true, before, after: !!row.checked};
    }"""
    res = page.evaluate(js)
    page.wait_for_timeout(1500)
    res2 = page.evaluate(js)
    print(f"allow user scripts: {res} -> now {res2.get('after')}")
    return bool(res2.get("after"))


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("-")]
    page_name = args[0] if args else PAGE
    keep = "--keep" in sys.argv

    src = newest_violentmonkey()
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="vm-"))
    ext = tmp / "vm"
    shutil.copytree(src, ext)
    print(f"violentmonkey {src.name} -> {ext}")

    static = tmp / "static"
    static.mkdir()
    shutil.copy(SCRIPT, static / SCRIPT.name)
    port = serve(static)
    script_url = f"http://127.0.0.1:{port}/{SCRIPT.name}"
    print(f"serving {SCRIPT.name} at {script_url}")

    profile = clone_profile(tmp / "profile")

    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            str(profile),
            headless=False,
            args=[f"--disable-extensions-except={ext}", f"--load-extension={ext}", "--no-first-run"],
            viewport={"width": 1500, "height": 1000},
        )
        ctx.add_cookies(json.loads(state_file().read_text()).get("cookies", []))

        # unpacked extensions get a path-derived id, not the Web Store one
        sw = None
        for _ in range(40):
            if ctx.service_workers:
                sw = ctx.service_workers[0]
                break
            ctx.wait_for_event("serviceworker", timeout=1000) if False else None
            import time as _t; _t.sleep(0.25)
        ext_id = sw.url.split("/")[2] if sw else VM_ID
        print("extension id:", ext_id, "(sw:", bool(sw), ")")

        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        if not enable_user_scripts(page, ext_id):
            print("!! could not enable Allow User Scripts; the extension will inject nothing")
        logs: list[str] = []
        page.on("console", lambda m: logs.append(f"{m.type}: {m.text}"))
        page.on("pageerror", lambda e: logs.append(f"PAGEERROR: {e}"))

        # Chrome downloads .user.js instead of navigating, and the confirm page
        # bounces without an internal payload. The dashboard is privileged, so ask
        # the background worker to install directly (same command its UI uses).
        page.goto(f"chrome-extension://{ext_id}/options/index.html", wait_until="domcontentloaded")
        page.wait_for_timeout(2500)
        code = SCRIPT.read_text(encoding="utf-8")
        res = page.evaluate(
            """async ({code, url}) => {
                 try {
                   const r = await chrome.runtime.sendMessage(
                     {cmd: 'ParseScript', data: {code, url, update: true, isNew: false}});
                   return {ok: true, id: r && (r.id || (r.where && r.where.id)),
                           errors: r && r.errors, update: r && r.update};
                 } catch (e) { return {ok: false, err: String(e)}; }
               }""",
            {"code": code, "url": script_url})
        print("install ->", str(res)[:160])
        page.wait_for_timeout(6000)   # VM re-registers userScripts asynchronously
        state = page.evaluate(
            """async () => {
                 const all = await chrome.storage.local.get(null);
                 return Object.entries(all)
                   .filter(([k]) => k.startsWith('scr:'))
                   .map(([k, v]) => ({key: k, enabled: v.config && v.config.enabled,
                                      name: v.meta && v.meta.name,
                                      version: v.meta && v.meta.version,
                                      matches: v.meta && v.meta.match}));
               }""")
        for sc in state:
            print("   stored:", sc)

        url = f"{SCHEDULER_BASE}/terms/{quote(TERM)}/{page_name}"
        open_scheduler(page, page_name)
        page.wait_for_timeout(3000)
        page.reload(wait_until="networkidle", timeout=90000)   # ensure fresh injection
        page.wait_for_timeout(14000)

        probe = page.evaluate(
            """() => {
                 const names = [...document.querySelectorAll('td,span,div,p,li')]
                   .filter(e => !e.children.length && /^[A-Z][A-Za-z'.\- ]+,\s*[A-Z]/.test(e.textContent.trim()))
                   .map(e => e.textContent.trim());
                 return {nameLeaves: names.slice(0, 6), total: names.length,
                         hasInstructorWord: document.body.textContent.includes('Instructor'),
                         bodyLen: document.body.textContent.length};
               }""")
        print("probe:", probe)

        badges = page.evaluate(
            """() => [...document.querySelectorAll('.tsh')].map(b => {
                 const a = b.querySelector('a[href*="anex"]');
                 return {host: (b.parentElement.textContent || '').replace(b.textContent, '').trim().slice(0,30),
                         txt: b.textContent.trim().slice(0,60),
                         anex: a ? a.getAttribute('href') : null};
               })""")
        print(f"\n=== {url}\nbadges: {len(badges)}")
        for b in badges[:15]:
            print(f"  {b['host']:<30} | {b['txt']}")
            print(f"       -> {b['anex']}")
        print(f"\nwith GPA:  {sum('GPA' in b['txt'] for b in badges)}/{len(badges)}")
        print(f"with link: {sum(bool(b['anex'] and 'dept=' in b['anex']) for b in badges)}/{len(badges)}")

        print("\n=== console ===")
        for line in logs:
            print("  " + line[:200])

        shot = DATA / f"ext_{page_name}.png"
        page.screenshot(path=str(shot), full_page=True)
        print(f"\nscreenshot -> {shot}")
        if keep:
            print("\n--keep: press Enter to close")
            input()
        ctx.close()


if __name__ == "__main__":
    main()
