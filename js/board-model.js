/*
 * MIM Workload Matrix – pure board-level logic: work-phase label recognition,
 * card records, filters, workload aggregation, allocation status and capacity.
 *
 * Workload estimates (card "e") are the source of truth for remaining work.
 * Allocations (card "a") only schedule that work over project subphases.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./model.js'));
  } else {
    root.WM = root.WM || {};
    root.WM.board = factory(root.WM.model);
  }
})(this, function (M) {
  'use strict';

  /* ------------------------------------------------- label recognition */

  function normLabel(s) {
    return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  /*
   * Phase ids recognised from a card's labels, in configuration order.
   * A phase with an explicit label mapping (lb) matches only those label ids.
   * Otherwise a label named "<prefix> <phase>" (e.g. "Werk 3.2") or exactly
   * "<phase>" matches, ignoring case and extra spaces.
   */
  function labelPhases(cfg, labels) {
    labels = labels || [];
    var prefix = normLabel(cfg.lp);
    return M.phases(cfg).filter(function (f) {
      if (f.lb && f.lb.length) {
        return labels.some(function (l) { return f.lb.indexOf(l.id) >= 0; });
      }
      var name = normLabel(f.n);
      return labels.some(function (l) {
        var ln = normLabel(l.name);
        return ln === name || (prefix && ln === prefix + ' ' + name);
      });
    }).map(function (f) { return f.id; });
  }

  /* Labels that map to a phase (for display in settings). */
  function phaseLabels(cfg, phase, boardLabels) {
    var tmp = { lp: cfg.lp, phases: [phase] };
    return (boardLabels || []).filter(function (l) {
      return labelPhases(tmp, [l]).length > 0;
    });
  }

  /* ------------------------------------------------------- card records */

  function customFieldText(item, def) {
    if (!item) return '';
    if (item.idValue && def && Array.isArray(def.options)) {
      var opt = def.options.filter(function (o) { return o.id === item.idValue; })[0];
      return opt && opt.value ? String(opt.value.text || '') : '';
    }
    var v = item.value || {};
    if (v.text != null) return String(v.text);
    if (v.number != null) return String(v.number);
    if (v.date != null) return String(v.date).slice(0, 10);
    if (v.checked != null) return v.checked === 'true' ? '✓' : '';
    return '';
  }

  function fieldValue(card, cfId, ctx) {
    if (!cfId) return '';
    var item = (card.customFieldItems || []).filter(function (i) { return i.idCustomField === cfId; })[0];
    var def = (ctx.customFields || []).filter(function (d) { return d.id === cfId; })[0];
    return M.sanitizeName(customFieldText(item, def));
  }

  /*
   * Combine a Trello card (t.cards fields) with its stored workload data.
   * ctx: { lists: [{id,name}], customFields: [...] }
   */
  function cardRecord(cfg, card, data, ctx) {
    ctx = ctx || {};
    var list = (ctx.lists || []).filter(function (l) { return l.id === card.idList; })[0];
    var phaseIds = labelPhases(cfg, card.labels);
    var resp;
    if (cfg.resp.src === 'field') {
      var rv = fieldValue(card, cfg.resp.cf, ctx);
      resp = rv ? [rv] : [];
    } else {
      resp = (card.members || []).map(function (m) { return m.fullName || m.username || ''; }).filter(Boolean);
    }
    var del;
    if (cfg.del.src === 'field') {
      var dv = fieldValue(card, cfg.del.cf, ctx);
      del = dv ? [dv] : [];
    } else {
      del = phaseIds.map(function (fid) { return M.byId(cfg.phases, fid).n; });
    }
    return {
      id: card.id,
      name: card.name || '',
      url: card.url || '',
      listId: card.idList || '',
      listName: list ? list.name : '',
      labels: (card.labels || []).map(function (l) { return { id: l.id, name: l.name || '', color: l.color || '' }; }),
      phases: phaseIds,
      resp: resp,
      del: del,
      data: M.normalizeCard(data)
    };
  }

  /* ------------------------------------------------------------ filters */

  function emptyFilter() {
    return { lists: [], labels: [], labelMode: 'or', people: [], resp: [], del: [], stages: [], kind: 'all', status: [] };
  }

  function normalizeFilter(f) {
    var out = emptyFilter();
    if (!M.isObj(f)) return out;
    ['lists', 'labels', 'people', 'resp', 'del', 'stages', 'status'].forEach(function (k) {
      if (Array.isArray(f[k])) out[k] = f[k].filter(function (x) { return typeof x === 'string'; });
    });
    out.labelMode = f.labelMode === 'and' ? 'and' : 'or';
    out.kind = ['int', 'ext'].indexOf(f.kind) >= 0 ? f.kind : 'all';
    return out;
  }

  function setOf(list) {
    if (!list || !list.length) return null;
    var s = Object.create(null);
    list.forEach(function (x) { s[x] = true; });
    return s;
  }

  /* Cell-level part of a filter, in the shape model.summarize expects. */
  function cellFilter(f) {
    return { people: setOf(f.people), stages: setOf(f.stages), kind: f.kind };
  }

  function intersects(values, wanted) {
    return values.some(function (v) { return wanted.indexOf(v) >= 0; });
  }

  /* Card-level part of a filter (list, labels, responsibility, delivery subphase). */
  function cardMatches(rec, f) {
    if (f.lists.length && f.lists.indexOf(rec.listId) < 0) return false;
    if (f.labels.length) {
      var ids = rec.labels.map(function (l) { return l.id; });
      var ok = f.labelMode === 'and'
        ? f.labels.every(function (id) { return ids.indexOf(id) >= 0; })
        : intersects(ids, f.labels);
      if (!ok) return false;
    }
    if (f.resp.length) {
      var r = rec.resp.length ? rec.resp : [''];
      if (!intersects(r, f.resp)) return false;
    }
    if (f.del.length) {
      var d = rec.del.length ? rec.del : [''];
      if (!intersects(d, f.del)) return false;
    }
    return true;
  }

  /* --------------------------------------------------------- aggregation */

  /*
   * Aggregate remaining workload over cards. Every card is visited exactly once,
   * so a card matching several selected labels is never counted twice.
   */
  function aggregate(cfg, recs, filter) {
    var f = normalizeFilter(filter);
    var cf = cellFilter(f);
    var res = {
      cards: [], matrix: {}, byPerson: {}, byStage: {},
      total: 0, internal: 0, external: 0,
      noEstimate: [], incomplete: [], missing: 0
    };
    var ps = M.people(cfg), ss = M.stages(cfg);
    ps.forEach(function (p) {
      res.matrix[p.id] = {};
      res.byPerson[p.id] = { sum: 0, missing: 0 };
      ss.forEach(function (s) { res.matrix[p.id][s.id] = { sum: 0, missing: 0 }; });
    });
    ss.forEach(function (s) { res.byStage[s.id] = { sum: 0, missing: 0 }; });

    recs.forEach(function (rec) {
      if (!cardMatches(rec, f)) return;
      var sum = M.summarize(cfg, rec.data, cf);
      if (f.status.length && f.status.indexOf(sum.status) < 0) return;
      res.cards.push({ rec: rec, sum: sum });
      if (sum.status === 'none') res.noEstimate.push(rec);
      if (sum.status === 'incomplete') res.incomplete.push({ rec: rec, missing: sum.missing });
      res.total += M.toCents(sum.total);
      res.internal += M.toCents(sum.internal);
      res.external += M.toCents(sum.external);
      // Cards without any estimate are listed separately (noEstimate); only
      // incomplete cards mark matrix cells as "known part only".
      var countMissing = sum.status === 'incomplete';
      if (countMissing) res.missing += sum.missing;
      Object.keys(sum.rows).forEach(function (pid) {
        Object.keys(sum.cols).forEach(function (sid) {
          var v = M.getCell(rec.data, pid, sid);
          var cell = res.matrix[pid][sid];
          if (v === null) {
            if (countMissing) { cell.missing++; res.byPerson[pid].missing++; res.byStage[sid].missing++; }
          }
          else if (v !== M.NA) {
            var c = M.toCents(v);
            cell.sum += c; res.byPerson[pid].sum += c; res.byStage[sid].sum += c;
          }
        });
      });
    });
    function hrs(o) { o.sum = M.fromCents(o.sum); }
    Object.keys(res.matrix).forEach(function (pid) { Object.keys(res.matrix[pid]).forEach(function (sid) { hrs(res.matrix[pid][sid]); }); });
    Object.keys(res.byPerson).forEach(function (k) { hrs(res.byPerson[k]); });
    Object.keys(res.byStage).forEach(function (k) { hrs(res.byStage[k]); });
    res.total = M.fromCents(res.total);
    res.internal = M.fromCents(res.internal);
    res.external = M.fromCents(res.external);
    res.filter = f;
    res.cellFilter = cf;
    return res;
  }

  /* Distinct responsibility / delivery values on the board, for filter options. */
  function distinct(recs, key) {
    var seen = Object.create(null);
    var out = [];
    recs.forEach(function (r) {
      r[key].forEach(function (v) { if (!seen[v]) { seen[v] = true; out.push(v); } });
    });
    return out.sort(function (a, b) { return a.localeCompare(b); });
  }

  /* ---------------------------------------------------------- allocation */

  /* Remaining hours of one person on a card (known part) and whether it is complete. */
  function personRemaining(cfg, card, pid) {
    var cents = 0, missing = 0, filled = 0;
    M.stages(cfg).forEach(function (s) {
      var v = M.getCell(card, pid, s.id);
      if (v === null) missing++;
      else { filled++; if (v !== M.NA) cents += M.toCents(v); }
    });
    return { hours: M.fromCents(cents), missing: missing, filled: filled };
  }

  /*
   * Allocation state of one person on one card.
   * status:
   *   'ok'       explicit allocation, consistent and complete
   *   'auto'     exactly one work-phase label: all remaining hours go there
   *   'none'     no remaining hours, nothing to allocate
   *   'nolabel'  no recognised work-phase label: unallocated
   *   'multi'    several work-phase labels, no allocation yet: unallocated
   *   'partial'  explicit allocation smaller than the estimate
   *   'changed'  estimate changed since the allocation was saved
   *   'label'    hours allocated to a phase the card no longer has a label for
   *   'conflict' allocated more hours than estimated
   * Allocated hours are never adjusted here – only reported.
   */
  function allocState(cfg, rec, pid) {
    var rem = personRemaining(cfg, rec.data, pid);
    var R = M.toCents(rem.hours);
    var L = rec.phases;
    var ex = M.getAlloc(rec.data, pid);
    var st = {
      pid: pid, remaining: rem.hours, incomplete: rem.missing > 0 && rem.filled > 0,
      noEstimate: rem.filled === 0, applicable: L.slice(), alloc: {}, allocated: 0,
      unallocated: 0, type: 'none', status: 'none', basis: null, labelGone: [], removed: []
    };
    if (ex) {
      var A = 0;
      var activePhases = M.idSet(M.phases(cfg));
      Object.keys(ex.h).forEach(function (fid) {
        if (!(ex.h[fid] > 0)) return;
        st.alloc[fid] = ex.h[fid];
        A += M.toCents(ex.h[fid]);
        if (!activePhases[fid]) st.removed.push(fid);
        else if (L.indexOf(fid) < 0) st.labelGone.push(fid);
      });
      st.type = 'manual';
      st.basis = ex.b;
      st.allocated = M.fromCents(A);
      st.unallocated = M.fromCents(Math.max(0, R - A));
      st.over = M.fromCents(Math.max(0, A - R));
      if (A > R) st.status = 'conflict';
      else if (M.toCents(ex.b) !== R) st.status = 'changed';
      else if (st.labelGone.length || st.removed.length) st.status = 'label';
      else if (A < R) st.status = 'partial';
      else st.status = 'ok';
      return st;
    }
    if (R === 0) return st;
    if (L.length === 1) {
      st.type = 'auto';
      st.status = 'auto';
      st.alloc[L[0]] = rem.hours;
      st.allocated = rem.hours;
      return st;
    }
    st.status = L.length ? 'multi' : 'nolabel';
    st.unallocated = rem.hours;
    return st;
  }

  var CONFIRMED = { ok: 1, auto: 1, none: 1 };
  function isConfirmed(status) { return !!CONFIRMED[status]; }

  /* Worst status on a card, for the task list. */
  var SEVERITY = ['none', 'ok', 'auto', 'partial', 'multi', 'nolabel', 'label', 'changed', 'conflict'];
  function worst(a, b) { return SEVERITY.indexOf(a) >= SEVERITY.indexOf(b) ? a : b; }

  function cardAllocation(cfg, rec, personFilter) {
    var out = { persons: [], remaining: 0, allocated: 0, unallocated: 0, status: 'none' };
    var r = 0, a = 0, u = 0;
    M.people(cfg).forEach(function (p) {
      if (personFilter && !personFilter(p)) return;
      var st = allocState(cfg, rec, p.id);
      if (st.status === 'none' && !st.remaining) return;
      out.persons.push(st);
      r += M.toCents(st.remaining); a += M.toCents(st.allocated); u += M.toCents(st.unallocated);
      out.status = worst(out.status, st.status);
    });
    out.remaining = M.fromCents(r);
    out.allocated = M.fromCents(a);
    out.unallocated = M.fromCents(u);
    return out;
  }

  /*
   * Capacity planning totals.
   * Returns planned[pid][fid] (hours), unallocated[pid], contributions (for
   * drill-down) and counters of non-confirmed allocations.
   * opts.filter: card filter (lists/labels/resp/del); opts.people: person ids.
   */
  function planning(cfg, recs, opts) {
    opts = opts || {};
    var f = normalizeFilter(opts.filter);
    var ps = M.people(cfg).filter(function (p) {
      if (f.people.length && f.people.indexOf(p.id) < 0) return false;
      if (f.kind === 'int' && p.x) return false;
      if (f.kind === 'ext' && !p.x) return false;
      return true;
    });
    var fs = M.phases(cfg);
    var res = { people: ps, phases: fs, planned: {}, unallocated: {}, contrib: [], cards: [], issues: 0, statusCount: {} };
    var planned = {}, unal = {};
    ps.forEach(function (p) {
      planned[p.id] = {};
      fs.forEach(function (ph) { planned[p.id][ph.id] = 0; });
      planned[p.id]._removed = 0;
      unal[p.id] = 0;
    });
    var allowed = M.idSet(ps);
    recs.forEach(function (rec) {
      if (!cardMatches(rec, f)) return;
      var ca = cardAllocation(cfg, rec, function (p) { return allowed[p.id]; });
      if (!ca.persons.length) return;
      res.cards.push({ rec: rec, alloc: ca });
      ca.persons.forEach(function (st) {
        res.statusCount[st.status] = (res.statusCount[st.status] || 0) + 1;
        if (!isConfirmed(st.status)) res.issues++;
        Object.keys(st.alloc).forEach(function (fid) {
          if (planned[st.pid][fid] !== undefined) planned[st.pid][fid] += M.toCents(st.alloc[fid]);
          else planned[st.pid]._removed += M.toCents(st.alloc[fid]);
          res.contrib.push({ rec: rec, pid: st.pid, fid: fid, hours: st.alloc[fid], type: st.type, status: st.status, st: st });
        });
        if (st.unallocated > 0) {
          unal[st.pid] += M.toCents(st.unallocated);
          res.contrib.push({ rec: rec, pid: st.pid, fid: '', hours: st.unallocated, type: 'unallocated', status: st.status, st: st });
        }
      });
    });
    ps.forEach(function (p) {
      res.planned[p.id] = {};
      Object.keys(planned[p.id]).forEach(function (k) { res.planned[p.id][k] = M.fromCents(planned[p.id][k]); });
      res.unallocated[p.id] = M.fromCents(unal[p.id]);
    });
    res.filter = f;
    return res;
  }

  function inCapacity(cfg, p) { return !p.x || !!cfg.xc; }

  /* Capacity balance of one person/phase. Unknown capacity is never reported as a shortage. */
  function balance(cfg, pid, fid, plannedHours) {
    var row = cfg.cap[pid];
    var C = row && M.has(row, fid) ? row[fid] : null;
    var P = plannedHours || 0;
    if (C === null) return { cap: null, planned: P, balance: null, pct: null, over: false };
    var bal = M.fromCents(M.toCents(C) - M.toCents(P));
    var pct = C > 0 ? P / C : (P > 0 ? Infinity : 0);
    return { cap: C, planned: P, balance: bal, pct: pct, over: M.toCents(P) > M.toCents(C) };
  }

  /* Sum several balances (row/column totals). Capacity is "unknown" if no cell has one. */
  function sumBalances(list) {
    var C = 0, P = 0, known = false, plannedKnown = 0;
    list.forEach(function (b) {
      P += M.toCents(b.planned);
      if (b.cap !== null) { known = true; C += M.toCents(b.cap); plannedKnown += M.toCents(b.planned); }
    });
    if (!known) return { cap: null, planned: M.fromCents(P), balance: null, pct: null, over: false, partial: false };
    var partial = list.some(function (b) { return b.cap === null && b.planned > 0; });
    return {
      cap: M.fromCents(C), planned: M.fromCents(P),
      balance: M.fromCents(C - plannedKnown),
      pct: C > 0 ? plannedKnown / C : (plannedKnown > 0 ? Infinity : 0),
      over: plannedKnown > C, partial: partial
    };
  }

  /* Working days (Mon–Fri) between two ISO dates, inclusive. null if unknown. */
  function workdays(a, b) {
    if (!a || !b) return null;
    var d = new Date(a + 'T00:00:00Z'), end = new Date(b + 'T00:00:00Z');
    if (isNaN(d) || isNaN(end) || end < d) return null;
    var n = 0;
    while (d <= end) {
      var wd = d.getUTCDay();
      if (wd !== 0 && wd !== 6) n++;
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return n;
  }

  /*
   * Validate an allocation being edited: hours per phase must be valid and
   * their sum must not exceed the remaining estimate.
   */
  function validateAlloc(h, remaining) {
    var sum = 0, bad = [];
    Object.keys(h).forEach(function (fid) {
      var v = h[fid];
      if (v === null || v === undefined) return;
      if (!M.validHours(v)) bad.push(fid); else sum += M.toCents(v);
    });
    if (bad.length) return { ok: false, err: 'invalid', fields: bad };
    if (sum > M.toCents(remaining)) return { ok: false, err: 'over', sum: M.fromCents(sum) };
    return { ok: true, sum: M.fromCents(sum), unallocated: M.fromCents(M.toCents(remaining) - sum) };
  }

  /* Explicit user action: split hours equally over phases (cents remainder goes to the first). */
  function splitEqual(hours, fids) {
    var out = {};
    if (!fids.length) return out;
    var c = M.toCents(hours);
    var each = Math.floor(c / fids.length);
    var rest = c - each * fids.length;
    fids.forEach(function (fid, i) { out[fid] = M.fromCents(each + (i < rest ? 1 : 0)); });
    return out;
  }

  /* Move hours between phases of an allocation (clamped to what is there). */
  function moveHours(h, from, to, hours) {
    var out = M.clone(h);
    var avail = M.toCents(out[from] || 0);
    var c = Math.min(M.toCents(hours), avail);
    out[from] = M.fromCents(avail - c);
    out[to] = M.fromCents(M.toCents(out[to] || 0) + c);
    if (!out[from]) delete out[from];
    return out;
  }

  /* ---------------------------------------------- configuration impact */

  /*
   * Compare a new configuration with the current one against the loaded cards.
   * Reports data that would lose its (active) reference so settings can warn.
   */
  function configImpact(oldCfg, newCfg, recs) {
    var out = { estimates: 0, allocations: 0, labelLost: 0, cards: 0 };
    var pNew = M.idSet(M.people(newCfg)), sNew = M.idSet(M.stages(newCfg)), fNew = M.idSet(M.phases(newCfg));
    var pOld = M.idSet(M.people(oldCfg)), sOld = M.idSet(M.stages(oldCfg)), fOld = M.idSet(M.phases(oldCfg));
    recs.forEach(function (rec) {
      var hit = false;
      var d = rec.data;
      Object.keys(d.e).forEach(function (pid) {
        Object.keys(d.e[pid]).forEach(function (sid) {
          if (pOld[pid] && sOld[sid] && (!pNew[pid] || !sNew[sid])) { out.estimates++; hit = true; }
        });
      });
      if (d.a) {
        var before = labelPhases(oldCfg, rec.labels);
        var after = labelPhases(newCfg, rec.labels);
        Object.keys(d.a.p).forEach(function (pid) {
          Object.keys(d.a.p[pid].h).forEach(function (fid) {
            if (!(d.a.p[pid].h[fid] > 0)) return;
            if (pOld[pid] && fOld[fid] && (!pNew[pid] || !fNew[fid])) { out.allocations++; hit = true; }
            else if (before.indexOf(fid) >= 0 && after.indexOf(fid) < 0) { out.labelLost++; hit = true; }
          });
        });
      }
      if (hit) out.cards++;
    });
    return out;
  }

  /* Usage of one entity across cards (before removing it). */
  function usage(kind, id, recs) {
    var n = 0, cards = 0;
    recs.forEach(function (rec) {
      var d = rec.data, c = 0;
      if (kind === 'people') {
        if (d.e[id]) c += Object.keys(d.e[id]).length;
        if (d.a && d.a.p[id]) c += 1;
      } else if (kind === 'stages') {
        Object.keys(d.e).forEach(function (pid) { if (M.has(d.e[pid], id)) c++; });
      } else if (kind === 'phases' && d.a) {
        Object.keys(d.a.p).forEach(function (pid) { if (d.a.p[pid].h[id] > 0) c++; });
      }
      if (c) { n += c; cards++; }
    });
    return { values: n, cards: cards };
  }

  return {
    labelPhases: labelPhases,
    phaseLabels: phaseLabels,
    customFieldText: customFieldText,
    cardRecord: cardRecord,
    emptyFilter: emptyFilter,
    normalizeFilter: normalizeFilter,
    cellFilter: cellFilter,
    cardMatches: cardMatches,
    aggregate: aggregate,
    distinct: distinct,
    personRemaining: personRemaining,
    allocState: allocState,
    isConfirmed: isConfirmed,
    cardAllocation: cardAllocation,
    planning: planning,
    inCapacity: inCapacity,
    balance: balance,
    sumBalances: sumBalances,
    workdays: workdays,
    validateAlloc: validateAlloc,
    splitEqual: splitEqual,
    moveHours: moveHours,
    configImpact: configImpact,
    usage: usage
  };
});
