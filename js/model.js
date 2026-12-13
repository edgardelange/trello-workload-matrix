/*
 * MIM Workload Matrix – pure data model (card level and configuration).
 *
 * No Trello or DOM access: every function works on plain objects so it can be
 * tested in isolation (tests/index.html).
 *
 * All workload values are ESTIMATED REMAINING person-hours – never hours
 * already worked.
 *
 * Board configuration (board / shared / key "wmc"):
 * {
 *   v: 1, rev: 3, seq: 15, lang: "nl",
 *   people: [{ id: "p1", n: "Edgar", x: 0 }, { id: "p4", n: "Extern", x: 1 }],   x = external
 *   stages: [{ id: "s5", n: "Brainstorm" }, ..., { id: "s15", n: "Deploy to customer", ms: 1 }],
 *                        development stages; ms = milestone (Phase Planning only, never
 *                        a workload column in the card matrix)
 *   phases: [{ id: "f10", n: "3.2", a: "2026-01-05", b: "2026-02-13",           project subphases
 *              lb: ["<labelId>"] }, ...],                                       explicit label mapping
 *   lp: "Werk",          label prefix for automatic recognition ("Werk 3.2")
 *   hpd: 8,              hours per working day (reference only, never assumed)
 *   xc: 0,               1 = external people take part in capacity calculations
 *   lists: [],           Trello list ids whose cards are tasks (empty = all lists)
 *   resp: { src: "members" | "field", cf: "<customFieldId>" },   card responsibility
 *   del:  { src: "labels"  | "field", cf: "<customFieldId>" },   delivery subphase
 *   cap: { "p1": { "f10": 120 } },  available remaining capacity (hours)
 *   pp: 1                           Phase Planning migration applied (milestone added once)
 * }
 * Entities that are removed get "off: 1" (soft delete) so stored estimates and
 * allocations always keep a valid reference and can be restored.
 *
 * Card data (card / shared / key "wmd"):
 * {
 *   v: 1,
 *   e: { "p1": { "s5": 4.5, "s6": 0, "s7": "na" } },      estimates (sparse)
 *   a: { v: 1, p: { "p1": { h: { "f10": 3, "f11": 1.5 }, b: 4.5 } } },  legacy allocations
 *   m: { v: 1, s: { "s6": ["f10", "f11"], "s15": ["f13"] }, l: 1 }     Phase Planning
 * }
 *  - A missing cell means "no estimate yet"; 0 means "no work remains";
 *    "na" means "explicitly not applicable" (counts as 0, but is not missing).
 *  - Allocations are scheduling data, edited only in Capacity Planning. "b" is
 *    the person's remaining estimate at the time the allocation was saved, so a
 *    later change of the estimate can be detected and flagged – allocations are
 *    never adjusted automatically.
 *  - Phase Planning ("m") maps each development stage to a collection of
 *    subphase ids. Percentages and allocated hours are never stored: they are
 *    always calculated (remaining hours / number of selected subphases).
 *    "l: 1" = keep the legacy allocation ("a") of this card until the user
 *    adopts the Phase Planning calculation.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.WM = root.WM || {};
    root.WM.model = api;
  }
})(this, function () {
  'use strict';

  var CONFIG_KEY = 'wmc';
  var CARD_KEY = 'wmd';
  /* Trello: "4096 characters per scope/visibility pair". Keep a margin. */
  var STORAGE_LIMIT = 4096;
  var SAFE_LIMIT = 4000;
  var NAME_MAX = 60;
  var MAX_HOURS = 99999;
  var ID_RE = /^[a-z][a-z0-9]{0,11}$/;
  var TRELLO_ID_RE = /^[a-f0-9]{24}$/i;
  var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  var NA = 'na';

  var DEFAULT_PEOPLE = [['Edgar', 0], ['Marcel', 0], ['Kevin', 0], ['Extern', 1]];
  var DEFAULT_STAGES = ['Brainstorm', 'Ontwerp', 'Ontwerp Review', 'Productie', 'Productie Review'];
  var DEFAULT_PHASES = ['3.2', '3.3', '3.4', '4.1', '4.2'];
  /* Scheduling milestones: rows of Phase Planning without a workload column. */
  var DEFAULT_MILESTONES = ['Deploy to customer'];

  /* ------------------------------------------------------------ helpers */

  function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
  function size(x) { return JSON.stringify(x).length; }

  function sanitizeName(s) {
    return String(s == null ? '' : s)
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, NAME_MAX);
  }

  function validId(id) { return typeof id === 'string' && ID_RE.test(id) && id !== 'constructor'; }

  /* Hours are kept with at most two decimals. Sums use integer hundredths to avoid float drift. */
  function toCents(h) { return Math.round(h * 100); }
  function fromCents(c) { return c / 100; }
  function round2(h) { return fromCents(toCents(h)); }
  /*
   * Phase Planning splits hours into thirds, sevenths, …: those shares are
   * kept unrounded. clean() is applied to sums only and removes the
   * floating-point noise (below 1e-8 h), so equal shares add up to exactly
   * the original hours. Rounding to two decimals happens only for display.
   */
  function clean(h) { var r = Math.round(h * 1e8) / 1e8; return r === 0 ? 0 : r; }

  function validHours(v) { return typeof v === 'number' && isFinite(v) && v >= 0 && v <= MAX_HOURS; }

  /* Stored cell value -> null (missing) | 'na' | number */
  function cellValue(v) {
    if (v === NA) return NA;
    if (validHours(v)) return round2(v);
    return null;
  }

  /*
   * Parse user input. Accepts decimal commas and points, an optional trailing
   * "u"/"h", and "-", "nvt", "n.v.t.", "na", "n/a" for "not applicable".
   * Returns { ok: true, v: null | 'na' | number, rounded } or { ok: false, err }.
   * Empty input is null (no estimate) – it is never turned into 0.
   */
  function parseHours(text) {
    var s = String(text == null ? '' : text).trim().toLowerCase().replace(/\s+/g, '');
    if (s === '') return { ok: true, v: null };
    if (/^(-|–|nvt|n\.v\.t\.?|na|n\/a)$/.test(s)) return { ok: true, v: NA };
    s = s.replace(/(uur|u|h|hrs?)$/, '');
    if (/^-/.test(s)) return { ok: false, err: 'negative' };
    if (!/^(\d+([.,]\d*)?|[.,]\d+)$/.test(s)) return { ok: false, err: 'invalid' };
    var v = parseFloat(s.replace(',', '.'));
    if (!isFinite(v)) return { ok: false, err: 'invalid' };
    if (v > MAX_HOURS) return { ok: false, err: 'max' };
    var r = round2(v);
    return { ok: true, v: r, rounded: r !== v };
  }

  /* Format hours for display: 1.5 -> "1,5" (nl) / "1.5" (en); trailing zeros dropped. */
  function formatHours(v, dec) {
    if (v === null || v === undefined) return '';
    if (v === NA) return NA;
    var s = String(round2(v));
    if (/e/.test(s)) s = round2(v).toFixed(2);
    return dec === '.' ? s : s.replace('.', ',');
  }

  function step(v, delta) {
    var base = typeof v === 'number' ? v : 0;
    var c = toCents(base) + toCents(delta);
    if (c < 0) c = 0;
    // snap to the 0.25 grid when stepping by a quarter
    if (Math.abs(delta) === 0.25) c = Math.round(c / 25) * 25;
    return Math.min(fromCents(c), MAX_HOURS);
  }

  /* ------------------------------------------------------ configuration */

  function defaultConfig() {
    var seq = 0;
    function next(prefix) { seq += 1; return prefix + seq; }
    var cfg = {
      v: 1, rev: 0, seq: 0, lang: 'nl',
      people: DEFAULT_PEOPLE.map(function (p) { return { id: next('p'), n: p[0], x: p[1] }; }),
      stages: DEFAULT_STAGES.map(function (n) { return { id: next('s'), n: n }; }),
      phases: DEFAULT_PHASES.map(function (n) { return { id: next('f'), n: n, a: '', b: '', lb: [] }; }),
      lp: 'Werk',
      hpd: 8,
      xc: 0,
      lists: [],
      resp: { src: 'members', cf: '' },
      del: { src: 'labels', cf: '' },
      cap: {},
      pp: 1
    };
    // Milestones come after the subphases so the ids of a default board stay
    // p1–p4, s5–s9, f10–f14 (and s15 for "Deploy to customer").
    DEFAULT_MILESTONES.forEach(function (n) { cfg.stages.push({ id: next('s'), n: n, ms: 1 }); });
    cfg.seq = seq;
    return cfg;
  }

  function nextId(cfg, prefix) {
    cfg.seq = (cfg.seq || 0) + 1;
    return prefix + cfg.seq;
  }

  function idNumber(id) {
    var m = /(\d+)$/.exec(id);
    return m ? parseInt(m[1], 10) : 0;
  }

  function normEntities(list, extra) {
    var seen = Object.create(null);
    var out = [];
    if (!Array.isArray(list)) return out;
    list.forEach(function (e) {
      if (!isObj(e) || !validId(e.id) || seen[e.id]) return;
      var n = sanitizeName(e.n);
      if (!n) return;
      seen[e.id] = true;
      var item = { id: e.id, n: n };
      if (extra) extra(item, e);
      if (e.off) item.off = 1;
      out.push(item);
    });
    return out;
  }

  function trelloIds(list) {
    var seen = Object.create(null);
    if (!Array.isArray(list)) return [];
    return list.filter(function (id) {
      if (typeof id !== 'string' || !TRELLO_ID_RE.test(id) || seen[id]) return false;
      seen[id] = true;
      return true;
    });
  }

  function normSource(s, allowed) {
    s = isObj(s) ? s : {};
    return {
      src: allowed.indexOf(s.src) >= 0 ? s.src : allowed[0],
      cf: typeof s.cf === 'string' && TRELLO_ID_RE.test(s.cf) ? s.cf : ''
    };
  }

  /* Validate data read from storage. Returns null when it is not a usable config. */
  function normalizeConfig(raw) {
    if (!isObj(raw) || raw.v !== 1) return null;
    var cfg = {
      v: 1,
      rev: typeof raw.rev === 'number' && raw.rev >= 0 ? Math.floor(raw.rev) : 0,
      seq: typeof raw.seq === 'number' && raw.seq >= 0 ? Math.floor(raw.seq) : 0,
      lang: typeof raw.lang === 'string' && /^[a-z]{2}$/.test(raw.lang) ? raw.lang : 'nl',
      people: normEntities(raw.people, function (item, e) { item.x = e.x ? 1 : 0; }),
      stages: normEntities(raw.stages, function (item, e) { if (e.ms) item.ms = 1; }),
      phases: normEntities(raw.phases, function (item, e) {
        item.a = typeof e.a === 'string' && DATE_RE.test(e.a) ? e.a : '';
        item.b = typeof e.b === 'string' && DATE_RE.test(e.b) ? e.b : '';
        item.lb = trelloIds(e.lb);
      }),
      lp: sanitizeName(typeof raw.lp === 'string' ? raw.lp : 'Werk'),
      hpd: typeof raw.hpd === 'number' && raw.hpd > 0 && raw.hpd <= 24 ? round2(raw.hpd) : 8,
      xc: raw.xc ? 1 : 0,
      lists: trelloIds(raw.lists),
      resp: normSource(raw.resp, ['members', 'field']),
      del: normSource(raw.del, ['labels', 'field']),
      cap: {},
      pp: 1
    };
    var ids = Object.create(null);
    var maxNum = 0;
    [cfg.people, cfg.stages, cfg.phases].forEach(function (list) {
      list.forEach(function (e) { ids[e.id] = true; maxNum = Math.max(maxNum, idNumber(e.id)); });
    });
    if (cfg.seq < maxNum) cfg.seq = maxNum;
    /*
     * One-time migration for Phase Planning: boards configured before it get
     * the default milestone(s). The id is derived from the stored sequence, so
     * every reader computes the same id until a save stores it.
     */
    if (!raw.pp && cfg.stages.length && !cfg.stages.some(function (s) { return s.ms; })) {
      DEFAULT_MILESTONES.forEach(function (n) { cfg.stages.push({ id: nextId(cfg, 's'), n: n, ms: 1 }); });
    }
    var personIds = idSet(cfg.people);
    var phaseIds = idSet(cfg.phases);
    if (isObj(raw.cap)) {
      Object.keys(raw.cap).forEach(function (pid) {
        if (!personIds[pid] || !isObj(raw.cap[pid])) return;
        var row = {};
        Object.keys(raw.cap[pid]).forEach(function (fid) {
          if (phaseIds[fid] && validHours(raw.cap[pid][fid])) row[fid] = round2(raw.cap[pid][fid]);
        });
        if (Object.keys(row).length) cfg.cap[pid] = row;
      });
    }
    return cfg;
  }

  function idSet(list) {
    var s = Object.create(null);
    list.forEach(function (e) { s[e.id] = true; });
    return s;
  }

  function active(list) { return list.filter(function (e) { return !e.off; }); }
  function people(cfg) { return active(cfg.people); }
  /* Workload stages: the columns of the card matrix (milestones excluded). */
  function stages(cfg) { return active(cfg.stages).filter(function (s) { return !s.ms; }); }
  /* Rows of Phase Planning: workload stages and milestones, in configuration order. */
  function planStages(cfg) { return active(cfg.stages); }
  function phases(cfg) { return active(cfg.phases); }
  function byId(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function isExternal(cfg, pid) { var p = byId(cfg.people, pid); return !!(p && p.x); }

  function addEntity(cfg, kind, name) {
    var prefix = { people: 'p', stages: 's', phases: 'f' }[kind];
    var item = { id: nextId(cfg, prefix), n: sanitizeName(name) };
    if (kind === 'people') item.x = 0;
    if (kind === 'phases') { item.a = ''; item.b = ''; item.lb = []; }
    cfg[kind].push(item);
    return item;
  }

  /* Move an entity among the *active* entities (removed ones keep their place). */
  function moveEntity(cfg, kind, id, dir) {
    var list = cfg[kind];
    var idx = list.findIndex(function (e) { return e.id === id; });
    if (idx < 0) return false;
    var j = idx + dir;
    while (j >= 0 && j < list.length && list[j].off) j += dir;
    if (j < 0 || j >= list.length) return false;
    var tmp = list[idx]; list[idx] = list[j]; list[j] = tmp;
    return true;
  }

  function cardEnabled(cfg, idList) {
    return !cfg.lists.length || cfg.lists.indexOf(idList) >= 0;
  }

  /* ---------------------------------------------------------- card data */

  function emptyCard() { return { v: 1, e: {} }; }

  function normalizeCard(raw) {
    var card = emptyCard();
    if (!isObj(raw) || raw.v !== 1) return card;
    if (isObj(raw.e)) {
      Object.keys(raw.e).forEach(function (pid) {
        if (!validId(pid) || !isObj(raw.e[pid])) return;
        var row = {};
        Object.keys(raw.e[pid]).forEach(function (sid) {
          if (!validId(sid)) return;
          var v = cellValue(raw.e[pid][sid]);
          if (v !== null) row[sid] = v;
        });
        if (Object.keys(row).length) card.e[pid] = row;
      });
    }
    if (isObj(raw.a) && raw.a.v === 1 && isObj(raw.a.p)) {
      var ap = {};
      Object.keys(raw.a.p).forEach(function (pid) {
        var x = raw.a.p[pid];
        if (!validId(pid) || !isObj(x) || !isObj(x.h)) return;
        var hrs = {};
        Object.keys(x.h).forEach(function (fid) {
          if (validId(fid) && validHours(x.h[fid])) hrs[fid] = round2(x.h[fid]);
        });
        ap[pid] = { h: hrs, b: validHours(x.b) ? round2(x.b) : 0 };
      });
      if (Object.keys(ap).length) card.a = { v: 1, p: ap };
    }
    var m = normalizeMap(raw.m);
    if (m) card.m = m;
    return card;
  }

  /*
   * Phase Planning data. Accepts a collection of subphase ids per stage and,
   * for backwards compatibility, a single id (migrated to a collection).
   * Unknown versions are ignored rather than misread.
   */
  function normalizeMap(raw) {
    if (!isObj(raw) || (raw.v !== undefined && raw.v !== 1) || !isObj(raw.s)) return null;
    var s = {};
    Object.keys(raw.s).forEach(function (sid) {
      if (!validId(sid)) return;
      var v = raw.s[sid];
      var list = typeof v === 'string' ? [v] : (Array.isArray(v) ? v : []);
      var seen = Object.create(null);
      var fids = list.filter(function (fid) {
        if (!validId(fid) || seen[fid]) return false;
        seen[fid] = true;
        return true;
      });
      if (fids.length) s[sid] = fids;
    });
    if (!Object.keys(s).length) return null;
    var out = { v: 1, s: s };
    if (raw.l) out.l = 1;
    return out;
  }

  /* Selected subphase ids of a stage (stored order). */
  function getMap(card, sid) {
    return card.m && has(card.m.s, sid) ? card.m.s[sid].slice() : [];
  }
  function isMapped(card, sid, fid) { return getMap(card, sid).indexOf(fid) >= 0; }
  function keepLegacy(card) { return !!(card.m && card.m.l); }

  function getCell(card, pid, sid) {
    var row = card.e[pid];
    return row && has(row, sid) ? row[sid] : null;
  }

  function getAlloc(card, pid) {
    return card.a && card.a.p && has(card.a.p, pid) ? card.a.p[pid] : null;
  }

  function sameAlloc(x, y) {
    if (!x || !y) return !x && !y;
    if (x.b !== y.b) return false;
    var kx = Object.keys(x.h).filter(function (k) { return x.h[k] > 0; }).sort();
    var ky = Object.keys(y.h).filter(function (k) { return y.h[k] > 0; }).sort();
    if (kx.join() !== ky.join()) return false;
    return kx.every(function (k) { return x.h[k] === y.h[k]; });
  }

  function cleanAlloc(a) {
    if (!a) return null;
    var h = {};
    Object.keys(a.h || {}).forEach(function (k) { if (validHours(a.h[k]) && a.h[k] > 0) h[k] = round2(a.h[k]); });
    return { h: h, b: round2(a.b || 0) };
  }

  /*
   * Operations (small, idempotent deltas applied to the latest stored data):
   *   { k: 'e', p, s, v, o }  set estimate cell to v (null | 'na' | number);
   *                            o = the value the user saw before editing
   *   { k: 'a', p, h, b, o }  replace a person's allocation (h = null removes it);
   *                            o = the allocation the user saw (null = none)
   *   { k: 'm', s, f, v, o }  Phase Planning: select (v true) or deselect (false)
   *                            subphase f for stage s; o = selection the user saw
   *   { k: 'l', v, o }        keep (1) or stop keeping (0) the legacy allocation
   */
  function applyOp(card, op) {
    var next = clone(card);
    if (op.k === 'e') {
      var v = cellValue(op.v);
      if (v === null) {
        if (next.e[op.p]) {
          delete next.e[op.p][op.s];
          if (!Object.keys(next.e[op.p]).length) delete next.e[op.p];
        }
      } else {
        if (!next.e[op.p]) next.e[op.p] = {};
        next.e[op.p][op.s] = v;
      }
    } else if (op.k === 'a') {
      var a = cleanAlloc(op.h ? { h: op.h, b: op.b } : null);
      if (a) {
        if (!next.a) next.a = { v: 1, p: {} };
        next.a.p[op.p] = a;
      } else if (next.a) {
        delete next.a.p[op.p];
        if (!Object.keys(next.a.p).length) delete next.a;
      }
    } else if (op.k === 'm') {
      var map = next.m || { v: 1, s: {} };
      var list = getMap(next, op.s).filter(function (f) { return f !== op.f; });
      if (op.v) list.push(op.f);
      if (list.length) map.s[op.s] = list; else delete map.s[op.s];
      next.m = map;
      var norm = normalizeMap(next.m);
      if (norm) next.m = norm; else delete next.m;
    } else if (op.k === 'l') {
      if (next.m) { if (op.v) next.m.l = 1; else delete next.m.l; }
    }
    return next;
  }

  function opSatisfied(card, op) {
    if (op.k === 'e') return getCell(card, op.p, op.s) === cellValue(op.v);
    if (op.k === 'a') return sameAlloc(getAlloc(card, op.p), cleanAlloc(op.h ? { h: op.h, b: op.b } : null));
    if (op.k === 'm') return isMapped(card, op.s, op.f) === !!op.v;
    if (op.k === 'l') return keepLegacy(card) === !!op.v || (!!op.v && !card.m);
    return false;
  }

  /*
   * Was the stored value changed by someone else since the user saw it?
   * Ops without "o" are not checked. An op whose target is already stored is
   * never a conflict.
   */
  function opConflicts(card, op) {
    if (!has(op, 'o') || opSatisfied(card, op)) return false;
    if (op.k === 'e') return getCell(card, op.p, op.s) !== cellValue(op.o);
    if (op.k === 'a') return !sameAlloc(getAlloc(card, op.p), cleanAlloc(op.o));
    if (op.k === 'm') return isMapped(card, op.s, op.f) !== !!op.o;
    if (op.k === 'l') return keepLegacy(card) !== !!op.o;
    return false;
  }

  /* -------------------------------------------------------- calculations */

  /*
   * Totals of one card for the active people and stages.
   * filter (optional): { people: {pid:true}, stages: {sid:true}, kind: 'int'|'ext' }
   * Sums are known remaining hours; "missing" counts cells without estimate.
   */
  function summarize(cfg, card, filter) {
    filter = filter || {};
    var ps = people(cfg).filter(function (p) {
      if (filter.people && !filter.people[p.id]) return false;
      if (filter.kind === 'int' && p.x) return false;
      if (filter.kind === 'ext' && !p.x) return false;
      return true;
    });
    var ss = stages(cfg).filter(function (s) { return !filter.stages || filter.stages[s.id]; });
    var res = {
      rows: {}, cols: {}, total: 0, internal: 0, external: 0,
      missing: 0, filled: 0, cells: ps.length * ss.length,
      intMissing: 0, extMissing: 0
    };
    ss.forEach(function (s) { res.cols[s.id] = { sum: 0, missing: 0 }; });
    ps.forEach(function (p) {
      var row = { sum: 0, missing: 0, filled: 0 };
      ss.forEach(function (s) {
        var v = getCell(card, p.id, s.id);
        var col = res.cols[s.id];
        if (v === null) {
          row.missing++; col.missing++;
        } else {
          row.filled++;
          if (v !== NA) { row.sum += toCents(v); col.sum += toCents(v); }
        }
      });
      res.rows[p.id] = row;
      res.total += row.sum;
      res.missing += row.missing;
      res.filled += row.filled;
      if (p.x) { res.external += row.sum; res.extMissing += row.missing; }
      else { res.internal += row.sum; res.intMissing += row.missing; }
    });
    // cents -> hours
    Object.keys(res.rows).forEach(function (k) { res.rows[k].sum = fromCents(res.rows[k].sum); });
    Object.keys(res.cols).forEach(function (k) { res.cols[k].sum = fromCents(res.cols[k].sum); });
    res.total = fromCents(res.total);
    res.internal = fromCents(res.internal);
    res.external = fromCents(res.external);
    res.status = !res.filled ? 'none' : (res.missing ? 'incomplete' : 'complete');
    return res;
  }

  /* Data on the card that refers to removed or unknown people/stages/phases. */
  function orphans(cfg, card) {
    var pAct = idSet(people(cfg)), sAct = idSet(stages(cfg)), fAct = idSet(phases(cfg));
    var out = { estimates: 0, allocations: 0, mappings: 0 };
    var stAll = idSet(planStages(cfg));
    Object.keys(card.e).forEach(function (pid) {
      Object.keys(card.e[pid]).forEach(function (sid) {
        if (!pAct[pid] || !sAct[sid]) out.estimates++;
      });
    });
    if (card.a) {
      Object.keys(card.a.p).forEach(function (pid) {
        Object.keys(card.a.p[pid].h).forEach(function (fid) {
          if (card.a.p[pid].h[fid] > 0 && (!pAct[pid] || !fAct[fid])) out.allocations++;
        });
      });
    }
    if (card.m) {
      Object.keys(card.m.s).forEach(function (sid) {
        card.m.s[sid].forEach(function (fid) { if (!stAll[sid] || !fAct[fid]) out.mappings++; });
      });
    }
    return out;
  }

  /* The single front-of-card badge. */
  function badge(cfg, card) {
    var sum = summarize(cfg, card);
    if (sum.status === 'none') return { kind: 'none', hours: 0 };
    if (sum.status === 'incomplete') return { kind: 'incomplete', hours: sum.total };
    return { kind: sum.total === 0 ? 'zero' : 'complete', hours: sum.total };
  }

  /* Ops that set every empty cell of a person (or of the whole card) to 'na'. */
  /*
   * Ops that set every EMPTY cell of a person (or of the whole card when pid
   * is falsy) to value: 'na' (default) or 0. Cells with a number – including
   * an explicit 0 – or 'na' are never touched. Each op carries o: null, so a
   * cell that someone else filled in the meantime is reported, not overwritten.
   */
  function fillEmptyOps(cfg, card, pid, value) {
    var v = value === 0 ? 0 : NA;
    var ops = [];
    people(cfg).forEach(function (p) {
      if (pid && p.id !== pid) return;
      stages(cfg).forEach(function (s) {
        if (getCell(card, p.id, s.id) === null) ops.push({ k: 'e', p: p.id, s: s.id, v: v, o: null });
      });
    });
    return ops;
  }

  return {
    CONFIG_KEY: CONFIG_KEY,
    CARD_KEY: CARD_KEY,
    STORAGE_LIMIT: STORAGE_LIMIT,
    SAFE_LIMIT: SAFE_LIMIT,
    MAX_HOURS: MAX_HOURS,
    NA: NA,
    DEFAULT_PEOPLE: DEFAULT_PEOPLE,
    DEFAULT_STAGES: DEFAULT_STAGES,
    DEFAULT_PHASES: DEFAULT_PHASES,
    DEFAULT_MILESTONES: DEFAULT_MILESTONES,
    isObj: isObj,
    has: has,
    clone: clone,
    size: size,
    sanitizeName: sanitizeName,
    toCents: toCents,
    fromCents: fromCents,
    round2: round2,
    clean: clean,
    validHours: validHours,
    cellValue: cellValue,
    parseHours: parseHours,
    formatHours: formatHours,
    step: step,
    defaultConfig: defaultConfig,
    normalizeConfig: normalizeConfig,
    idSet: idSet,
    people: people,
    stages: stages,
    planStages: planStages,
    phases: phases,
    byId: byId,
    isExternal: isExternal,
    addEntity: addEntity,
    moveEntity: moveEntity,
    cardEnabled: cardEnabled,
    emptyCard: emptyCard,
    normalizeCard: normalizeCard,
    getCell: getCell,
    getAlloc: getAlloc,
    normalizeMap: normalizeMap,
    getMap: getMap,
    isMapped: isMapped,
    keepLegacy: keepLegacy,
    sameAlloc: sameAlloc,
    cleanAlloc: cleanAlloc,
    applyOp: applyOp,
    opSatisfied: opSatisfied,
    opConflicts: opConflicts,
    summarize: summarize,
    orphans: orphans,
    badge: badge,
    fillEmptyOps: fillEmptyOps
  };
});
