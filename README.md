# TAMU Schedule Helper

Injects RateMyProfessors + Anex grade data next to every instructor name in
Schedule Builder.

Works in **Violentmonkey** and Tampermonkey (both implement `GM_xmlhttpRequest`,
`GM_setValue/GM_getValue` and `@connect`).

## Install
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

## Notes
- "no grades" is normal for professors with no TAMU grade history for that exact
  course (e.g. Chakrabortty has no STAT 211 record).
- RMP's `Basic dGVzdDp0ZXN0` is the anonymous token their own web bundle ships.
- Bump `@version` after edits or Tampermonkey may serve a stale copy.

## Testing
The harness lives in the sibling repo `tamu-scheduler` (it reuses that project's
saved SSO session):

    cd ../tamu-scheduler
    python -m tools.test_userscript

It loads this exact file into headless Chromium with
GM_* shims (`GM_xmlhttpRequest` proxied through Python so cross-origin works the way
an extension does), drives the real site, and prints every badge with its links.

Expected output on the Fall 2026 cart: 5 badges on the options page (one per
enrolled section) and ~45 on the ENGR 217 section list -- that course has 88
sections but 42 of them are still "Not Assigned", so 46 have a real professor.

Bugs it has already caught:
- `@run-at document-start` -> `document.head` is null -> `appendChild` crash. CSS is
  now injected from `boot()`.
- `instructor` is an array of objects, not a string.
- The script re-scanning its own injected name span (badge count tripled).
- Double badges where a view shows BOTH a CRN column and an "Instructor:" line.
  They sit in different `<tr>`s, so the check is document-scoped: if the site
  already renders the name, that cell owns the badge and the CRN skips it.
