/*
 * MIM Workload Matrix – pure board-level logic: work-phase label recognition,
 * card records, filters, workload aggregation, allocation status and capacity.
 *
 * Workload estimates (card "e") are the source of truth for remaining work.
 * They are scheduled over project subphases in one of two ways per card:
 *  - Phase Planning (card "m"): each development stage is mapped to one or
 *    more subphases and its remaining hours are split equally over them;
 *  - legacy allocation (card "a" and work labels), used by cards that have no
 *    Phase Planning yet, and – until the user decides – by cards that have
 *    both (a migration conflict). Hours are never counted twice.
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
    return { lists: [], labels: [], labelMode: 'or', people: [], resp: [], del: [], stages: [], kind: 'all', status: [], phases: [] };
  }

  function normalizeFilter(f) {
    var out = emptyFilter();
    if (!M.isObj(f)) return out;
    ['lists', 'labels', 'people', 'resp', 'del', 'stages', 'status', 'phases'].forEach(function (k) {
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
      noEstimate: [], incomplete: [], missing: 0,
      phaseAlloc: null
    };
    var selPhases = f.phases.length ? f.phases : null;
    var palloc = 0, legacySkipped = 0;
    var ps = M.people(cfg), ss = M.stages(cfg);
    ps.forEach(function (p) {
      res.matrix[p.id] = {};
      res.byPerson[p.id] = { sum: 0, missing: 0 };
      ss.forEach(function (s) { res.matrix[p.id][s.id] = { sum: 0, missing: 0 }; });
    });
    ss.forEach(function (s) { res.byStage[s.id] = { sum: 0, missing: 0 }; });

    recs.forEach(function (rec) {
      if (!cardMatches(rec, f)) return;
      if (selPhases && !intersects(assignedPhases(cfg, rec), selPhases)) return;
      var sum = M.summarize(cfg, rec.data, cf);
      if (f.status.length && f.status.indexOf(sum.status) < 0) return;
      res.cards.push({ rec: rec, sum: sum });
      if (selPhases) {
        var pa = allocatedIn(cfg, rec, selPhases, cf);
        palloc += pa.hours;
        if (pa.legacySkipped) legacySkipped++;
      }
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
    if (selPhases) res.phaseAlloc = { hours: M.clean(palloc), legacySkipped: legacySkipped };
    res.filter = f;
    res.cellFilter = cf;
    return res;
  }

  function personPasses(p, cf) {
    if (cf.people && !cf.people[p.id]) return false;
    if (cf.kind === 'int' && p.x) return false;
    if (cf.kind === 'ext' && !p.x) return false;
    return true;
  }

  /*
   * Workload of one card actually allocated to the given subphases, for the
   * people (and, with Phase Planning, the stages) of a cell filter. Legacy
   * allocations are per person, not per stage: with a stage filter they
   * cannot be attributed and are left out (reported as legacySkipped).
   */
  function allocatedIn(cfg, rec, fids, cf) {
    var hours = 0, skipped = false;
    M.people(cfg).forEach(function (p) {
      if (!personPasses(p, cf)) return;
      var st = allocState(cfg, rec, p.id);
      if (st.parts) {
        st.parts.forEach(function (x) {
          if (fids.indexOf(x.fid) >= 0 && (!cf.stages || cf.stages[x.sid])) hours += x.hours;
        });
      } else {
        fids.forEach(function (fid) {
          if (!(st.alloc[fid] > 0)) return;
          if (cf.stages) skipped = true; else hours += st.alloc[fid];
        });
      }
    });
    return { hours: M.clean(hours), legacySkipped: skipped };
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

  /* ------------------------------------------------------ phase planning */

  /* Selected subphases of a stage that exist in the configuration (active or removed), in configuration order. */
  function stageSubphases(cfg, card, sid) {
    var sel = M.getMap(card, sid);
    if (!sel.length) return [];
    return cfg.phases.filter(function (f) { return sel.indexOf(f.id) >= 0; }).map(function (f) { return f.id; });
  }

  /* A card uses Phase Planning as soon as one workload stage is mapped. */
  function usesPhasePlanning(cfg, card) {
    return M.stages(cfg).some(function (s) { return stageSubphases(cfg, card, s.id).length > 0; });
  }

  function hasLegacyAlloc(card) { return !!(card.a && Object.keys(card.a.p).length); }

  /*
   * Allocation source of a card:
   *   'legacy'   no Phase Planning: work labels and manual allocations (as before)
   *   'phase'    Phase Planning only: calculated exclusively from the mappings
   *   'migrate'  Phase Planning and a legacy manual allocation, undecided:
   *              the legacy allocation stays in use and the conflict is shown
   *   'kept'     the user chose to keep the legacy allocation for now
   */
  function allocSource(cfg, card) {
    if (!usesPhasePlanning(cfg, card)) return 'legacy';
    if (!hasLegacyAlloc(card)) return 'phase';
    return M.keepLegacy(card) ? 'kept' : 'migrate';
  }

  /* Read-only distribution of a stage: 1 / number of selected subphases (null = unassigned). */
  function stageShare(cfg, card, sid) {
    var n = stageSubphases(cfg, card, sid).length;
    return n ? 1 / n : null;
  }

  /*
   * Phase Planning allocation of one person on one card. Each stage's
   * remaining hours are split equally over its selected subphases, separately
   * per person and per stage. Shares are kept unrounded (8 h over 3 subphases
   * = 2.666… h each) so nothing is lost or duplicated; only the display rounds.
   * Stages with remaining hours but no subphase are reported as unmapped.
   */
  function phaseAlloc(cfg, card, pid) {
    var out = { alloc: {}, parts: [], unmapped: [], allocated: 0, unallocated: 0 };
    var a = 0, u = 0;
    M.stages(cfg).forEach(function (s) {
      var v = M.getCell(card, pid, s.id);
      if (typeof v !== 'number' || v <= 0) return;
      var fids = stageSubphases(cfg, card, s.id);
      if (!fids.length) {
        out.unmapped.push({ sid: s.id, hours: v });
        u += M.toCents(v);
        return;
      }
      var share = v / fids.length;
      fids.forEach(function (fid) {
        out.parts.push({ sid: s.id, fid: fid, hours: share, share: 1 / fids.length });
        out.alloc[fid] = (out.alloc[fid] || 0) + share;
      });
      a += M.toCents(v);
    });
    out.allocated = M.fromCents(a);
    out.unallocated = M.fromCents(u);
    return out;
  }

  /* Remaining hours of a stage on a card (all active people, known part). */
  function stageRemaining(cfg, card, sid) {
    var c = 0;
    M.people(cfg).forEach(function (p) {
      var v = M.getCell(card, p.id, sid);
      if (typeof v === 'number') c += M.toCents(v);
    });
    return M.fromCents(c);
  }

  /* Subphases the card's workload is actually assigned to (Phase Planning mappings or legacy allocation). */
  function assignedPhases(cfg, rec) {
    var seen = Object.create(null), out = [];
    function add(fid) { if (!seen[fid]) { seen[fid] = true; out.push(fid); } }
    if (allocSource(cfg, rec.data) === 'phase') {
      M.stages(cfg).forEach(function (s) { stageSubphases(cfg, rec.data, s.id).forEach(add); });
    } else {
      M.people(cfg).forEach(function (p) {
        var st = allocState(cfg, rec, p.id);
        Object.keys(st.alloc).forEach(function (fid) { if (st.alloc[fid] > 0) add(fid); });
      });
    }
    return out;
  }

  /*
   * Delivery subphase from the configured custom field ("4.1" or "Werk 4.1").
   * Returns { fid, text }: fid is null when the value matches no subphase.
   * null when delivery is not configured as a custom field or is empty.
   */
  function deliveryPhase(cfg, rec) {
    if (cfg.del.src !== 'field' || !rec.del.length) return null;
    var v = normLabel(rec.del[0]);
    var prefix = normLabel(cfg.lp);
    var f = M.phases(cfg).filter(function (ph) {
      var n = normLabel(ph.n);
      return v === n || (prefix && v === prefix + ' ' + n);
    })[0];
    return { fid: f ? f.id : null, text: rec.del[0] };
  }

  /*
   * Everything the card's Phase Planning matrix shows besides the selection:
   * rows (stage, selected subphases, remaining hours, share), the work labels
   * required by the selection and warnings. Warnings never block saving and
   * nothing on the card (labels, custom fields) is ever changed.
   * Warning codes:
   *   noLabel        a selected subphase has no work label on the card
   *   labelUnmapped  a work label has no development stage mapped to it
   *   afterDelivery  a stage is planned after the delivery subphase
   *   deliveryUnknown the delivery value matches no subphase
   *   unmapped       a stage has remaining hours but no subphase
   *   order          an earlier stage starts after a later stage ends
   *   removedPhase   a stage is mapped to a removed subphase
   */
  function phaseCheck(cfg, rec) {
    var card = rec.data;
    var order = Object.create(null);
    cfg.phases.forEach(function (f, i) { order[f.id] = i; });
    var active = M.idSet(M.phases(cfg));
    var rows = M.planStages(cfg).map(function (s) {
      var fids = stageSubphases(cfg, card, s.id);
      return { stage: s, fids: fids, share: fids.length ? 1 / fids.length : null, hours: s.ms ? 0 : stageRemaining(cfg, card, s.id) };
    });
    var used = Object.create(null);
    rows.forEach(function (r) { r.fids.forEach(function (fid) { used[fid] = true; }); });
    var any = rows.some(function (r) { return r.fids.length; });
    var required = M.phases(cfg).filter(function (f) { return used[f.id]; }).map(function (f) {
      return { fid: f.id, present: rec.phases.indexOf(f.id) >= 0 };
    });
    var w = [];
    required.forEach(function (r) { if (!r.present) w.push({ k: 'noLabel', fid: r.fid }); });
    if (any) rec.phases.forEach(function (fid) { if (!used[fid]) w.push({ k: 'labelUnmapped', fid: fid }); });
    var del = deliveryPhase(cfg, rec);
    if (del && !del.fid && any) w.push({ k: 'deliveryUnknown', text: del.text });
    if (del && del.fid) {
      rows.forEach(function (r) {
        var late = r.fids.filter(function (fid) { return order[fid] > order[del.fid]; });
        if (late.length) w.push({ k: 'afterDelivery', sid: r.stage.id, fids: late, del: del.fid });
      });
    }
    if (any) {
      rows.forEach(function (r) {
        if (!r.stage.ms && r.hours > 0 && !r.fids.length) w.push({ k: 'unmapped', sid: r.stage.id, hours: r.hours });
      });
    }
    var mapped = rows.filter(function (r) { return r.fids.length; });
    function first(r) { return Math.min.apply(null, r.fids.map(function (fid) { return order[fid]; })); }
    function last(r) { return Math.max.apply(null, r.fids.map(function (fid) { return order[fid]; })); }
    for (var i = 0; i < mapped.length; i++) {
      for (var j = i + 1; j < mapped.length; j++) {
        // Overlap is fine; an earlier stage that only starts after a later one has ended is not.
        if (first(mapped[i]) > last(mapped[j])) w.push({ k: 'order', sid: mapped[i].stage.id, after: mapped[j].stage.id });
      }
    }
    rows.forEach(function (r) {
      r.fids.forEach(function (fid) { if (!active[fid]) w.push({ k: 'removedPhase', sid: r.stage.id, fid: fid }); });
    });
    return { rows: rows, required: required, warnings: w, any: any, delivery: del, source: allocSource(cfg, card) };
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
    var src = allocSource(cfg, rec.data);
    if (src === 'phase') return phaseState(cfg, rec, pid);
    var st = legacyState(cfg, rec, pid);
    st.source = src;
    if (src !== 'legacy') {
      // For comparison only (migration); the legacy numbers stay in use.
      st.phase = phaseAlloc(cfg, rec.data, pid);
      if (src === 'migrate' && st.type === 'manual') { st.legacyStatus = st.status; st.status = 'migrate'; }
    }
    return st;
  }

  /*
   * Phase Planning state of a person: calculated exclusively from the stage
   * mappings and the equal distribution rule.
   *   'phase'    every stage with remaining hours is mapped
   *   'phaseun'  some remaining hours belong to a stage without subphase
   */
  function phaseState(cfg, rec, pid) {
    var rem = personRemaining(cfg, rec.data, pid);
    var pa = phaseAlloc(cfg, rec.data, pid);
    var activePhases = M.idSet(M.phases(cfg));
    var R = M.toCents(rem.hours);
    return {
      pid: pid, remaining: rem.hours, incomplete: rem.missing > 0 && rem.filled > 0,
      noEstimate: rem.filled === 0, applicable: rec.phases.slice(),
      alloc: pa.alloc, allocated: pa.allocated, unallocated: pa.unallocated,
      parts: pa.parts, unmapped: pa.unmapped,
      type: R ? 'phase' : 'none', source: 'phase',
      status: !R ? 'none' : (pa.unallocated > 0 ? 'phaseun' : 'phase'),
      basis: null, labelGone: [],
      removed: Object.keys(pa.alloc).filter(function (fid) { return !activePhases[fid]; })
    };
  }

  function legacyState(cfg, rec, pid) {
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

  var CONFIRMED = { ok: 1, auto: 1, none: 1, phase: 1 };
  function isConfirmed(status) { return !!CONFIRMED[status]; }

  /* Worst status on a card, for the task list. */
  var SEVERITY = ['none', 'ok', 'auto', 'phase', 'partial', 'phaseun', 'multi', 'nolabel', 'label', 'changed', 'migrate', 'conflict'];
  function worst(a, b) { return SEVERITY.indexOf(a) >= SEVERITY.indexOf(b) ? a : b; }

  function cardAllocation(cfg, rec, personFilter) {
    var out = { persons: [], remaining: 0, allocated: 0, unallocated: 0, status: 'none', source: allocSource(cfg, rec.data) };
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
    var res = { people: ps, phases: fs, planned: {}, unallocated: {}, contrib: [], cards: [], issues: 0, statusCount: {}, migrate: 0 };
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
      if (ca.source === 'migrate') res.migrate++;
      // Planned hours are summed unrounded (equal shares such as 1/3 h); only the display rounds.
      function addPlanned(pid, fid, hours) {
        if (planned[pid][fid] !== undefined) planned[pid][fid] += hours;
        else planned[pid]._removed += hours;
      }
      ca.persons.forEach(function (st) {
        res.statusCount[st.status] = (res.statusCount[st.status] || 0) + 1;
        if (!isConfirmed(st.status)) res.issues++;
        if (st.parts) {
          st.parts.forEach(function (x) {
            addPlanned(st.pid, x.fid, x.hours);
            res.contrib.push({ rec: rec, pid: st.pid, fid: x.fid, sid: x.sid, share: x.share, hours: x.hours, type: 'phase', status: st.status, st: st });
          });
        } else {
          Object.keys(st.alloc).forEach(function (fid) {
            addPlanned(st.pid, fid, st.alloc[fid]);
            res.contrib.push({ rec: rec, pid: st.pid, fid: fid, hours: st.alloc[fid], type: st.type, status: st.status, st: st });
          });
        }
        if (st.unallocated > 0) {
          unal[st.pid] += M.toCents(st.unallocated);
          if (st.unmapped) {
            st.unmapped.forEach(function (x) {
              res.contrib.push({ rec: rec, pid: st.pid, fid: '', sid: x.sid, hours: x.hours, type: 'unallocated', status: st.status, st: st });
            });
          } else {
            res.contrib.push({ rec: rec, pid: st.pid, fid: '', hours: st.unallocated, type: 'unallocated', status: st.status, st: st });
          }
        }
      });
    });
    ps.forEach(function (p) {
      res.planned[p.id] = {};
      // Kept unrounded: totals are cleaned after summing, the display rounds.
      Object.keys(planned[p.id]).forEach(function (k) { res.planned[p.id][k] = planned[p.id][k]; });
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
    var bal = M.clean(C - P);
    var pct = C > 0 ? P / C : (P > 0 ? Infinity : 0);
    return { cap: C, planned: P, balance: bal, pct: pct, over: M.toCents(P) > M.toCents(C) };
  }

  /* Sum several balances (row/column totals). Capacity is "unknown" if no cell has one. */
  function sumBalances(list) {
    // Unrounded sums: rounding the cells first would let rounding differences change the totals.
    var C = 0, P = 0, known = false, plannedKnown = 0;
    list.forEach(function (b) {
      P += b.planned || 0;
      if (b.cap !== null) { known = true; C += b.cap; plannedKnown += b.planned || 0; }
    });
    P = M.clean(P); C = M.clean(C); plannedKnown = M.clean(plannedKnown);
    if (!known) return { cap: null, planned: P, balance: null, pct: null, over: false, partial: false };
    var partial = list.some(function (b) { return b.cap === null && b.planned > 0; });
    var bal = M.clean(C - plannedKnown);
    return {
      cap: C, planned: P,
      balance: bal,
      pct: C > 0 ? plannedKnown / C : (plannedKnown > 0 ? Infinity : 0),
      over: M.toCents(plannedKnown) > M.toCents(C), partial: partial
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
    var out = { estimates: 0, allocations: 0, labelLost: 0, mappings: 0, cards: 0 };
    var stOld = M.idSet(M.planStages(oldCfg)), stNew = M.idSet(M.planStages(newCfg));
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
      if (d.m) {
        Object.keys(d.m.s).forEach(function (sid) {
          d.m.s[sid].forEach(function (fid) {
            if (stOld[sid] && fOld[fid] && (!stNew[sid] || !fNew[fid])) { out.mappings++; hit = true; }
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
        c += M.getMap(d, id).length;
      } else if (kind === 'phases') {
        if (d.a) Object.keys(d.a.p).forEach(function (pid) { if (d.a.p[pid].h[id] > 0) c++; });
        if (d.m) Object.keys(d.m.s).forEach(function (sid) { if (d.m.s[sid].indexOf(id) >= 0) c++; });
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
    stageSubphases: stageSubphases,
    usesPhasePlanning: usesPhasePlanning,
    allocSource: allocSource,
    stageShare: stageShare,
    phaseAlloc: phaseAlloc,
    stageRemaining: stageRemaining,
    assignedPhases: assignedPhases,
    allocatedIn: allocatedIn,
    deliveryPhase: deliveryPhase,
    phaseCheck: phaseCheck,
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
