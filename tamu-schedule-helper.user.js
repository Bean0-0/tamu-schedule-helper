// ==UserScript==
// @name         Aggie Schedule Builder Helper (RMP + Anex grades)
// @namespace    https://github.com/Bean0-0/tamu-schedule-helper
// @version      0.14.0
// @description  RMP + Anex grades in TAMU Schedule Builder, plus a schedule generator that ignores locked/full sections
// @author       Bean0-0
// @match        https://tamu.collegescheduler.com/*
// @connect      ratemyprofessors.com
// @connect      www.ratemyprofessors.com
// @connect      anex.us
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @grant        unsafeWindow
// @downloadURL  https://raw.githubusercontent.com/Bean0-0/tamu-schedule-helper/main/tamu-schedule-helper.user.js
// @updateURL    https://raw.githubusercontent.com/Bean0-0/tamu-schedule-helper/main/tamu-schedule-helper.user.js
// @supportURL   https://github.com/Bean0-0/tamu-schedule-helper/issues
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const SCHOOL_ID = 'U2Nob29sLTEwMDM=';           // Texas A&M College Station (legacy 1003)
  const RMP_AUTH  = 'Basic dGVzdDp0ZXN0';          // public anonymous token RMP ships in its bundle
  const TTL_MS    = 7 * 24 * 3600 * 1000;
  const DEBUG     = false;

  const log = (...a) => DEBUG && console.log('[helper]', ...a);

  // ---------------------------------------------------------------- cache
  const KEYS = 'tsh:keys';
  const cache = {
    get(k) {
      try {
        const v = JSON.parse(GM_getValue(k, 'null'));
        if (v && Date.now() - v.t < (v.ttl || TTL_MS)) return v.d;
      } catch (e) { /* corrupt entry */ }
      return null;
    },
    set(k, d, ttl) {
      GM_setValue(k, JSON.stringify({ t: Date.now(), d, ttl: ttl || TTL_MS }));
      try {
        const keys = JSON.parse(GM_getValue(KEYS, '[]'));
        if (!keys.includes(k)) { keys.push(k); GM_setValue(KEYS, JSON.stringify(keys)); }
      } catch (e) { /* ignore */ }
    },
    clear() {
      try {
        for (const k of JSON.parse(GM_getValue(KEYS, '[]'))) GM_setValue(k, 'null');
        GM_setValue(KEYS, '[]');
      } catch (e) { /* ignore */ }
    },
  };

  const VERSION = '0.14.0';

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Clear cached RMP/Anex data', () => {
      cache.clear();
      location.reload();
    });
    GM_registerMenuCommand('Test Anex + RMP connections', async () => {
      const lines = ['helper v' + VERSION, ''];
      try {
        const a = await gm({
          method: 'POST', url: 'https://anex.us/grades/getData/', timeout: 20000,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          data: 'dept=MMET&number=181',
        });
        let n = -1;
        try { n = (JSON.parse(a.responseText).classes || []).length; } catch (e) {}
        lines.push('Anex : HTTP ' + a.status + ', ' + n + ' records parsed');
        if (n <= 0) lines.push('       body: ' + String(a.responseText).slice(0, 120));
      } catch (e) {
        lines.push('Anex : BLOCKED/FAILED -> ' + e);
        lines.push('       allow anex.us for this script in the extension settings');
      }
      try {
        const r = await gm({
          method: 'POST', url: 'https://www.ratemyprofessors.com/graphql', timeout: 15000,
          headers: { 'Content-Type': 'application/json', 'Authorization': RMP_AUTH },
          data: JSON.stringify({ query: '{__typename}', variables: {} }),
        });
        lines.push('RMP  : HTTP ' + r.status);
      } catch (e) {
        lines.push('RMP  : BLOCKED/FAILED -> ' + e);
      }
      alert(lines.join(String.fromCharCode(10)));
    });
  }

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Copy diagnostics', async () => {
      const L = [];
      L.push('helper v' + VERSION);
      L.push('url: ' + location.pathname);
      L.push('sandbox: unsafeWindow ' +
             (typeof unsafeWindow !== 'undefined' ? 'available' : 'MISSING') +
             ', hooked page fetch: ' + (W !== window));
      L.push('absorbed: ' + sections.size + ' sections, ' + instructorCourse.size + ' instructors');
      L.push('badges on page: ' + document.querySelectorAll('.tsh').length);
      const names = [...instructorCourse.entries()].slice(0, 5)
        .map(([k, v]) => k + ' -> ' + v.subject + ' ' + v.number);
      L.push('sample map: ' + (names.join(' | ') || '(EMPTY - API responses were never seen)'));
      for (const b of [...document.querySelectorAll('.tsh')].slice(0, 6)) {
        const a = b.querySelector('a');
        L.push('  badge: ' + b.textContent.trim().slice(0, 46) +
               '  link=' + (a ? a.getAttribute('href') : 'none'));
      }
      if (!sections.size) {
        const who = [...document.querySelectorAll('td,span,div,p,li')]
          .filter(e => !e.children.length && /^[A-Z][A-Za-z'.\- ]+,\s*[A-Z]/.test(e.textContent.trim()))
          .slice(0, 3);
        for (const e of who) {
          const c = courseFromDom(e);
          L.push('  domFallback: "' + e.textContent.trim().slice(0, 30) + '" -> ' +
                 (c ? c.subject + ' ' + c.number : 'NO COURSE FOUND'));
        }
      }
      const out = L.join(String.fromCharCode(10));
      console.log(out);
      if (typeof GM_setClipboard === 'function') { GM_setClipboard(out); alert('Diagnostics copied to clipboard.' + String.fromCharCode(10) + String.fromCharCode(10) + out); }
      else alert(out);
    });
  }

  console.info('[helper] v' + VERSION + ' active');

  const gm = (opts) => new Promise((res, rej) =>
    GM_xmlhttpRequest({ ...opts, onload: res, onerror: rej, ontimeout: rej }));

  // ---------------------------------------------------------------- names
  // Scheduler: "Chakrabortty, Abhishek"   Anex: "CHAKRABORTTY A"   RMP: {first,last}
  function parseName(s) {
    if (!s) return null;
    s = s.replace(/\s+/g, ' ').trim();
    if (s === 'Not Assigned' || s === 'TBA' || !s) return null;
    let last, first;
    if (s.includes(',')) { [last, first] = s.split(',').map(x => x.trim()); }
    else { const p = s.split(' '); last = p.pop(); first = p.join(' '); }
    return { last, first, initial: (first || ' ')[0].toUpperCase(), raw: s };
  }

  const norm = (s) => (s || '').toUpperCase().replace(/[^A-Z]/g, '');

  // ---------------------------------------------------------------- RMP
  function pick(json, name) {
    const edges = json && json.data && json.data.newSearch
      ? json.data.newSearch.teachers.edges || [] : [];
    const cands = edges.map(e => e.node).filter(n => norm(n.lastName) === norm(name.last));
    // prefer exact first-initial match, else the most-rated same-surname prof
    return cands.find(n => (n.firstName || ' ')[0].toUpperCase() === name.initial)
        || cands.sort((a, b) => b.numRatings - a.numRatings)[0] || null;
  }

  async function rmp(name) {
    const key = `rmp:${norm(name.last)}:${name.initial}`;
    const hit = cache.get(key);
    if (hit !== null) return hit;

    const query = `query Search($text:String!,$schoolID:ID!){newSearch{teachers(query:{text:$text,schoolID:$schoolID}){edges{node{
      legacyId firstName lastName department avgRating avgDifficulty numRatings wouldTakeAgainPercent}}}}}`;

    let out = null;
    try {
      const r = await gm({
        method: 'POST', url: 'https://www.ratemyprofessors.com/graphql', timeout: 15000,
        headers: { 'Content-Type': 'application/json', 'Authorization': RMP_AUTH },
        data: JSON.stringify({ query, variables: { text: `${name.first || ''} ${name.last}`.trim(), schoolID: SCHOOL_ID } }),
      });
      out = pick(JSON.parse(r.responseText), name);
      if (!out) {
        // multi-word surnames ("Lara Ruiz, Jorge") miss on the full string; retry surname only
        const r2 = await gm({
          method: 'POST', url: 'https://www.ratemyprofessors.com/graphql', timeout: 15000,
          headers: { 'Content-Type': 'application/json', 'Authorization': RMP_AUTH },
          data: JSON.stringify({ query, variables: { text: name.last, schoolID: SCHOOL_ID } }),
        });
        out = pick(JSON.parse(r2.responseText), name);
      }
    } catch (e) { log('rmp fail', name.raw, e); }

    cache.set(key, out);
    return out;
  }

  // ---------------------------------------------------------------- Anex
  const FAIL_TTL = 10 * 60 * 1000;   // retry failures in 10 min, not 7 days

  async function anexCourse(dept, number) {
    const key = 'anex:' + dept + ':' + number;
    const hit = cache.get(key);
    if (hit !== null) return hit;

    let byProf = {};
    let course = null;
    let ok = false;
    try {
      const r = await gm({
        method: 'POST', url: 'https://anex.us/grades/getData/', timeout: 20000,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        data: 'dept=' + encodeURIComponent(dept) + '&number=' + encodeURIComponent(number),
      });
      if (r.status !== 200) throw new Error('HTTP ' + r.status);
      const classes = JSON.parse(r.responseText).classes || [];
      for (const c of classes) {
        const k = norm(c.prof).slice(0, 24);
        const b = byProf[k] || (byProf[k] = { prof: c.prof, n: 0, gpaSum: 0, A: 0, Q: 0, tot: 0, recent: 0 });
        const graded = ['A', 'B', 'C', 'D', 'F'].reduce((t, g) => t + (+c[g] || 0), 0);
        b.n++; b.gpaSum += +c.gpa || 0; b.A += +c.A || 0; b.Q += +c.Q || 0;
        b.tot += graded; b.recent = Math.max(b.recent, +c.year || 0);
      }
      for (const b of Object.values(byProf)) {
        b.gpa = b.gpaSum / b.n;
        b.aRate = b.tot ? b.A / b.tot : null;
        b.qRate = (b.tot + b.Q) ? b.Q / (b.tot + b.Q) : null;
      }
      // course-wide fallback for professors with no history in this course
      course = { prof: 'all instructors', n: 0, gpaSum: 0, A: 0, Q: 0, tot: 0, courseOnly: true };
      for (const c of classes) {
        const graded = ['A', 'B', 'C', 'D', 'F'].reduce((t, g) => t + (+c[g] || 0), 0);
        course.n++; course.gpaSum += +c.gpa || 0; course.A += +c.A || 0;
        course.Q += +c.Q || 0; course.tot += graded;
      }
      if (course.n) {
        course.gpa = course.gpaSum / course.n;
        course.aRate = course.tot ? course.A / course.tot : null;
        course.qRate = (course.tot + course.Q) ? course.Q / (course.tot + course.Q) : null;
      } else {
        course = null;
      }
      ok = true;
    } catch (e) {
      console.warn('[helper] anex lookup failed for', dept, number, e);
    }

    // A failed request must NOT be cached for a week as "no data" -- that is how a
    // single blocked @connect prompt turns into permanent "no grades".
    const result = { ok, byProf, course };
    cache.set(key, result, ok ? TTL_MS : FAIL_TTL);
    return result;
  }

  // Anex prof format is "LASTNAME F". Split off the trailing initial and compare
  // last names EXACTLY -- prefix matching wrongly maps "Shaw" -> "SHAWCROSS J".
  function splitAnexProf(raw) {
    const toks = (raw || '').trim().split(/\s+/);
    let initial = '';
    if (toks.length > 1 && toks[toks.length - 1].length <= 2) initial = toks.pop()[0];
    return { last: toks.join(' '), initial: initial.toUpperCase() };
  }

  function anexMatch(byProf, name) {
    const want = norm(name.last);
    let sameLast = [];
    for (const b of Object.values(byProf)) {
      const sp = splitAnexProf(b.prof);
      if (norm(sp.last) !== want) continue;
      if (sp.initial === name.initial) return b;      // exact person
      sameLast.push(b);
    }
    // same surname, different/absent initial: only trust it if unambiguous
    return sameLast.length === 1 ? sameLast[0] : null;
  }

  // ---------------------------------------------------------------- API sniffing
  // CRN -> {subject, number, instructor}. Filled from the SPA's own responses.
  const sections = new Map();
  // instructor display name -> {subject, number}
  const instructorCourse = new Map();

  // instructor is an ARRAY of {id,name,email}: [{"name":"Lara Ruiz, Jorge H"}]
  // It can also arrive as a bare string or a single object, so normalise all three.
  function instructorNames(v) {
    if (!v) return [];
    if (typeof v === 'string') return [v];
    if (Array.isArray(v)) return v.map(x => (typeof x === 'string' ? x : x && x.name)).filter(Boolean);
    if (v.name) return [v.name];
    return [];
  }

  // Any /api/ payload may carry sections: /regblocks, /term-data, /currentschedule,
  // ... all use different envelopes, so walk the JSON instead of hardcoding shapes.
  function absorb(url, text) {
    if (!url.includes('/api/')) return;
    let d; try { d = JSON.parse(text); } catch (e) { return; }
    const m = /subjects\/([A-Z]+)\/courses\/([0-9A-Z]+)/i.exec(url);
    const seen = new Set();
    let found = 0;

    // app-data also ships a LABELS object shaped exactly like a section
    // ({registrationNumber:'CRN #', subject:'Subject', instructor:'Instructor'}),
    // so validate the values, not just the presence of the keys.
    const isCrn  = (v) => /^\d{3,6}$/.test(String(v));
    const isSubj = (v) => /^[A-Z]{2,5}$/.test(String(v || ''));
    const isNum  = (v) => /^\d{3,4}[A-Z]?$/.test(String(v || ''));

    const take = (o) => {
      const subject = o.subject || o.subjectId || (m && m[1]) || '';
      const number  = o.course  || o.courseNumber || (m && m[2]) || '';
      if (!isSubj(subject) || !isNum(number)) return;
      const names = instructorNames(o.instructor || o.instructors)
        .filter(n => /[a-z]/.test(n) && /[ ,]/.test(n));   // real names, not "Instructor"
      sections.set(String(o.registrationNumber), { subject, number, instructors: names });
      for (const n of names) instructorCourse.set(n.trim(), { subject, number });
      found++;
    };

    (function walk(node, depth) {
      if (!node || typeof node !== 'object' || depth > 8 || seen.has(node)) return;
      seen.add(node);
      if (Array.isArray(node)) { for (const x of node) walk(x, depth + 1); return; }
      if (isCrn(node.registrationNumber) && (node.instructor || node.instructors || node.subject)) take(node);
      for (const k in node) {
        const v = node[k];
        if (v && typeof v === 'object') walk(v, depth + 1);
      }
    })(d, 0);

    if (found) log('absorbed', found, 'from', url.split('?')[0],
                   '->', sections.size, 'sections,', instructorCourse.size, 'instructors');
  }

  // With @grant, Violentmonkey/Tampermonkey run this in a sandbox whose `window`
  // is NOT the page's. Hooking window.fetch there wraps a copy the SPA never calls,
  // so nothing is ever absorbed. unsafeWindow is the real page object.
  const W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) || window;

  try {
  const origFetch = W.fetch;
  W.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const url = typeof args[0] === 'string' ? args[0] : args[0].url;
      if (url.includes('/api/')) res.clone().text().then(t => absorb(url, t)).catch(() => {});
    } catch (e) { /* ignore */ }
    return res;
  };

  const origOpen = W.XMLHttpRequest.prototype.open;
  W.XMLHttpRequest.prototype.open = function (m, u, ...rest) {
    this.addEventListener('load', () => { try { absorb(u, this.responseText); } catch (e) {} });
    return origOpen.call(this, m, u, ...rest);
  };
  } catch (e) {
    // In a userscript sandbox `window` is not the page object; patching it can throw
    // outright. Losing the hooks is fine -- pull() below fetches the same data.
    console.warn('[helper] could not hook page network, using direct API calls', e);
  }

  // Do not depend on intercepting the SPA. Ask the same API ourselves: the session
  // cookie rides along, and this works no matter which view the user opened.
  async function pull() {
    const m = /\/terms\/([^/]+)/.exec(location.pathname);
    if (!m) return;
    const term = m[1];
    const urls = [
      '/api/terms/' + term + '/currentschedule',
      '/api/term-data/' + term,
    ];
    for (const u of urls) {
      try {
        const r = await fetch(u, { credentials: 'same-origin', headers: { Referer: location.href } });
        if (r.ok) absorb(u, await r.text());
      } catch (e) { log('pull failed', u, e); }
    }
    log('after pull:', sections.size, 'sections,', instructorCourse.size, 'instructors');
    scan();
  }

  // ---------------------------------------------------------------- UI
  // @run-at document-start means head/documentElement may not exist yet, so this
  // is called from boot(), never at top level.
  function addStyle(css) {
    const host = document.head || document.documentElement;
    if (!host) return;
    const s = document.createElement('style'); s.textContent = css;
    host.appendChild(s);
  }
  const CSS = (
    '.tsh{display:inline-flex;gap:4px;margin-left:6px;vertical-align:middle;' +
    'font:600 11px/1.4 system-ui}' +
    '.tsh b{padding:1px 5px;border-radius:4px;color:#fff;white-space:nowrap}' +
    '.tsh .g{background:#1a7f37}.tsh .y{background:#9a6700}.tsh .r{background:#b42318}' +
    '.tsh .n{background:#57606a}.tsh .c{background:#3b5bdb;opacity:.75}' +
    '.tsh a{text-decoration:none;color:inherit;display:inline-flex;gap:4px}' +
    '.tsh a:hover b{filter:brightness(1.25);outline:1px solid rgba(0,0,0,.35)}' +
    '.tsh-crn{display:block;margin-top:3px}' +
    '.tsh-who{font:600 11px system-ui;color:#333;margin-right:2px}'
  );

  const grade = (v, good, bad) => v == null ? 'n' : (v >= good ? 'g' : v >= bad ? 'y' : 'r');
  const f1 = (v) => (typeof v === 'number' ? v.toFixed(1) : '?');

  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;')
                             .replace(/</g, '&lt;').replace(/>/g, '&gt;');

  function badge(r, a, dept, num) {
    const el = document.createElement('span');
    el.className = 'tsh';
    const parts = [];
    // every chip explains itself on hover: what the number is, its scale, and the
    // sample size behind it, so a lone "D4.1" is not a mystery
    const chip = (cls, text, tip) =>
      '<b class="' + cls + '" title="' + esc(tip) + '">' + text + '</b>';

    if (r) {
      const link = 'https://www.ratemyprofessors.com/professor/' + r.legacyId;
      const who = r.matchedName || r.firstName + ' ' + r.lastName;
      const dept0 = r.department ? ', ' + r.department : '';
      parts.push('<a href="' + link + '" target="_blank" rel="noreferrer">' +
        chip(grade(r.avgRating, 4, 3), '*' + f1(r.avgRating) + ' (' + r.numRatings + ')',
             'RateMyProfessors overall quality ' + f1(r.avgRating) + '/5 from ' +
             r.numRatings + ' rating' + (r.numRatings === 1 ? '' : 's') +
             ' -- ' + who + dept0 + '. Click to open the profile.' +
             (r.numRatings < 5 ? ' Small sample, treat with caution.' : '')) + '</a>');
      parts.push(chip(grade(5 - r.avgDifficulty, 2.5, 1.5), 'D' + f1(r.avgDifficulty),
        'Difficulty ' + f1(r.avgDifficulty) + '/5 as rated by students (higher = harder). ' +
        'Green is easy, red is hard -- the scale is inverted versus quality.'));
      if (r.wouldTakeAgainPercent > 0) {
        parts.push(chip(grade(r.wouldTakeAgainPercent, 70, 50),
          Math.round(r.wouldTakeAgainPercent) + '%',
          Math.round(r.wouldTakeAgainPercent) + '% of raters said they would take ' +
          'this professor again. Green >=70%, red <50%.'));
      }
    } else {
      parts.push(chip('n', 'no RMP',
        'No RateMyProfessors match for this name at Texas A&M College Station. ' +
        'Usually a new instructor, or the name is spelled differently there.'));
    }
    // Anex reads dept/number straight off the query string, so deep-link the course.
    const anexUrl = dept && num
      ? 'https://anex.us/grades/?dept=' + encodeURIComponent(dept) + '&number=' + encodeURIComponent(num)
      : 'https://anex.us/grades/';
    const anexLink = (inner, title) =>
      '<a href="' + anexUrl + '" target="_blank" rel="noreferrer" title="' + esc(title) + '">' + inner + '</a>';

    if (a && !a.failed) {
      const who = a.courseOnly
        ? 'course average across all instructors (this professor has no Anex history here)'
        : a.prof;
      const tip = 'Anex grade distributions for ' + (dept || '') + ' ' + (num || '') +
                  ' -- ' + who + ', ' + a.n + ' sections, ' + a.tot + ' students';
      const cls = a.courseOnly ? 'c' : grade(a.gpa, 3.3, 2.9);
      const src = a.courseOnly
        ? 'all instructors of ' + (dept || '') + ' ' + (num || '')
        : a.prof;
      const size = a.n + ' section' + (a.n === 1 ? '' : 's') + ', ' + a.tot + ' students';
      let g = chip(cls, 'GPA ' + a.gpa.toFixed(2) + (a.courseOnly ? ' avg' : ''),
        'Mean GPA ' + a.gpa.toFixed(2) + ' across ' + size + ' taught by ' + src +
        '. Green >=3.30, red <2.90.' +
        (a.courseOnly ? ' This professor has no Anex history for this course, so the ' +
                        'course-wide average is shown instead.' : ''));
      if (a.aRate != null) {
        g += chip(a.courseOnly ? 'c' : 'n', 'A ' + Math.round(a.aRate * 100) + '%',
          Math.round(a.aRate * 100) + '% of letter grades were A (' + size + ', ' + src + ').');
      }
      if (a.qRate) {
        g += chip(a.courseOnly ? 'c' : grade(0.1 - a.qRate, 0.05, 0),
          'Q ' + Math.round(a.qRate * 100) + '%',
          Math.round(a.qRate * 100) + '% of students Q-dropped (' + size + ', ' + src +
          '). A high Q rate means many people bailed. Green <5%, red >10%.');
      }
      parts.push(anexLink(g, tip));
    } else if (a && a.failed) {
      parts.push(anexLink('<b class="n">grades ?</b>',
        'Anex request failed -- check the extension allows anex.us, then use the ' +
        'Tampermonkey/Violentmonkey menu -> Clear cached RMP/Anex data'));
    } else {
      parts.push(anexLink('<b class="n">no grades</b>',
        'No Anex history for this professor in this exact course'));
    }
    el.innerHTML = parts.join('');
    return el;
  }

  // null = never looked up, {failed:true} = request died, {} = looked up, prof absent
  function anexResult(anex, name) {
    if (!anex) return null;
    if (!anex.ok) return { failed: true };
    // no history for this professor -> fall back to the course-wide average so the
    // badge still says something useful and still deep-links to the course
    return anexMatch(anex.byProf, name) || anex.course || null;
  }

  async function decorate(node, rawName, dept, num) {
    const name = parseName(rawName);
    if (!name) return;
    node.dataset.tsh = '1';
    const [r, anex] = await Promise.all([
      rmp(name),
      dept ? anexCourse(dept, num) : Promise.resolve(null),
    ]);
    node.appendChild(badge(r, anexResult(anex, name), dept, num));
  }

  // Instructor cells: CRN-anchored first (precise), then "Last, First" pattern.
  const NAME_RE = /^[A-Z][A-Za-z'.\- ]+,\s*[A-Z][A-Za-z'.\- ]*$/;
  const LEAVES = 'td,span,div,p,li,strong,em';

  const CRN_RE = /^\d{4,6}$/;

  // The section-picker table has no Instructor column at all, so add one:
  // its CRN cells let us look the professor up from the API payload we cached.
  async function decorateCrn(el, info) {
    el.dataset.tsh = '1';
    const name = parseName(info.instructors[0]);
    if (!name) return;
    const [r, anex] = await Promise.all([
      rmp(name),
      info.subject && info.number ? anexCourse(info.subject, info.number) : Promise.resolve(null),
    ]);
    const wrap = document.createElement('span');
    wrap.className = 'tsh-crn';
    const who = document.createElement('span');
    who.className = 'tsh-who';
    who.textContent = info.instructors.join('; ');
    wrap.appendChild(who);
    wrap.appendChild(badge(r, anexResult(anex, name), info.subject, info.number));
    el.appendChild(wrap);
  }

  // Instructor names currently rendered by the SITE (ignoring anything we injected).
  function visibleInstructorNames() {
    const set = new Set();
    for (const el of document.querySelectorAll(LEAVES)) {
      if (el.children.length) continue;
      if (el.closest('.tsh-crn') || el.closest('.tsh')) continue;
      const t = el.textContent.trim();
      if (t.length > 3 && t.length < 48 && instructorCourse.has(t)) set.add(t);
    }
    return set;
  }

  function scan() {
    const onScreen = visibleInstructorNames();
    for (const el of document.querySelectorAll(LEAVES)) {
      if (el.children.length || el.dataset.tsh) continue;
      if (el.closest('.tsh-crn') || el.closest('.tsh')) continue;  // our own output
      const t = el.textContent.trim();

      if (CRN_RE.test(t)) {                          // section table: CRN -> instructor
        const info = sections.get(t);
        if (!info || !info.instructors || !info.instructors.length) continue;
        // the CRN also appears in a hidden a11y label, so dedupe per row
        const row = el.closest('tr') || el.parentElement;
        // Current Schedule prints "Instructor: Name" in a SEPARATE details row, so a
        // row-scoped check misses it. If the name is on screen anywhere, that cell
        // owns the badge and the CRN skips it -- otherwise the row gets two.
        if (info.instructors.some(n => n && onScreen.has(n.trim()))) {
          el.dataset.tsh = '1';
          continue;
        }
        if (row && row.dataset.tshCrn === t) { el.dataset.tsh = '1'; continue; }
        if (row) row.dataset.tshCrn = t;
        decorateCrn(el, info);
        continue;
      }
      if (t.length < 4 || t.length > 48) continue;

      const hit = instructorCourse.get(t);           // exact instructor name from API
      if (hit) { decorate(el, t, hit.subject, hit.number); continue; }
      if (!NAME_RE.test(t)) continue;                // else must look like "Last, First"

      const box = el.closest('table,section,article,form,div');
      const ctx = /([A-Z]{2,4})\s*[- ]?\s*(\d{3}[A-Z]?)/.exec(box ? box.textContent : '');
      decorate(el, t, ctx && ctx[1], ctx && ctx[2]);
    }
  }

  const COURSE_RE = /([A-Z]{2,4})\s*[- ]?\s*(\d{3}[A-Z]?)/;

  // "Instructor: X" usually sits in a details row BELOW the row holding the CRN and
  // the Subject/Course cells, so walk this row then its previous siblings.
  function courseFromDom(el) {
    const row = el.closest('tr');
    const scan = (n) => {
      if (!n) return null;
      if (n.dataset && n.dataset.tshCrn) {
        const info = sections.get(n.dataset.tshCrn);
        if (info && info.subject && info.number) return info;
      }
      const mm = COURSE_RE.exec(n.textContent || '');
      return mm ? { subject: mm[1], number: mm[2] } : null;
    };
    let hit = scan(row);
    let prev = row && row.previousElementSibling;
    for (let i = 0; !hit && prev && i < 4; i++, prev = prev.previousElementSibling) hit = scan(prev);
    if (hit) return hit;
    // climb outward; the instructor line often sits in a tiny wrapper that holds no
    // course text at all, so one closest() call is not enough
    let box = el.parentElement;
    for (let i = 0; box && i < 10; i++, box = box.parentElement) {
      const mm = COURSE_RE.exec(box.textContent || '');
      if (mm) return { subject: mm[1], number: mm[2] };
    }
    return null;
  }

  // ---------------------------------------------------------------- generator
  // Schedule Builder refuses to plan with sections it marks disabled:
  // "The course is full." and "Course is locked" (= you are already registered in
  // that course, so it pins your section). Neither is a *scheduling* constraint --
  // they only block registering right now. We read the same regblocks payload and
  // ignore both flags, so you can see what you would switch into if a seat opened.
  const gen = { blocks: null, running: false };

  const DAYSET = 'MTWRF';

  // the feed writes Thursday as "Th" (and Sunday as "Su"); collapse to one letter
  const expandDays = (d) => new Set(
    [...String(d || '').replace(/Th/g, 'R').replace(/Su/g, 'U')].filter(c => DAYSET.includes(c)));

  const hhmm = (t) => String(t).padStart(4, '0').replace(/(\d\d)(\d\d)/, '$1:$2');

  function meetingsClash(a, b) {
    const da = expandDays(a.days), db = expandDays(b.days);
    let shared = false;
    for (const d of da) if (db.has(d)) { shared = true; break; }
    if (!shared) return false;
    return a.startTime < b.endTime && b.startTime < a.endTime;
  }

  const blockClash = (x, y) => x.meetings.some(a => y.meetings.some(b => meetingsClash(a, b)));

  // openSeats === 0 means full. -1/null means the feed does not track seats for that
  // section -- unknown, NOT empty, so it must not count as "needs a seat".
  const needsSeat = (b) => b.openSeats === 0;
  const seatText = (b) => (b.openSeats == null || b.openSeats < 0)
    ? 'n/a' : (b.openSeats === 0 ? 'FULL' : b.openSeats + ' open');

  const blockDays = (b) => {
    const s = new Set();
    for (const m of b.meetings) for (const d of expandDays(m.days)) s.add(d);
    return s;
  };

  const lastEnd = (b) => b.meetings.reduce((t, m) => Math.max(t, m.endTime), 0);

  async function apiJSON(url) {
    const r = await fetch(url, { credentials: 'same-origin', headers: { Referer: location.href } });
    if (!r.ok) throw new Error(url + ' -> HTTP ' + r.status);
    const t = await r.text();
    if (!/^\s*[[{]/.test(t)) throw new Error('unknown route (got the SPA shell): ' + url);
    return JSON.parse(t);
  }

  function termFromPath() {
    const m = /\/terms\/([^/]+)/.exec(location.pathname);
    return m ? m[1] : null;
  }

  // Cart + registered courses live in term-data; that is the set you plan around.
  async function cartCourses(term) {
    const d = await apiJSON('/api/term-data/' + term);
    const out = new Map();
    const add = (o) => {
      if (!o) return;
      const subject = o.subjectId || o.subject || o.subjectShort;
      const number = o.number || o.course || o.courseNumber;
      if (subject && number) out.set(subject + ' ' + number, { subject, number });
    };
    for (const key of ['courses', 'currentSections', 'cartSections']) {
      if (Array.isArray(d[key])) d[key].forEach(add);
    }
    return [...out.values()];
  }

  async function loadBlocks(onProgress) {
    const term = termFromPath();
    if (!term) throw new Error('open a term first -- this URL has no /terms/<term>/');
    const courses = await cartCourses(term);
    if (!courses.length) throw new Error('no courses in your cart for this term');

    const byCourse = new Map();
    for (let i = 0; i < courses.length; i++) {
      const c = courses[i];
      onProgress('loading ' + c.subject + ' ' + c.number + '  (' + (i + 1) + '/' + courses.length + ')');
      const url = '/api/terms/' + term + '/subjects/' + encodeURIComponent(c.subject) +
                  '/courses/' + encodeURIComponent(c.number) + '/regblocks';
      let d;
      try { d = await apiJSON(url); } catch (e) { log('regblocks failed', c, e); continue; }

      const secById = new Map();
      for (const s of d.sections || []) secById.set(String(s.id || s.registrationNumber), s);
      try { absorb(url, JSON.stringify(d)); } catch (e) { /* badge cache is a bonus */ }

      const list = [];
      for (const rb of d.registrationBlocks || []) {
        const secs = (rb.sectionIds || []).map(id => secById.get(String(id))).filter(Boolean);
        if (!secs.length) continue;
        const meetings = [];
        for (const s of secs) for (const m of s.meetings || []) {
          if (m.startTime || m.endTime) {
            meetings.push({ days: m.days, startTime: m.startTime, endTime: m.endTime, location: m.location });
          }
        }
        const seats = secs.map(s => s.openSeats).filter(v => typeof v === 'number');
        list.push({
          course: c.subject + ' ' + c.number,
          subject: c.subject,
          number: c.number,
          crns: secs.map(s => String(s.registrationNumber || s.id)),
          label: secs.map(s => s.sectionNumber).join('/'),
          instructors: instructorNames(secs[0].instructor || secs[0].instructors),
          openSeats: seats.length ? Math.min(...seats) : null,
          reason: (rb.disabledReasons || []).join('; '),
          meetings,
        });
      }
      if (list.length) byCourse.set(c.subject + ' ' + c.number, list);
    }
    gen.blocks = byCourse;
    return byCourse;
  }

  // lower is better: seats you must wait for, then sprawl, then dead time
  function scoreCombo(combo) {
    let need = 0;
    const days = new Set();
    for (const b of combo) {
      if (needsSeat(b)) need++;
      for (const d of blockDays(b)) days.add(d);
    }
    let idle = 0, latest = 0;
    for (const d of days) {
      const spans = [];
      for (const b of combo) for (const m of b.meetings) {
        if (expandDays(m.days).has(d)) spans.push([m.startTime, m.endTime]);
      }
      spans.sort((x, y) => x[0] - y[0]);
      for (let i = 1; i < spans.length; i++) idle += Math.max(0, spans[i][0] - spans[i - 1][1]);
    }
    for (const b of combo) latest = Math.max(latest, lastEnd(b));
    return [need, days.size, idle, latest];
  }

  const cmpScore = (a, b) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
  };

  function passesFilters(b, f) {
    if (f.onlyOpen && needsSeat(b)) return false;
    if (f.noDays) {
      const bad = new Set([...f.noDays.toUpperCase()]);
      for (const d of blockDays(b)) if (bad.has(d)) return false;
    }
    for (const m of b.meetings) {
      if (f.after && m.startTime < f.after) return false;
      if (f.before && m.endTime > f.before) return false;
    }
    return true;
  }

  // Backtracking, best-first: candidates are visited seats-first / compact-first so
  // the slice we explore stays useful even when the cap cuts the search short.
  // Yields to the event loop periodically so the SPA tab never freezes.
  async function generate(byCourse, filters, onProgress) {
    const courses = [];
    for (const [name, list] of byCourse) {
      const kept = list.filter(b => passesFilters(b, filters));
      if (!kept.length) throw new Error(name + ': no section survives your filters');
      kept.sort((x, y) => (needsSeat(x) - needsSeat(y)) ||
                          (blockDays(x).size - blockDays(y).size) ||
                          (lastEnd(x) - lastEnd(y)));
      courses.push({ name, list: kept });
    }
    courses.sort((a, b) => a.list.length - b.list.length);

    const KEEP = 40, LIMIT = filters.limit || 40000;
    let complete = 0, capped = false;
    const best = [];   // stays tiny, so a sorted splice beats maintaining a heap

    const consider = (combo) => {
      const s = scoreCombo(combo);
      if (best.length === KEEP && cmpScore(s, best[best.length - 1].score) >= 0) return;
      let i = best.findIndex(e => cmpScore(s, e.score) < 0);
      if (i < 0) i = best.length;
      best.splice(i, 0, { score: s, combo: combo.slice() });
      if (best.length > KEEP) best.pop();
    };

    async function walk(i, chosen) {
      if (complete >= LIMIT) { capped = true; return; }
      if (i === courses.length) {
        complete++;
        consider(chosen);
        if (complete % 4000 === 0) {
          onProgress(complete.toLocaleString() + ' schedules checked');
          await new Promise(r => setTimeout(r, 0));
        }
        return;
      }
      for (const blk of courses[i].list) {
        if (complete >= LIMIT) { capped = true; return; }
        if (filters.pin[blk.course] && !blk.crns.includes(filters.pin[blk.course])) continue;
        let bad = false;
        for (const c of chosen) if (blockClash(blk, c)) { bad = true; break; }
        if (bad) continue;
        chosen.push(blk);
        await walk(i + 1, chosen);
        chosen.pop();
      }
    }

    await walk(0, []);
    return { results: best, complete, capped };
  }

  // Metrics are cross-origin (RMP + Anex), so only fetch them for the handful of
  // sections actually shown. Everything is cached by the same TTL as the badges.
  async function annotate(rows) {
    const jobs = new Map();
    for (const row of rows) for (const b of row.combo) {
      const name = parseName(b.instructors[0] || '');
      if (!name) continue;
      const key = name + '|' + b.subject + '|' + b.number;
      if (!jobs.has(key)) jobs.set(key, { name, subject: b.subject, number: b.number });
    }
    const out = new Map();
    await Promise.all([...jobs].map(async ([key, j]) => {
      const [r, anex] = await Promise.all([rmp(j.name), anexCourse(j.subject, j.number)]);
      out.set(key, { r, a: anexResult(anex, j.name) });
    }));
    for (const row of rows) {
      let gpa = 0, n = 0;
      for (const b of row.combo) {
        const name = parseName(b.instructors[0] || '');
        const hit = name && out.get(name + '|' + b.subject + '|' + b.number);
        b.metrics = hit || null;
        if (hit && hit.a && !hit.a.failed && hit.a.gpa) { gpa += hit.a.gpa; n++; }
      }
      row.avgGpa = n ? gpa / n : null;   // null = nothing known, sorts last
    }
  }

  const PANEL_CSS = (
    '#tshp{position:fixed;top:0;right:0;width:560px;max-width:96vw;height:100vh;z-index:2147483000;' +
    'background:#fff;border-left:2px solid #500000;box-shadow:-4px 0 18px rgba(0,0,0,.25);' +
    'display:flex;flex-direction:column;font:13px/1.45 system-ui;color:#111}' +
    '#tshp header{background:#500000;color:#fff;padding:8px 12px;display:flex;align-items:center;gap:8px}' +
    '#tshp header b{flex:1;font-size:14px}' +
    '#tshp header button{background:#fff2;color:#fff;border:1px solid #fff6;border-radius:4px;' +
    'cursor:pointer;padding:3px 9px;font:inherit}' +
    '#tshp .ctl{padding:8px 12px;border-bottom:1px solid #ddd;display:flex;flex-wrap:wrap;gap:8px;align-items:center}' +
    '#tshp .ctl label{display:flex;align-items:center;gap:4px;font-size:12px}' +
    '#tshp .ctl input[type=text],#tshp .ctl input[type=number]{width:62px;padding:2px 4px;font:inherit;' +
    'border:1px solid #bbb;border-radius:3px}' +
    '#tshp .go{background:#500000;color:#fff;border:0;border-radius:4px;padding:5px 14px;cursor:pointer;font:inherit}' +
    '#tshp .body{flex:1;overflow:auto;padding:6px 12px 40px}' +
    '#tshp .sch{border:1px solid #ddd;border-radius:6px;margin:10px 0;padding:8px 10px}' +
    '#tshp .sch h4{margin:0 0 6px;font-size:13px;display:flex;gap:8px;align-items:baseline}' +
    '#tshp .sch h4 span{font-weight:400;color:#555;font-size:12px}' +
    '#tshp table{border-collapse:collapse;width:100%}' +
    '#tshp td{padding:2px 5px 2px 0;vertical-align:top;font-size:12px;border-top:1px solid #f0f0f0}' +
    '#tshp .full{color:#b42318;font-weight:600}#tshp .open{color:#1a7f37;font-weight:600}' +
    '#tshp .na{color:#57606a}' +
    '#tshp .why{color:#9a6700;font-size:11px}' +
    '#tshp .watch{margin-top:6px;font-size:12px;background:#fff6e5;border:1px solid #f0d9a8;' +
    'border-radius:4px;padding:4px 6px}' +
    '#tshp .msg{padding:10px 0;color:#444}#tshp .err{color:#b42318;white-space:pre-wrap}'
  );

  function panel() {
    let el = document.getElementById('tshp');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'tshp';
    el.innerHTML =
      '<header><b>Schedule generator</b>' +
      '<span style="font:400 11px system-ui;opacity:.8">locked + full included</span>' +
      '<button data-x>close</button></header>' +
      '<div class="ctl">' +
        '<label><input type="checkbox" data-open> only open</label>' +
        '<label>avoid <input type="text" data-nodays placeholder="F" size="4"></label>' +
        '<label>after <input type="number" data-after placeholder="0800"></label>' +
        '<label>before <input type="number" data-before placeholder="1800"></label>' +
        '<label>sort <select data-sort><option value="fit">best fit</option>' +
        '<option value="gpa">highest GPA</option></select></label>' +
        '<button class="go" data-go>Generate</button>' +
      '</div><div class="body"><div class="msg">Press Generate.</div></div>';
    document.body.appendChild(el);
    el.querySelector('[data-x]').onclick = () => el.remove();
    el.querySelector('[data-go]').onclick = () => run(el);
    return el;
  }

  function renderRow(row, rank, body) {
    const [need, days, idle, latest] = row.score;
    const box = document.createElement('div');
    box.className = 'sch';
    const gpaTxt = row.avgGpa ? ' | avg GPA ' + row.avgGpa.toFixed(2) : '';
    box.innerHTML = '<h4>#' + rank +
      '<span>' + (need ? need + ' section' + (need === 1 ? '' : 's') + ' need a seat' : 'registerable now') +
      ' | ' + days + ' days | ' + Math.floor(idle / 100) + 'h' + String(idle % 100).padStart(2, '0') +
      ' idle | ends ' + hhmm(latest) + gpaTxt + '</span></h4>';

    const tbl = document.createElement('table');
    for (const b of [...row.combo].sort((x, y) => x.course.localeCompare(y.course))) {
      const tr = document.createElement('tr');
      const cls = needsSeat(b) ? 'full' : (b.openSeats > 0 ? 'open' : 'na');
      const when = b.meetings.map(m => m.days + ' ' + hhmm(m.startTime) + '-' + hhmm(m.endTime)).join('; ')
                   || 'no meeting';
      tr.innerHTML =
        '<td><b>' + esc(b.course) + '</b></td>' +
        '<td>' + esc(b.label) + '</td>' +
        '<td>' + esc(b.crns.join(',')) + '</td>' +
        '<td class="' + cls + '">' + seatText(b) + '</td>' +
        '<td>' + esc(when) + (b.reason ? '<div class="why">' + esc(b.reason) + '</div>' : '') + '</td>';
      const who = document.createElement('td');
      who.textContent = b.instructors.join('; ') || 'Not Assigned';
      if (b.metrics) who.appendChild(badge(b.metrics.r, b.metrics.a, b.subject, b.number));
      tr.appendChild(who);
      tbl.appendChild(tr);
    }
    box.appendChild(tbl);

    const watch = row.combo.filter(needsSeat)
      .map(b => b.course + ' ' + b.label + ' (' + b.crns.join(',') + ')');
    if (watch.length) {
      const w = document.createElement('div');
      w.className = 'watch';
      w.textContent = 'watch for seats: ' + watch.join(', ');
      box.appendChild(w);
    }
    body.appendChild(box);
  }

  async function run(el) {
    if (gen.running) return;
    gen.running = true;
    const body = el.querySelector('.body');
    const say = (t, cls) => { body.innerHTML = '<div class="msg ' + (cls || '') + '">' + esc(t) + '</div>'; };
    const num = (sel) => parseInt(el.querySelector(sel).value, 10) || 0;
    const filters = {
      onlyOpen: el.querySelector('[data-open]').checked,
      noDays: el.querySelector('[data-nodays]').value.trim(),
      after: num('[data-after]'),
      before: num('[data-before]'),
      pin: {},
      limit: 40000,
    };
    try {
      say('loading sections...');
      const byCourse = gen.blocks || await loadBlocks(t => say(t));
      say('generating...');
      const { results, complete, capped } = await generate(byCourse, filters, t => say(t));
      if (!results.length) { say('No conflict-free schedule exists with those filters.', 'err'); return; }
      say('scoring professors...');
      const top = results.slice(0, 10);
      try { await annotate(top); } catch (e) { log('annotate failed', e); }
      if (el.querySelector('[data-sort]').value === 'gpa') {
        top.sort((a, b) => (b.avgGpa || 0) - (a.avgGpa || 0));
      }
      body.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'msg';
      head.textContent = complete.toLocaleString() + ' conflict-free schedules' +
        (capped ? ' (search capped -- narrow the filters for an exhaustive run)' : '') +
        ', showing ' + top.length;
      body.appendChild(head);
      top.forEach((row, i) => renderRow(row, i + 1, body));
    } catch (e) {
      say('Failed: ' + (e && e.message ? e.message : e), 'err');
    } finally {
      gen.running = false;
    }
  }


  // ------------------------------------------------------------ full-class toggle
  // "Course Status" is a server-side per-user setting: OpenOnly hides every full
  // section from search AND from the site's own generator; OpenAndFull shows them.
  // The site buries it under options -> Change Course Status -> radio -> Save.
  // This fires the same PUT. Writes need the anti-CSRF token, which is NOT the
  // HttpOnly XSRF-TOKEN cookie but the hidden __RequestVerificationToken input the
  // page shell renders -- readable, unlike the cookie.
  const STATUS_LABEL = { OpenOnly: 'open only', OpenAndFull: 'open + full',
                         OpenAndFullWithWaitlistOpen: 'open + full + waitlist' };

  function csrfToken() {
    const el = document.querySelector('input[name=__RequestVerificationToken]');
    return el ? el.value : null;
  }

  async function courseStatuses() {
    const d = await apiJSON('/api/app-data');
    return d.courseStatuses || [];
  }

  async function setCourseStatus(st) {
    const tok = csrfToken();
    if (!tok) throw new Error('no __RequestVerificationToken on this page; reload and retry');
    const r = await fetch('/api/coursestatuses/' + encodeURIComponent(st.id) + '/selected', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-XSRF-TOKEN': tok,
      },
      body: JSON.stringify(Object.assign({}, st, { selected: true })),
    });
    if (!r.ok) throw new Error('PUT ' + st.id + ' -> HTTP ' + r.status);
  }

  const PILL_CSS = (
    '#tshtoggle{position:fixed;right:14px;bottom:14px;z-index:2147482000;' +
    'background:#500000;color:#fff;border:0;border-radius:999px;padding:7px 14px;' +
    'font:600 12px/1 system-ui;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.3);opacity:.92}' +
    '#tshtoggle:hover{opacity:1}#tshtoggle[disabled]{opacity:.6;cursor:progress}' +
    '#tshtoggle.off{background:#57606a}'
  );

  async function refreshPill(btn) {
    try {
      const all = await courseStatuses();
      const cur = all.find(s => s.selected) || {};
      btn.dataset.cur = cur.id || '';
      const on = cur.id !== 'OpenOnly';
      btn.className = on ? '' : 'off';
      btn.textContent = 'Full classes: ' + (on ? 'ON' : 'OFF');
      btn.title = 'Course Status = ' + (STATUS_LABEL[cur.id] || cur.id || '?') +
        '.\nClick to ' + (on ? 'hide full sections again (Open Classes Only)'
                            : 'show full sections (Open & Full)') +
        '.\nThis is the real site setting, so search, filters and the site\'s own ' +
        'schedule generator all honour it.';
      if (all.some(s => s.locked)) btn.title += '\nSome statuses are locked by the registrar.';
    } catch (e) {
      btn.textContent = 'Full classes: ?';
      btn.title = 'Could not read Course Status: ' + e.message;
    }
  }

  async function toggleFull(btn) {
    btn.disabled = true;
    const prev = btn.textContent;
    btn.textContent = 'switching...';
    try {
      const all = await courseStatuses();
      const cur = all.find(s => s.selected) || {};
      const wantId = cur.id === 'OpenOnly' ? 'OpenAndFull' : 'OpenOnly';
      const want = all.find(s => s.id === wantId);
      if (!want) throw new Error(wantId + ' is not offered for this term');
      if (want.locked) throw new Error(wantId + ' is locked by the registrar');
      await setCourseStatus(want);
      gen.blocks = null;            // seat/enabled data just changed; drop the cache
      location.reload();            // the SPA caches the old status in its store
    } catch (e) {
      btn.textContent = prev;
      btn.title = 'Failed: ' + e.message;
      alert('Could not change Course Status: ' + e.message);
    } finally {
      btn.disabled = false;
    }
  }

  function mountPill() {
    if (document.getElementById('tshtoggle')) return;
    const btn = document.createElement('button');
    btn.id = 'tshtoggle';
    btn.textContent = 'Full classes: ...';
    btn.onclick = () => toggleFull(btn);
    document.body.appendChild(btn);
    refreshPill(btn);
  }

  let pending;
  const observer = new MutationObserver(() => {
    clearTimeout(pending);
    pending = setTimeout(scan, 350);   // SPA rerenders constantly; debounce
  });

  function boot() {
    pull();
    addStyle(CSS);
    addStyle(PANEL_CSS);
    addStyle(PILL_CSS);
    mountPill();
    if (typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand('Generate schedules (incl. locked/full)', () => panel());
      GM_registerMenuCommand('Toggle full classes (Course Status)',
                             () => toggleFull(document.getElementById('tshtoggle') || document.createElement('button')));
    }
    observer.observe(document.body, { childList: true, subtree: true });
    scan();
    log('helper active');
  }
  if (document.body) boot();
  else document.addEventListener('DOMContentLoaded', boot);
})();
