# TAMU Schedule Helper

Injects RateMyProfessors + Anex grade data next to every instructor name in
Schedule Builder.

Works in **Violentmonkey** and Tampermonkey (both implement `GM_xmlhttpRequest`,
`GM_setValue/GM_getValue` and `@connect`).
<img width="1440" height="900" alt="Screenshot 2026-09-30 at 16 23 41" src="https://github.com/user-attachments/assets/530a0072-506e-4198-a1be-1db39f6b603d" />

## Install
0. **Chrome/Brave/Edge 138+ only: turn on "Allow User Scripts".**
   Go to `chrome://extensions/?id=<extension id>` (Violentmonkey is
   `jinjaccalgkegednnccohejagnlnfdag`) and enable **Allow User Scripts**.
   Chromium now gates the `chrome.userScripts` API behind this switch, and
   without it Violentmonkey installs scripts but injects nothing. Chrome warns
   that userscripts are unreviewed code -- that is inherent to any userscript
   manager; only enable it if you accept running scripts you have read.

   This toggle is **per browser and per profile**, and it defaults to OFF. Enabling
   it in Brave does nothing for Chrome, and vice versa. Chromium has also been known
   to reset it across major updates, so recheck it if badges silently disappear.
1. Violentmonkey (or Tampermonkey) extension in your browser.
2. Dashboard -> **+** / "New script" -> paste the file -> save.
3. On first badge render the extension asks to allow `ratemyprofessors.com` and
   `anex.us`. Allow both (Violentmonkey shows this per-domain prompt once).
2. Tampermonkey dashboard -> **+** (new script) -> paste `tamu-schedule-helper.user.js` -> Ctrl+S.
3. Reload https://tamu.collegescheduler.com/ and open a course's sections.

Tampermonkey will prompt to allow cross-origin requests to `ratemyprofessors.com`
and `anex.us` (declared via `@connect`). Allow both, else no data appears.

## Badge legend
`*4.2 (31)` RMP rating + rating count (links to the professor page)
`D3.1`      RMP difficulty
`78%`       would-take-again
`GPA 3.41`  mean GPA across all Anex sections that prof taught for THIS course
`A 45%`     share of A grades
`Q 6%`      Q-drop rate
`GPA 3.12 avg` (blue) course-wide average -- shown when that professor has no
            Anex history for this course, so you still get a baseline
`grades ?`  the Anex request failed (see Troubleshooting)
Green = good, amber = mid, red = poor, grey = no data.

**Both halves are clickable.** The rating badge opens that professor's RMP page.
The grade badges open `anex.us/grades/?dept=STAT&number=211` for the course --
Anex's own script reads `dept`/`number` off the query string and renders the
chart automatically. Hovering shows which Anex professor was matched plus the
sample size (sections + students) behind the numbers. "no grades" is still a
link, so you can check Anex by hand.

## Where badges appear
- **Current Schedule / generated schedules** -- next to the existing `Instructor:` line.
- **Section picker** (`Sections` -> `Enabled`/`Disabled` tab) -- this table has *no*
  instructor column at all, so the script adds the professor name plus badges under
  each CRN, resolved from the API payload.

## How it works
- Hooks `fetch` and `XMLHttpRequest` to read the SPA's own `/api/.../regblocks`
  and `/api/term-data` responses -> exact CRN -> instructor -> subject/number map.
  More robust than scraping the DOM, which React rerenders constantly.
- Falls back to a `"Last, First"` text pattern for views that omit CRNs.
- Results cached in Tampermonkey storage for 7 days (`rmp:*`, `anex:*` keys).

## Matching rules
- RMP: search `First Last` scoped to schoolID `U2Nob29sLTEwMDM=` (TAMU CS, legacy
  1003); keep exact surname, prefer matching first initial, else most-rated. If that
  finds nothing it retries on the surname alone, which is what rescues multi-word
  names like `Lara Ruiz, Jorge Horacio`.
- Anex: prof strings look like `GUHANIYOGI R`. Trailing initial is split off and
  surnames compared **exactly** -- prefix matching would map `Shaw` to
  `SHAWCROSS J`. Same surname with a different initial is only used when
  unambiguous, so `Chakrabortty, Abhishek` never collides with `CHAKRABORTY S`.

## Schedule generator (v0.13.0)

Violentmonkey/Tampermonkey menu -> **Generate schedules (incl. locked/full)**.

Schedule Builder hides sections behind two flags in its `regblocks` payload:

    ["25381"] enabled=1 []                      <- your registered section
    ["25379"] enabled=0 ["Course is locked"]    <- 11 seats open, still hidden

`"The course is full."` and `"Course is locked"` (the latter meaning *you are already
registered in this course, so your section is pinned*) are **registration** limits, not
scheduling ones. The site gives you no way to plan around them, so the generator reads
the same payload and ignores both flags.

The panel builds every conflict-free combination of your cart courses and ranks them by:

1. fewest sections that still need a seat to open
2. fewest days on campus
3. least idle time between classes
4. earliest finish

Each result lists CRNs, seat state, meeting times, the disabled reason (if any), and the
usual RMP/Anex badges. A `watch for seats:` line names exactly the CRNs to monitor.

