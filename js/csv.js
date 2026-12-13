/*
 * CSV export builders (pure). Exports are produced in the browser on demand
 * and are never stored or sent anywhere.
 *
 * - Dutch: ";" separator and decimal comma (what Dutch Excel expects);
 *   English: "," separator and decimal point.
 * - Text that a spreadsheet could interpret as a formula (=, +, -, @, tab, CR)
 *   is prefixed with an apostrophe (CSV/formula injection protection).
 * - Estimate rows and allocation rows are kept distinguishable by the
 *   "record type" column.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./model.js'), require('./board-model.js'));
  } else {
    root.WM = root.WM || {};
    root.WM.csv = factory(root.WM.model, root.WM.board);
  }
})(this, function (M, B) {
  'use strict';

  function fmt(lang) {
    return lang === 'en' ? { sep: ',', dec: '.' } : { sep: ';', dec: ',' };
  }

  function cell(v, f) {
    if (v === null || v === undefined) return '';
    var s;
    if (typeof v === 'number') {
      s = isFinite(v) ? String(M.round2(v)) : '';
      if (f.dec === ',') s = s.replace('.', ',');
      return s;
    }
    s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (s.indexOf(f.sep) >= 0 || /["\r\n]/.test(s) || s !== s.trim()) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function toCsv(header, rows, lang) {
    var f = fmt(lang);
    var lines = [header].concat(rows).map(function (r) {
      return r.map(function (v) { return cell(v, f); }).join(f.sep);
    });
    return '﻿' + lines.join('\r\n') + '\r\n';
  }

  /* Labels for headers and fixed values, supplied by the caller (i18n). */
  function L(labels, key) { return labels && labels[key] != null ? labels[key] : key; }

  function estimateValue(v) { return v === M.NA ? null : v; }
  function estimateState(v, labels) {
    if (v === null) return L(labels, 'missing');
    if (v === M.NA) return L(labels, 'na');
    return L(labels, 'estimate');
  }

  var EST_HEADER = ['recordType', 'cardId', 'cardName', 'cardUrl', 'list', 'responsibility', 'deliverySubphase',
    'person', 'personType', 'stage', 'remainingHours', 'estimateState'];

  function header(keys, labels) { return keys.map(function (k) { return L(labels, 'h.' + k); }); }

  function estimateRows(cfg, rec, cf, labels) {
    var rows = [];
    M.people(cfg).forEach(function (p) {
      if (cf.people && !cf.people[p.id]) return;
      if (cf.kind === 'int' && p.x) return;
      if (cf.kind === 'ext' && !p.x) return;
      M.stages(cfg).forEach(function (s) {
        if (cf.stages && !cf.stages[s.id]) return;
        var v = M.getCell(rec.data, p.id, s.id);
        rows.push([L(labels, 'type.estimate'), rec.id, rec.name, rec.url, rec.listName, rec.resp.join(', '),
          rec.del.join(', '), p.n, p.x ? L(labels, 'external') : L(labels, 'internal'), s.n,
          estimateValue(v), estimateState(v, labels)]);
      });
    });
    return rows;
  }

  /* Detailed workload of one card. */
  function cardCsv(cfg, rec, labels, lang) {
    return toCsv(header(EST_HEADER, labels), estimateRows(cfg, rec, {}, labels), lang);
  }

  /* Workload Overview: detailed rows for every card and cell that matches the filters. */
  function overviewCsv(cfg, agg, labels, lang) {
    var rows = [];
    agg.cards.forEach(function (c) { rows = rows.concat(estimateRows(cfg, c.rec, agg.cellFilter, labels)); });
    return toCsv(header(EST_HEADER, labels), rows, lang);
  }

  var PLAN_HEADER = ['recordType', 'cardId', 'cardName', 'cardUrl', 'list', 'responsibility', 'deliverySubphase',
    'person', 'personType', 'estimatedRemainingHours', 'estimateComplete', 'allocatedSubphase', 'allocatedHours',
    'allocationType', 'unallocatedHours', 'allocationStatus', 'availableCapacity', 'plannedInSubphase', 'capacityBalance',
    'allocationSource', 'stage'];

  /*
   * Capacity Planning: one row per card/person/allocated subphase, plus one
   * row per card/person for unallocated hours, plus capacity rows per
   * person/subphase (record type "capacity").
   * Cards with Phase Planning get one row per person/stage/subphase (the
   * calculated equal share, unrounded until formatted) and one unallocated
   * row per stage without subphase, so stage contributions stay traceable.
   */
  function planningCsv(cfg, plan, labels, lang) {
    var rows = [];
    function phaseName(fid) { var f = M.byId(cfg.phases, fid); return f ? f.n : fid; }
    function stageName(sid) { var s = M.byId(cfg.stages, sid); return s ? s.n : sid; }
    plan.cards.forEach(function (c) {
      var rec = c.rec;
      c.alloc.persons.forEach(function (st) {
        var p = M.byId(cfg.people, st.pid);
        var base = [rec.id, rec.name, rec.url, rec.listName, rec.resp.join(', '), rec.del.join(', '),
          p.n, p.x ? L(labels, 'external') : L(labels, 'internal'), st.remaining,
          st.incomplete || st.noEstimate ? L(labels, 'no') : L(labels, 'yes')];
        var status = L(labels, 'status.' + st.status);
        var source = L(labels, 'source.' + (st.source || 'legacy'));
        function allocRow(fid, hours, sid) {
          var bal = B.inCapacity(cfg, p) ? B.balance(cfg, st.pid, fid, (plan.planned[st.pid] || {})[fid]) : null;
          rows.push([L(labels, 'type.allocation')].concat(base).concat([phaseName(fid), hours,
            L(labels, 'alloc.' + st.type), null, status,
            bal ? bal.cap : null, bal ? bal.planned : null, bal ? bal.balance : null, source, sid ? stageName(sid) : '']));
        }
        function unallocRow(hours, sid) {
          rows.push([L(labels, 'type.unallocated')].concat(base).concat(['', null, '', hours, status, null, null, null, source, sid ? stageName(sid) : '']));
        }
        var fids = Object.keys(st.alloc);
        if (st.parts) st.parts.forEach(function (x) { allocRow(x.fid, x.hours, x.sid); });
        else fids.forEach(function (fid) { allocRow(fid, st.alloc[fid], ''); });
        if (st.unmapped && st.unmapped.length) st.unmapped.forEach(function (x) { unallocRow(x.hours, x.sid); });
        else if (st.unallocated > 0 || !fids.length) unallocRow(st.unallocated, '');
      });
    });
    plan.people.forEach(function (p) {
      if (!B.inCapacity(cfg, p)) return;
      plan.phases.forEach(function (f) {
        var bal = B.balance(cfg, p.id, f.id, plan.planned[p.id][f.id]);
        rows.push([L(labels, 'type.capacity'), '', '', '', '', '', '', p.n,
          p.x ? L(labels, 'external') : L(labels, 'internal'), null, '', f.n, null, '', null, '',
          bal.cap, bal.planned, bal.balance, '', '']);
      });
    });
    return toCsv(header(PLAN_HEADER, labels), rows, lang);
  }

  return {
    cell: function (v, lang) { return cell(v, fmt(lang)); },
    toCsv: toCsv,
    cardCsv: cardCsv,
    overviewCsv: overviewCsv,
    planningCsv: planningCsv,
    EST_HEADER: EST_HEADER,
    PLAN_HEADER: PLAN_HEADER
  };
});
