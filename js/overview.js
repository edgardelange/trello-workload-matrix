/*
 * Workload Overview: aggregated remaining workload of all task cards on the
 * board, with filters, charts, task breakdown and CSV export.
 * Read-only: estimates are edited on the cards themselves.
 */
(function (root) {
  'use strict';
  var WM = root.WM = root.WM || {};
  var M = WM.model;
  var B = WM.board;
  var U = WM.ui;
  var h = U.h;
  var tr = function (k, p) { return WM.i18n.t(k, p); };

  var view = { filter: null, sort: 'total', exportOpen: false, showAll: false };

  function prefKey(ctx) { return 'overview.' + ctx.boardId; }

  function getFilter(ctx) {
    if (!view.filter) {
      var saved = U.getPref(prefKey(ctx), null) || {};
      view.filter = B.normalizeFilter(saved.filter);
      view.sort = saved.sort || 'total';
    }
    return view.filter;
  }

  function setFilter(ctx, patch) {
    Object.keys(patch).forEach(function (k) { view.filter[k] = patch[k]; });
    U.setPref(prefKey(ctx), { filter: view.filter, sort: view.sort });
    view.exportOpen = false;
    ctx.render();
  }

  /* ------------------------------------------------------------ filters */

  function renderFilters(ctx, cfg, f) {
    var b = ctx.state.board;
    var recs = ctx.state.recs;
    var usedLists = {};
    recs.forEach(function (r) { usedLists[r.listId] = true; });
    var listOpts = b.lists.filter(function (l) { return usedLists[l.id]; }).map(function (l) { return { value: l.id, label: l.name }; });
    var labelOpts = b.labels.map(function (l) {
      return { value: l.id, label: l.name || tr('label.unnamed', { color: l.color || '' }), swatch: l.color || 'none' };
    });
    var respOpts = B.distinct(recs, 'resp').map(function (v) { return { value: v, label: v }; })
      .concat([{ value: '', label: tr('filter.noneValue') }]);
    var delOpts = B.distinct(recs, 'del').map(function (v) { return { value: v, label: v }; })
      .concat([{ value: '', label: tr('filter.noneValue') }]);
    var personOpts = M.people(cfg).map(function (p) { return { value: p.id, label: p.n }; });
    var stageOpts = M.stages(cfg).map(function (s) { return { value: s.id, label: s.n }; });
    var phaseOpts = M.phases(cfg).map(function (ph) { return { value: ph.id, label: ph.n }; });
    var statusOpts = ['none', 'incomplete', 'complete'].map(function (s) { return { value: s, label: tr('est.status.' + s) }; });

    var modeToggle = h('div', { class: 'wm-mode', role: 'radiogroup', 'aria-label': tr('filter.labelMode') }, [
      h('span', { class: 'wm-help' }, tr('filter.labelMode') + ':'),
      ['or', 'and'].map(function (m) {
        return h('label', { class: 'wm-radio-inline' }, [
          h('input', { type: 'radio', name: 'wm-label-mode', checked: f.labelMode === m, onchange: function () { setFilter(ctx, { labelMode: m }); } }),
          ' ' + tr('filter.mode.' + m)
        ]);
      })
    ]);

    var kind = h('select', {
      'aria-label': tr('filter.kind'),
      'data-focus-key': 'f-kind',
      onchange: function (e) { setFilter(ctx, { kind: e.target.value }); }
    }, ['all', 'int', 'ext'].map(function (k) { return h('option', { value: k, text: tr('filter.kind.' + k) }); }));
    kind.value = f.kind;

    var anyActive = f.lists.length || f.labels.length || f.people.length || f.resp.length || f.del.length ||
      f.stages.length || f.status.length || f.kind !== 'all' || f.phases.length;

    return h('div', { class: 'wm-filters', role: 'group', 'aria-label': tr('filter.label') }, [
      U.multiSelect({ key: 'lists', label: tr('filter.lists'), options: listOpts, selected: f.lists, onChange: function (v) { setFilter(ctx, { lists: v }); } }),
      U.multiSelect({
        key: 'labels', label: tr('filter.labels') + (f.labels.length > 1 ? ' (' + tr('filter.mode.' + f.labelMode) + ')' : ''),
        options: labelOpts, selected: f.labels, extra: modeToggle, onChange: function (v) { setFilter(ctx, { labels: v }); }
      }),
      U.multiSelect({ key: 'people', label: tr('filter.people'), options: personOpts, selected: f.people, onChange: function (v) { setFilter(ctx, { people: v }); } }),
      U.multiSelect({ key: 'resp', label: tr('filter.resp'), options: respOpts, selected: f.resp, onChange: function (v) { setFilter(ctx, { resp: v }); } }),
      U.multiSelect({ key: 'del', label: tr('filter.del'), options: delOpts, selected: f.del, onChange: function (v) { setFilter(ctx, { del: v }); } }),
      U.multiSelect({ key: 'phases', label: tr('filter.phases'), options: phaseOpts, selected: f.phases, onChange: function (v) { setFilter(ctx, { phases: v }); } }),
      U.multiSelect({ key: 'stages', label: tr('filter.stages'), options: stageOpts, selected: f.stages, onChange: function (v) { setFilter(ctx, { stages: v }); } }),
      h('label', { class: 'wm-inline-field' }, [h('span', { class: 'wm-help' }, tr('filter.kind') + ':'), kind]),
      U.multiSelect({ key: 'status', label: tr('filter.status'), options: statusOpts, selected: f.status, onChange: function (v) { setFilter(ctx, { status: v }); } }),
      anyActive ? h('button', { type: 'button', class: 'wm-link-btn', onclick: function () { view.filter = B.emptyFilter(); setFilter(ctx, {}); } }, tr('filter.reset')) : null
    ]);
  }

  /* --------------------------------------------------------------- KPIs */

  function tile(label, value, sub, warn) {
    return h('div', { class: 'wm-tile' + (warn ? ' wm-tile-warn' : '') }, [
      h('div', { class: 'wm-tile-label' }, label),
      h('div', { class: 'wm-tile-value' }, value),
      sub ? h('div', { class: 'wm-tile-sub' }, sub) : null
    ]);
  }

  function renderTiles(cfg, agg) {
    var partial = agg.missing > 0 || agg.noEstimate.length > 0;
    var withEst = agg.cards.length - agg.noEstimate.length;
    var pa = agg.phaseAlloc;
    var phaseNames = pa ? agg.filter.phases.map(function (fid) { var ph = M.byId(cfg.phases, fid); return ph ? ph.n : fid; }).join(', ') : '';
    return h('div', { class: 'wm-tiles' }, [
      tile(partial ? tr('kpi.knownTotal') : tr('kpi.total'), U.hours(agg.total, partial) + ' ' + tr('unit.h'),
        pa ? tr('kpi.totalOnCards') : (partial ? tr('kpi.partialHelp') : null)),
      pa ? tile(tr('kpi.allocatedIn', { phases: phaseNames }), U.hours(pa.hours) + ' ' + tr('unit.h'), tr('kpi.allocatedHelp')) : null,
      tile(tr('kpi.internal'), U.hours(agg.internal, partial) + ' ' + tr('unit.h')),
      tile(tr('kpi.external'), U.hours(agg.external, partial) + ' ' + tr('unit.h')),
      tile(tr('kpi.cards'), String(agg.cards.length), tr('kpi.withEstimate', { count: withEst })),
      tile(tr('kpi.noEstimate'), String(agg.noEstimate.length), null, agg.noEstimate.length > 0),
      tile(tr('kpi.incomplete'), String(agg.incomplete.length), null, agg.incomplete.length > 0)
    ]);
  }

  /* ------------------------------------------------------------- matrix */

  function renderMatrix(cfg, agg) {
    var f = agg.cellFilter;
    var ps = M.people(cfg).filter(function (p) {
      return (!f.people || f.people[p.id]) && !(f.kind === 'int' && p.x) && !(f.kind === 'ext' && !p.x);
    });
    var ss = M.stages(cfg).filter(function (s) { return !f.stages || f.stages[s.id]; });
    function cellText(o) { return U.hours(o.sum, o.missing > 0); }
    var head = h('thead', null, h('tr', null, [h('th', { scope: 'col', class: 'wm-col-person' }, tr('col.person'))]
      .concat(ss.map(function (s) { return h('th', { scope: 'col' }, s.n); }))
      .concat([h('th', { scope: 'col', class: 'wm-col-total' }, tr('col.total'))])));
    var body = h('tbody', null, ps.map(function (p) {
      return h('tr', { class: p.x ? 'wm-row-ext' : '' }, [
        h('th', { scope: 'row', class: 'wm-person' }, [p.n, p.x ? h('span', { class: 'wm-tag' }, tr('person.extShort')) : null])
      ].concat(ss.map(function (s) {
        var o = agg.matrix[p.id][s.id];
        return h('td', { class: 'wm-num-cell' + (o.missing ? ' wm-total-partial' : '') }, cellText(o));
      })).concat([h('td', { class: 'wm-total' + (agg.byPerson[p.id].missing ? ' wm-total-partial' : '') }, cellText(agg.byPerson[p.id]))]));
    }));
    var foot = h('tfoot', null, h('tr', null, [h('th', { scope: 'row', class: 'wm-person' }, tr('col.total'))]
      .concat(ss.map(function (s) {
        var o = agg.byStage[s.id];
        return h('td', { class: 'wm-total' + (o.missing ? ' wm-total-partial' : '') }, cellText(o));
      }))
      .concat([h('td', { class: 'wm-total wm-grand' + (agg.missing ? ' wm-total-partial' : '') }, U.hours(agg.total, agg.missing > 0))])));
    return h('section', { class: 'wm-panel' }, [
      h('h2', null, tr('overview.matrixTitle')),
      h('div', { class: 'wm-table-wrap' }, h('table', { class: 'wm-table wm-agg' }, [head, body, foot])),
      agg.missing ? h('p', { class: 'wm-help' }, tr('overview.partialNote')) : null,
      agg.noEstimate.length ? h('p', { class: 'wm-help' }, tr('overview.noEstimateNote', { count: agg.noEstimate.length })) : null
    ]);
  }

  /* ------------------------------------------------------------- charts */

  function renderCharts(cfg, agg) {
    var f = agg.cellFilter;
    var allStages = M.stages(cfg);
    var allPeople = M.people(cfg);
    var ss = allStages.filter(function (s) { return !f.stages || f.stages[s.id]; });
    var ps = allPeople.filter(function (p) {
      return (!f.people || f.people[p.id]) && !(f.kind === 'int' && p.x) && !(f.kind === 'ext' && !p.x);
    });
    // Colour follows the entity: slot = position among all active stages/people, not among the filtered ones.
    var stageSeries = ss.map(function (s) { return { key: s.id, label: s.n, slot: allStages.indexOf(s) }; });
    var personSeries = ps.map(function (p) { return { key: p.id, label: p.n, slot: allPeople.indexOf(p) }; });

    var byPersonRows = ps.map(function (p) {
      var values = {};
      ss.forEach(function (s) { values[s.id] = agg.matrix[p.id][s.id].sum; });
      return { label: p.n, total: agg.byPerson[p.id].sum, partial: agg.byPerson[p.id].missing > 0, values: values };
    });
    var byStageRows = ss.map(function (s) {
      var values = {};
      ps.forEach(function (p) { values[p.id] = agg.matrix[p.id][s.id].sum; });
      return { label: s.n, total: agg.byStage[s.id].sum, partial: agg.byStage[s.id].missing > 0, values: values };
    });
    return h('section', { class: 'wm-panel' }, [
      h('h2', null, tr('overview.chartsTitle')),
      h('div', { class: 'wm-charts' }, [
        WM.charts.stackedBars({ title: tr('chart.byPerson'), caption: tr('chart.byPersonCaption'), series: stageSeries, rows: byPersonRows }),
        WM.charts.stackedBars({ title: tr('chart.byStage'), caption: tr('chart.byStageCaption'), series: personSeries, rows: byStageRows })
      ])
    ]);
  }

  /* -------------------------------------------------------------- tasks */

  function sortCards(cards) {
    var list = cards.slice();
    if (view.sort === 'name') list.sort(function (a, b) { return a.rec.name.localeCompare(b.rec.name); });
    else if (view.sort === 'list') list.sort(function (a, b) { return a.rec.listName.localeCompare(b.rec.listName) || a.rec.name.localeCompare(b.rec.name); });
    else list.sort(function (a, b) { return b.sum.total - a.sum.total || a.rec.name.localeCompare(b.rec.name); });
    return list;
  }

  function statusChip(status, missing) {
    var cls = { none: 'wm-chip-muted', incomplete: 'wm-chip-warn', complete: 'wm-chip-ok' }[status];
    var text = status === 'incomplete' ? tr('est.status.incompleteN', { count: missing }) : tr('est.status.' + status);
    return h('span', { class: 'wm-chip ' + cls }, (status === 'incomplete' ? '⚠ ' : '') + text);
  }

  function renderTasks(ctx, cfg, agg) {
    var f = agg.cellFilter;
    var ps = M.people(cfg).filter(function (p) {
      return (!f.people || f.people[p.id]) && !(f.kind === 'int' && p.x) && !(f.kind === 'ext' && !p.x);
    });
    var sortSel = h('select', {
      'aria-label': tr('tasks.sort'), 'data-focus-key': 'tasks-sort',
      onchange: function (e) { view.sort = e.target.value; U.setPref(prefKey(ctx), { filter: view.filter, sort: view.sort }); ctx.render(); }
    }, ['total', 'name', 'list'].map(function (k) { return h('option', { value: k, text: tr('tasks.sort.' + k) }); }));
    sortSel.value = view.sort;

    var cards = sortCards(agg.cards);
    var LIMIT = 200;
    var shown = view.showAll ? cards : cards.slice(0, LIMIT);
    var head = h('thead', null, h('tr', null, [
      h('th', { scope: 'col', class: 'wm-col-card' }, tr('col.card')),
      h('th', { scope: 'col' }, tr('col.list')),
      h('th', { scope: 'col' }, tr('col.resp')),
      h('th', { scope: 'col' }, tr('col.del'))
    ].concat(ps.map(function (p) { return h('th', { scope: 'col', class: 'wm-num-col' }, p.n); }))
      .concat([h('th', { scope: 'col', class: 'wm-num-col' }, tr('col.total')), h('th', { scope: 'col' }, tr('col.status'))])));
    var body = h('tbody', null, shown.map(function (c) {
      var rec = c.rec, sum = c.sum;
      return h('tr', null, [
        h('td', { class: 'wm-col-card' }, [ctx.cardLink(rec), rec.loadError ? h('span', { class: 'wm-chip wm-chip-error', title: tr('board.cardLoadError') }, '!') : null]),
        h('td', null, rec.listName),
        h('td', null, rec.resp.join(', ')),
        h('td', null, rec.del.join(', '))
      ].concat(ps.map(function (p) {
        var r = sum.rows[p.id];
        var none = !r.filled;
        return h('td', { class: 'wm-num-cell' + (r.missing && !none ? ' wm-total-partial' : '') }, none ? '–' : U.hours(r.sum, r.missing > 0));
      })).concat([
        h('td', { class: 'wm-num-cell wm-strong' + (sum.missing && sum.status !== 'none' ? ' wm-total-partial' : '') },
          sum.status === 'none' ? '–' : U.hours(sum.total, sum.missing > 0)),
        h('td', null, statusChip(sum.status, sum.missing))
      ]));
    }));
    return h('section', { class: 'wm-panel' }, [
      h('div', { class: 'wm-panel-head' }, [
        h('h2', null, tr('overview.tasksTitle', { count: cards.length })),
        h('label', { class: 'wm-inline-field' }, [h('span', { class: 'wm-help' }, tr('tasks.sort') + ':'), sortSel])
      ]),
      cards.length ? h('div', { class: 'wm-table-wrap wm-scroll-y', 'data-keep-scroll': 'tasks' }, h('table', { class: 'wm-table wm-list-table' }, [head, body]))
        : h('p', { class: 'wm-empty' }, tr('overview.noCards')),
      cards.length > shown.length ? h('button', { type: 'button', class: 'wm-link-btn', onclick: function () { view.showAll = true; ctx.render(); } },
        tr('tasks.showAll', { count: cards.length })) : null
    ]);
  }

  function renderGaps(ctx, agg) {
    function list(items, render) {
      return h('ul', { class: 'wm-plain-list' }, items.map(function (x) { return h('li', null, render(x)); }));
    }
    return h('div', { class: 'wm-two-col' }, [
      h('section', { class: 'wm-panel' }, [
        h('h2', null, tr('overview.noEstimateTitle', { count: agg.noEstimate.length })),
        agg.noEstimate.length ? list(agg.noEstimate, function (rec) {
          return [ctx.cardLink(rec), h('span', { class: 'wm-help' }, ' · ' + rec.listName)];
        }) : h('p', { class: 'wm-empty' }, tr('overview.noneMissing'))
      ]),
      h('section', { class: 'wm-panel' }, [
        h('h2', null, tr('overview.incompleteTitle', { count: agg.incomplete.length })),
        agg.incomplete.length ? list(agg.incomplete, function (x) {
          return [ctx.cardLink(x.rec), h('span', { class: 'wm-help' }, ' · ' + tr('est.status.incompleteN', { count: x.missing }))];
        }) : h('p', { class: 'wm-empty' }, tr('overview.noneIncomplete'))
      ])
    ]);
  }

  function render(ctx) {
    var cfg = ctx.state.config;
    var f = getFilter(ctx);
    var agg = B.aggregate(cfg, ctx.state.recs, f);
    var labelNote = (f.labels.length || f.del.length)
      ? h('p', { class: 'wm-note wm-note-info' }, tr('overview.labelNote')) : null;
    var phaseNote = agg.phaseAlloc ? h('p', { class: 'wm-note wm-note-info' }, [
      tr('overview.phaseNote'),
      agg.phaseAlloc.legacySkipped ? ' ' + tr('overview.phaseLegacySkipped', { count: agg.phaseAlloc.legacySkipped }) : ''
    ]) : null;

    var exportBtn = h('button', {
      type: 'button', class: 'wm-btn', 'aria-expanded': view.exportOpen ? 'true' : 'false',
      onclick: function () { view.exportOpen = !view.exportOpen; ctx.render(); }
    }, tr('export.csv'));

    return [
      h('div', { class: 'wm-view-head' }, [
        h('div', null, [h('h1', null, tr('board.overview')), h('p', { class: 'wm-help' }, tr('overview.intro'))]),
        exportBtn
      ]),
      view.exportOpen ? U.exportPanel('workload-overview-' + U.dateStamp() + '.csv',
        WM.csv.overviewCsv(cfg, agg, U.csvLabels(), WM.i18n.current),
        function () { view.exportOpen = false; ctx.render(); }) : null,
      renderFilters(ctx, cfg, f),
      labelNote,
      phaseNote,
      renderTiles(cfg, agg),
      renderMatrix(cfg, agg),
      renderCharts(cfg, agg),
      renderTasks(ctx, cfg, agg),
      renderGaps(ctx, agg)
    ];
  }

  WM.overviewView = { render: render };
})(this);