Filters: only-open, avoid days, earliest start, latest end, and sort by best fit or
highest average GPA. The search is capped at 40 000 complete schedules and yields to the
event loop every 4 000, so the tab stays responsive; narrow the filters for an
exhaustive run.

## Full-classes toggle (v0.14.0)

A **Full classes: ON/OFF** pill sits in the bottom-right corner of every Schedule
Builder page (also on the menu as *Toggle full classes*).

It flips the real server-side **Course Status** setting -- the one normally buried under
*options -> Change Course Status -> radio -> Save*:

| Status | Effect |
|---|---|
| `OpenOnly` | full sections are hidden and disabled everywhere |
| `OpenAndFull` | full sections show up in search, filters, and the site's own generator |

Because it is the genuine setting, the *site's* schedule generator honours it -- not just
this script. Flipping it to `OpenAndFull` clears every `"The course is full."` disable
server-side (verified: 109/109 PHYS 207 blocks went from disabled to enabled).

The page reloads after switching, since the SPA caches the old status in its store.

### How the write works

Writes to `/api/coursestatuses/{id}/selected` need an anti-CSRF header. The `XSRF-TOKEN`
cookie is HttpOnly, so a script cannot read it -- but the page shell renders a hidden
`<input name="__RequestVerificationToken">` holding a usable token:

```js
headers: { 'X-XSRF-TOKEN': document.querySelector('input[name=__RequestVerificationToken]').value,
           'X-Requested-With': 'XMLHttpRequest' }
```

Without it the PUT returns 403; with it, 204.

### What this does NOT unlock

Sections disabled with `"Course is locked"` -- that means you are already registered in
that course, so the site pins your section. That flag is derived server-side from your
enrollment; rewriting the generate request was tested and the server still returned zero
alternative sections. Use the generator panel for those.

## Troubleshooting
**Nothing appears at all** -- "Allow User Scripts" is off (see install step 0).
Symptom: the script is listed and enabled in Violentmonkey, but the page console
never prints `[helper] vX.Y.Z active`. Remember the toggle is per browser: Chrome
and Brave each need it turned on separately.

**Old behaviour persists after updating** -- check for duplicate installs. Installing
the same script from different URLs leaves several copies enabled at once and an
old one can paint its badges first. Violentmonkey dashboard -> delete every copy
but the newest.

**RMP shows but every course says `no grades`** -- fixed in 0.9.0. The Current
Schedule page (`/terms/<term>/currentschedule`) loads a different API envelope than
the options page, so the script never learned the subject/number and therefore never
queried Anex. It now walks any `/api/` JSON for sections instead of hardcoding
`regblocks` + `term-data`, and falls back to reading Subject/Course off the table row.

**Everything says `grades ?`** -- the extension blocked the request to `anex.us`.
Allow it, then run *Clear cached RMP/Anex data* from the extension's menu on the
scheduler page. Failed lookups are cached for only 10 minutes (successes for 7
days) so they cannot get stuck the way they used to.

**A professor shows `GPA x.xx avg` instead of their own numbers** -- they have never
taught that exact course at TAMU, so Anex has nothing for them. Verified: of 43
instructors across the Fall 2026 cart, 35 match exactly; the 8 misses (Cline,
Zhou, Bhadra, Manna, Akinbode, Brown, Seger, Bhadra) genuinely have no record for
those course numbers. Anex only supports dept+number lookups -- there is no
per-professor or department-wide query to fall back on.

## Notes
- "no grades" is normal for professors with no TAMU grade history for that exact
  course (e.g. Chakrabortty has no STAT 211 record).
- RMP's `Basic dGVzdDp0ZXN0` is the anonymous token their own web bundle ships.
- Bump `@version` after edits or Tampermonkey may serve a stale copy.

## Testing
Both harnesses live in `tools/` -- see [tools/README.md](tools/README.md).

    pip install -r requirements-dev.txt
    playwright install chromium
    python -m tools.login              # log in by hand once
    python -m tools.test_userscript    # fast, page context
    python -m tools.test_extension     # real Violentmonkey

The fast one loads this exact file into headless Chromium with
GM_* shims (`GM_xmlhttpRequest` proxied through Python so cross-origin works the way
an extension does), drives the real site, and prints every badge with its links.

Expected output on the Fall 2026 cart: 5 badges on the options page (one per
enrolled section) and ~45 on the ENGR 217 section list -- that course has 88
sections but 42 of them are still "Not Assigned", so 46 have a real professor.

Every chip has a hover tooltip explaining the number, its scale and the sample
size behind it, so a lone `D4.1` or `Q 6%` is not a mystery.

Bugs it has already caught:
- `@run-at document-start` -> `document.head` is null -> `appendChild` crash. CSS is
  now injected from `boot()`.
- `instructor` is an array of objects, not a string.
- The script re-scanning its own injected name span (badge count tripled).
- The `@grant` sandbox: `window` is not the page's window, so hooking
  `window.fetch` wrapped a copy the SPA never calls -- every badge read
  "no grades". Only the real-extension harness could see this.
- Double badges where a view shows BOTH a CRN column and an "Instructor:" line.
  They sit in different `<tr>`s, so the check is document-scoped: if the site
  already renders the name, that cell owns the badge and the CRN skips it.
