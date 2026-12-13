/*
 * Capacity Planning: planned remaining workload per person and project
 * subphase, available capacity, capacity balance, drill-down and the
 * task-level allocation editor.
 *
 * Estimates (card matrix) are read-only here. Allocations are the only card
 * data written by this view; capacity is written to the board configuration.
 *
 * Cards with Phase Planning (mapped on the card itself) are allocated
 * automatically: their hours are calculated, never edited here. For cards
 * that also have a legacy manual allocation, this view offers the migration
 * choice: adopt the Phase Planning calculation or keep the legacy allocation.
 */
(function (root) {
  'use strict';
  var WM = root.WM = root.WM || {};
  var M = WM.model;
  var B = WM.board;
  var S = WM.store;
  var U = WM.ui;
  var h = U.h;
  var tr = function (k, p) { return WM.i18n.t(k, p); };

  var view = {
    filter: null,
    taskMode: 'issues',     // 'issues' | 'all'
    drill: null,            // { pid, fid } – fid '' = unallocated, '_removed' = removed subphases
    editor: null,           // allocation editor state
    exportOpen: false,
    capInvalid: {},
    showAllTasks: false
  };

  function dec() { return WM.i18n.current === 'en' ? '.' : ','; }
  function hrs(v, partial) { return U.hours(v, partial) + ' ' + tr('unit.h'); }
  function prefKey(ctx) { return 'planning.' + ctx.boardId; }

  function getFilter(ctx) {
    if (!view.filter) {
      var saved = U.getPref(prefKey(ctx), null) || {};
      view.filter = B.normalizeFilter(saved.filter);
      view.taskMode = saved.taskMode === 'all' ? 'all' : 'issues';
    }
    return view.filter;
  }

  function savePrefs(ctx) { U.setPref(prefKey(ctx), { filter: view.filter, taskMode: view.taskMode }); }

  function setFilter(ctx, patch) {
    Object.keys(patch).forEach(function (k) { view.filter[k] = patch[k]; });
    savePrefs(ctx);
    view.exportOpen = false;
    ctx.render();
  }

  function phaseName(cfg, fid) {
    if (fid === '') return tr('plan.unallocated');
    if (fid === '_removed') return tr('plan.removedPhases');
    var f = M.byId(cfg.phases, fid);
    return f ? f.n + (f.off ? ' ' + tr('plan.removedSuffix') : '') : fid;
  }

  function statusChip(status, extra) {
    var cls = {
      ok: 'wm-chip-ok', auto: 'wm-chip-ok', none: 'wm-chip-muted',
      partial: 'wm-chip-warn', multi: 'wm-chip-warn', nolabel: 'wm-chip-warn',
      label: 'wm-chip-warn', changed: 'wm-chip-warn', conflict: 'wm-chip-error',
      phase: 'wm-chip-ok', phaseun: 'wm-chip-warn', migrate: 'wm-chip-warn'
    }[status] || 'wm-chip-muted';
    var icon = B.isConfirmed(status) ? '' : (status === 'conflict' ? '✕ ' : '⚠ ');
    return h('span', { class: 'wm-chip ' + cls, title: tr('alloc.help.' + status) }, icon + tr('alloc.status.' + status) + (extra || ''));
  }

  function stageName(cfg, sid) {
    var s = M.byId(cfg.stages, sid);
    return s ? s.n : sid;
  }

  function sharePct(share) {
    return M.formatHours(Math.round(share * 1000) / 10, dec()) + '%';
  }

  function sourceChip(source) {
    var cls = { phase: 'wm-chip-info', legacy: 'wm-chip-muted', migrate: 'wm-chip-warn', kept: 'wm-chip-muted' }[source] || 'wm-chip-muted';
    return h('span', { class: 'wm-chip ' + cls, title: tr('alloc.sourceHelp.' + source) },
      (source === 'migrate' ? '⚠ ' : '') + tr('alloc.source.' + source));
  }

  /* ------------------------------------------------------------ filters */

  function renderFilters(ctx, cfg, f) {
    var b = ctx.state.board, recs = ctx.state.recs;
    var usedLists = {};
    recs.forEach(function (r) { usedLists[r.listId] = true; });
    var listOpts = b.lists.filter(function (l) { return usedLists[l.id]; }).map(function (l) { return { value: l.id, label: l.name }; });
    var labelOpts = b.labels.map(function (l) {
      return { value: l.id, label: l.name || tr('label.unnamed', { color: l.color || '' }), swatch: l.color || 'none' };
    });
    var personOpts = M.people(cfg).map(function (p) { return { value: p.id, label: p.n }; });
    var respOpts = B.distinct(recs, 'resp').map(function (v) { return { value: v, label: v }; }).concat([{ value: '', label: tr('filter.noneValue') }]);
    var modeToggle = h('div', { class: 'wm-mode', role: 'radiogroup', 'aria-label': tr('filter.labelMode') }, [
      h('span', { class: 'wm-help' }, tr('filter.labelMode') + ':'),
      ['or', 'and'].map(function (m) {
        return h('label', { class: 'wm-radio-inline' }, [
          h('input', { type: 'radio', name: 'wm-plan-label-mode', checked: f.labelMode === m, onchange: function () { setFilter(ctx, { labelMode: m }); } }),
          ' ' + tr('filter.mode.' + m)
        ]);
      })
    ]);
    var anyActive = f.lists.length || f.labels.length || f.people.length || f.resp.length;
    return h('div', { class: 'wm-filters', role: 'group', 'aria-label': tr('filter.label') }, [
      U.multiSelect({ key: 'p-lists', label: tr('filter.lists'), options: listOpts, selected: f.lists, onChange: function (v) { setFilter(ctx, { lists: v }); } }),
      U.multiSelect({
        key: 'p-labels', label: tr('filter.labels') + (f.labels.length > 1 ? ' (' + tr('filter.mode.' + f.labelMode) + ')' : ''),
        options: labelOpts, selected: f.labels, extra: modeToggle, onChange: function (v) { setFilter(ctx, { labels: v }); }
      }),
      U.multiSelect({ key: 'p-people', label: tr('filter.people'), options: personOpts, selected: f.people, onChange: function (v) { setFilter(ctx, { people: v }); } }),
      U.multiSelect({ key: 'p-resp', label: tr('filter.resp'), options: respOpts, selected: f.resp, onChange: function (v) { setFilter(ctx, { resp: v }); } }),
      anyActive ? h('button', { type: 'button', class: 'wm-link-btn', onclick: function () { view.filter = B.emptyFilter(); setFilter(ctx, {}); } }, tr('filter.reset')) : null
    ]);
  }

  /* ------------------------------------------------ planned workload */

  function phaseHeader(cfg, f) {
    var wd = B.workdays(f.a, f.b);
    var dates = f.a && f.b ? f.a + ' – ' + f.b : '';
    return h('th', { scope: 'col', class: 'wm-phase-col', title: dates }, [
      h('div', null, f.n),
      wd !== null ? h('div', { class: 'wm-th-sub' }, tr('plan.workdays', { count: wd })) : null
    ]);
  }

  function renderPlanned(ctx, cfg, plan) {
    var hasRemoved = plan.people.some(function (p) { return plan.planned[p.id]._removed > 0; });
    var cols = plan.phases.map(function (f) { return f.id; });
    if (hasRemoved) cols.push('_removed');
    var internal = plan.people.filter(function (p) { return !p.x; });
    var external = plan.people.filter(function (p) { return p.x; });

    function cellBtn(p, fid, value) {
      var sel = view.drill && view.drill.pid === p.id && view.drill.fid === fid;
      var issues = plan.contrib.filter(function (c) {
        return c.pid === p.id && (fid === '_removed' ? (c.fid && !M.byId(M.phases(cfg), c.fid)) : c.fid === fid) && !B.isConfirmed(c.status);
      }).length;
      return h('td', { class: 'wm-num-cell' + (fid === '' && value > 0 ? ' wm-cell-unalloc' : '') + (sel ? ' wm-cell-selected' : '') },
        h('button', {
          type: 'button', class: 'wm-cell-btn', 'data-focus-key': 'pl:' + p.id + ':' + fid,
          'aria-pressed': sel ? 'true' : 'false',
          'aria-label': tr('plan.drillLabel', { person: p.n, phase: phaseName(cfg, fid), hours: U.hours(value) }),
          onclick: function () { view.drill = sel ? null : { pid: p.id, fid: fid }; ctx.render(); }
        }, [value ? U.hours(value) : '–', issues ? h('span', { class: 'wm-issue-dot', title: tr('plan.cellIssues', { count: issues }) }, '⚠') : null]));
    }

    // Totals are summed unrounded (equal shares such as 1/3 h) and rounded only for display.
    function personRow(p) {
      var total = 0;
      var cells = cols.map(function (fid) {
        var v = plan.planned[p.id][fid] || 0;
        total += v;
        return cellBtn(p, fid, v);
      });
      var un = plan.unallocated[p.id] || 0;
      total += un;
      return h('tr', { class: p.x ? 'wm-row-ext' : '' }, [
        h('th', { scope: 'row', class: 'wm-person' }, [p.n, p.x ? h('span', { class: 'wm-tag' }, tr('person.extShort')) : null])
      ].concat(cells).concat([cellBtn(p, '', un), h('td', { class: 'wm-total' }, U.hours(M.clean(total)))]));
    }

    function totalRow(label, list) {
      if (!list.length) return null;
      var grand = 0;
      var cells = cols.concat(['']).map(function (fid) {
        var c = 0;
        list.forEach(function (p) { c += fid === '' ? plan.unallocated[p.id] : (plan.planned[p.id][fid] || 0); });
        grand += c;
        return h('td', { class: 'wm-total' }, U.hours(M.clean(c)));
      });
      return h('tr', { class: 'wm-subtotal' }, [h('th', { scope: 'row', class: 'wm-person' }, label)].concat(cells)
        .concat([h('td', { class: 'wm-total wm-grand' }, U.hours(M.clean(grand)))]));
    }

    var head = h('thead', null, h('tr', null, [h('th', { scope: 'col', class: 'wm-col-person' }, tr('col.person'))]
      .concat(plan.phases.map(function (f) { return phaseHeader(cfg, f); }))
      .concat(hasRemoved ? [h('th', { scope: 'col' }, tr('plan.removedPhases'))] : [])
      .concat([h('th', { scope: 'col', class: 'wm-unalloc-col' }, tr('plan.unallocated')), h('th', { scope: 'col', class: 'wm-col-total' }, tr('col.total'))])));
    var rows = internal.map(personRow);
    rows.push(totalRow(tr('plan.totalInternal'), internal));
    if (external.length) {
      rows = rows.concat(external.map(personRow));
      rows.push(totalRow(tr('plan.totalExternal'), external));
    }
    return h('section', { class: 'wm-panel' }, [
      h('h2', null, tr('plan.plannedTitle')),
      h('p', { class: 'wm-help' }, tr('plan.plannedHelp')),
      h('div', { class: 'wm-table-wrap' }, h('table', { class: 'wm-table wm-agg wm-plan-table' }, [head, h('tbody', null, rows)])),
      view.drill ? renderDrill(ctx, cfg, plan) : null
    ]);
  }

  /* --------------------------------------------------------- drill-down */

  function renderDrill(ctx, cfg, plan) {
    var d = view.drill;
    var p = M.byId(cfg.people, d.pid);
    if (!p) { view.drill = null; return null; }
    var active = M.idSet(M.phases(cfg));
    var items = plan.contrib.filter(function (c) {
      if (c.pid !== d.pid) return false;
      if (d.fid === '') return c.type === 'unallocated';
      if (d.fid === '_removed') return c.fid && c.type !== 'unallocated' && !active[c.fid];
      return c.fid === d.fid;
    }).sort(function (a, b) { return b.hours - a.hours; });
    var title = tr('plan.drillTitle', { person: p.n, phase: phaseName(cfg, d.fid) });
    return h('div', { class: 'wm-drill', role: 'region', 'aria-label': title }, [
      h('div', { class: 'wm-panel-head' }, [
        h('h3', null, title),
        h('button', { type: 'button', class: 'wm-btn wm-btn-small', onclick: function () { view.drill = null; ctx.render(); } }, tr('action.close'))
      ]),
      items.length ? h('div', { class: 'wm-table-wrap' }, h('table', { class: 'wm-table wm-list-table' }, [
        h('thead', null, h('tr', null, [
          h('th', { scope: 'col', class: 'wm-col-card' }, tr('col.card')), h('th', { scope: 'col' }, tr('col.list')),
          h('th', { scope: 'col' }, tr('col.stage')),
          h('th', { scope: 'col' }, tr('col.workLabels')), h('th', { scope: 'col', class: 'wm-num-col' }, tr('col.hours')),
          h('th', { scope: 'col' }, tr('col.allocType')), h('th', { scope: 'col' }, tr('col.status')), h('th', { scope: 'col' }, '')
        ])),
        h('tbody', null, items.map(function (c) {
          return h('tr', null, [
            h('td', { class: 'wm-col-card' }, ctx.cardLink(c.rec)),
            h('td', null, c.rec.listName),
            h('td', { class: 'wm-drill-stage' }, c.sid ? [stageName(cfg, c.sid), c.share ? h('span', { class: 'wm-help' }, ' · ' + sharePct(c.share)) : null]
              : h('span', { class: 'wm-help' }, tr('plan.allStages'))),
            h('td', null, c.rec.phases.map(function (fid) { return phaseName(cfg, fid); }).join(', ') || '–'),
            h('td', { class: 'wm-num-cell' }, U.hours(c.hours, c.st.incomplete)),
            h('td', null, tr('alloc.type.' + c.type)),
            h('td', null, statusChip(c.status)),
            h('td', null, editorButton(ctx, c.rec))
          ]);
        }))
      ])) : h('p', { class: 'wm-empty' }, tr('plan.drillEmpty'))
    ]);
  }

  /* Opens the allocation dialog: an editor for legacy cards, a read-only calculation for Phase Planning cards. */
  function editorButton(ctx, rec) {
    var src = B.allocSource(ctx.state.config, rec.data);
    if (src === 'phase') {
      return h('button', { type: 'button', class: 'wm-btn wm-btn-small', onclick: function () { openEditor(ctx, rec.id); } }, tr('plan.viewCalc'));
    }
    if (!ctx.state.canWrite) return null;
    return h('button', { type: 'button', class: 'wm-btn wm-btn-small', onclick: function () { openEditor(ctx, rec.id); } },
      src === 'migrate' ? tr('plan.migrate') : tr('plan.allocate'));
  }

  /* ---------------------------------------------------- capacity input */

  function capPeople(cfg, plan) {
    return plan.people.filter(function (p) { return B.inCapacity(cfg, p); });
  }

  function saveCap(ctx, p, f, input) {
    var cfg = ctx.state.config;
    var key = p.id + ':' + f.id;
    var parsed = M.parseHours(input.value);
    if (!parsed.ok || parsed.v === M.NA) {
      view.capInvalid[key] = true;
      input.setAttribute('aria-invalid', 'true');
      ctx.setStatus('error', tr(parsed.ok ? 'input.capNa' : 'input.' + parsed.err, { max: M.MAX_HOURS }));
      return;
    }
    delete view.capInvalid[key];
    input.removeAttribute('data-dirty');
    var old = cfg.cap[p.id] && M.has(cfg.cap[p.id], f.id) ? cfg.cap[p.id][f.id] : null;
    if (parsed.v === old) { setTimeout(ctx.render, 0); return; }
    ctx.setStatus('saving', tr('status.saving'));
    ctx.markWrite();
    S.commitCapOps(ctx.t, [{ p: p.id, f: f.id, v: parsed.v, o: old }]).then(function (res) {
      ctx.markWrite();
      return ctx.refreshConfig(res.config).then(function () {
        if (res.conflicts.length) ctx.setStatus('error', tr('status.capConflict'));
        else ctx.setStatus('ok', tr('status.saved'));
      });
    }).catch(function (err) {
      ctx.setStatus('error', S.errorMessage(err));
      return ctx.refreshConfig();
    }).then(function () { ctx.render(); });
  }

  function renderCapacity(ctx, cfg, plan) {
    var ps = capPeople(cfg, plan);
    var canEdit = ctx.state.canWrite;
    var head = h('thead', null, h('tr', null, [h('th', { scope: 'col', class: 'wm-col-person' }, tr('col.person'))]
      .concat(plan.phases.map(function (f) { return phaseHeader(cfg, f); }))
      .concat([h('th', { scope: 'col', class: 'wm-col-total' }, tr('col.total'))])));
    var body = h('tbody', null, ps.map(function (p, r) {
      var total = 0, known = false;
      var cells = plan.phases.map(function (f, c) {
        var v = cfg.cap[p.id] && M.has(cfg.cap[p.id], f.id) ? cfg.cap[p.id][f.id] : null;
        if (v !== null) { total += M.toCents(v); known = true; }
        var key = p.id + ':' + f.id;
        return h('td', { class: 'wm-cell' + (view.capInvalid[key] ? ' wm-cell-invalid' : '') }, h('input', {
          type: 'text', inputmode: 'decimal', autocomplete: 'off', class: 'wm-num',
          value: v === null ? '' : M.formatHours(v, dec()),
          placeholder: '–',
          readonly: !canEdit,
          'aria-label': tr('cap.cellLabel', { person: p.n, phase: f.n }),
          'data-focus-key': 'cap:' + key,
          'data-cap-pos': r + ':' + c,
          oninput: function (e) { e.target.setAttribute('data-dirty', '1'); },
          onkeydown: function (e) {
            var move = e.key === 'Enter' || e.key === 'ArrowDown' ? 1 : (e.key === 'ArrowUp' ? -1 : 0);
            if (!move || e.altKey) return;
            e.preventDefault();
            var next = document.querySelector('[data-cap-pos="' + (r + (e.shiftKey && e.key === 'Enter' ? -1 : move)) + ':' + c + '"]');
            if (next) next.focus(); else e.target.blur();
          },
          onchange: function (e) { saveCap(ctx, p, f, e.target); }
        }));
      });
      return h('tr', { class: p.x ? 'wm-row-ext' : '' }, [h('th', { scope: 'row', class: 'wm-person' }, p.n)].concat(cells)
        .concat([h('td', { class: 'wm-total' }, known ? U.hours(M.fromCents(total)) : '–')]));
    }));
    var refs = plan.phases.map(function (f) {
      var wd = B.workdays(f.a, f.b);
      return wd !== null ? f.n + ': ' + tr('cap.reference', { days: wd, hpd: U.hours(cfg.hpd), max: U.hours(M.round2(wd * cfg.hpd)) }) : null;
    }).filter(Boolean);
    return h('section', { class: 'wm-panel' }, [
      h('h2', null, tr('cap.title')),
      h('p', { class: 'wm-help' }, tr('cap.help')),
      ps.length ? h('div', { class: 'wm-table-wrap' }, h('table', { class: 'wm-table wm-agg wm-cap-table' }, [head, body]))
        : h('p', { class: 'wm-empty' }, tr('cap.noPeople')),
      refs.length ? h('p', { class: 'wm-help' }, tr('cap.referenceIntro') + ' ' + refs.join(' · ')) : null,
      !canEdit ? h('p', { class: 'wm-note' }, tr('status.readOnly')) : null
    ]);
  }

  /* ------------------------------------------------------------ balance */

  function balanceCell(b, extraTitle) {
    if (b.cap === null) {
      return h('td', { class: 'wm-bal wm-bal-unknown' }, [
        h('div', { class: 'wm-bal-main' }, b.planned ? hrs(b.planned) : '–'),
        h('div', { class: 'wm-bal-sub' }, b.planned ? tr('bal.plannedNoCap') : tr('bal.noCap'))
      ]);
    }
    var over = b.over;
    var pct = b.pct;
    var width = pct === null ? 0 : Math.min(100, isFinite(pct) ? pct * 100 : 100);
    var label = over ? tr('bal.shortage', { hours: U.hours(-b.balance) }) : tr('bal.left', { hours: U.hours(b.balance) });
    return h('td', { class: 'wm-bal' + (over ? ' wm-bal-over' : '') + (b.partial ? ' wm-bal-partial' : ''), title: extraTitle || null }, [
      h('div', { class: 'wm-bal-main' }, (over ? '✕ ' : '') + label),
      h('div', { class: 'wm-bal-sub' }, tr('bal.detail', { planned: U.hours(b.planned), cap: U.hours(b.cap), pct: U.pct(pct) })),
      h('div', { class: 'wm-meter', 'aria-hidden': 'true' }, h('div', { class: 'wm-meter-fill', style: 'width:' + width.toFixed(1) + '%' }))
    ]);
  }

  function renderBalance(ctx, cfg, plan) {
    var ps = capPeople(cfg, plan);
    var anyCap = ps.some(function (p) { return cfg.cap[p.id] && Object.keys(cfg.cap[p.id]).length; });
    var colBal = {};
    plan.phases.forEach(function (f) { colBal[f.id] = []; });
    var rows = ps.map(function (p) {
      var list = plan.phases.map(function (f) {
        var b = B.balance(cfg, p.id, f.id, plan.planned[p.id][f.id]);
        colBal[f.id].push(b);
        return b;
      });
      var tot = B.sumBalances(list);
      return h('tr', null, [h('th', { scope: 'row', class: 'wm-person' }, p.n)]
        .concat(list.map(function (b) { return balanceCell(b); }))
        .concat([balanceCell(tot, tot.partial ? tr('bal.partialTotal') : null)]));
    });
    var allCols = plan.phases.map(function (f) { return B.sumBalances(colBal[f.id]); });
    rows.push(h('tr', { class: 'wm-subtotal' }, [h('th', { scope: 'row', class: 'wm-person' }, tr('col.total'))]
      .concat(allCols.map(function (b) { return balanceCell(b, b.partial ? tr('bal.partialTotal') : null); }))
      .concat([balanceCell(B.sumBalances(allCols))])));
    var head = h('thead', null, h('tr', null, [h('th', { scope: 'col', class: 'wm-col-person' }, tr('col.person'))]
      .concat(plan.phases.map(function (f) { return phaseHeader(cfg, f); }))
      .concat([h('th', { scope: 'col', class: 'wm-col-total' }, tr('col.total'))])));

    var extPlanned = 0, unalloc = 0;
    plan.people.forEach(function (p) {
      unalloc += M.toCents(plan.unallocated[p.id] || 0);
      if (!B.inCapacity(cfg, p)) plan.phases.forEach(function (f) { extPlanned += plan.planned[p.id][f.id] || 0; });
    });
    var overloaded = [];
    ps.forEach(function (p) {
      plan.phases.forEach(function (f) {
        var b = B.balance(cfg, p.id, f.id, plan.planned[p.id][f.id]);
        if (b.over) overloaded.push(p.n + ' · ' + f.n);
      });
    });
    return h('section', { class: 'wm-panel' }, [
      h('h2', null, tr('bal.title')),
      !anyCap ? h('p', { class: 'wm-note wm-note-info' }, tr('bal.noCapAtAll')) : null,
      overloaded.length ? h('p', { class: 'wm-note wm-note-error' }, '✕ ' + tr('bal.overloaded', { list: overloaded.join(', ') })) : null,
      ps.length ? h('div', { class: 'wm-table-wrap' }, h('table', { class: 'wm-table wm-agg wm-bal-table' }, [head, h('tbody', null, rows)])) : null,
      M.clean(extPlanned) ? h('p', { class: 'wm-help' }, tr('bal.externalNote', { hours: U.hours(M.clean(extPlanned)) })) : null,
      unalloc ? h('p', { class: 'wm-note wm-note-warn' }, '⚠ ' + tr('bal.unallocNote', { hours: U.hours(M.fromCents(unalloc)) })) : null
    ]);
  }

  /* -------------------------------------------------------------- tasks */

  function renderTasks(ctx, cfg, plan) {
    var cards = plan.cards.filter(function (c) {
      return view.taskMode === 'all' || c.alloc.persons.some(function (st) { return !B.isConfirmed(st.status); });
    }).sort(function (a, b) {
      return b.alloc.unallocated - a.alloc.unallocated || b.alloc.remaining - a.alloc.remaining || a.rec.name.localeCompare(b.rec.name);
    });
    var LIMIT = 150;
    var shown = view.showAllTasks ? cards : cards.slice(0, LIMIT);
    var modeSel = h('select', {
      'aria-label': tr('tasks.show'), 'data-focus-key': 'task-mode',
      onchange: function (e) { view.taskMode = e.target.value; savePrefs(ctx); ctx.render(); }
    }, ['issues', 'all'].map(function (k) { return h('option', { value: k, text: tr('tasks.mode.' + k) }); }));
    modeSel.value = view.taskMode;
    var body = h('tbody', null, shown.map(function (c) {
      var rec = c.rec, a = c.alloc;
      var details = a.persons.filter(function (st) { return !B.isConfirmed(st.status); }).map(function (st) {
        return M.byId(cfg.people, st.pid).n + ': ' + tr('alloc.status.' + st.status);
      }).join(' · ');
      var partial = a.persons.some(function (st) { return st.incomplete; });
      return h('tr', null, [
        h('td', { class: 'wm-col-card' }, ctx.cardLink(rec)),
        h('td', null, rec.listName),
        h('td', null, rec.phases.map(function (fid) { return phaseName(cfg, fid); }).join(', ') || h('span', { class: 'wm-help' }, tr('plan.noWorkLabel'))),
        h('td', null, sourceChip(a.source)),
        h('td', { class: 'wm-num-cell' }, U.hours(a.remaining, partial)),
        h('td', { class: 'wm-num-cell' }, U.hours(a.allocated)),
        h('td', { class: 'wm-num-cell' + (a.unallocated > 0 ? ' wm-cell-unalloc' : '') }, U.hours(a.unallocated)),
        h('td', { title: details || null }, statusChip(a.status)),
        h('td', null, editorButton(ctx, rec))
      ]);
    }));
    return h('section', { class: 'wm-panel' }, [
      h('div', { class: 'wm-panel-head' }, [
        h('h2', null, tr('tasks.allocTitle', { count: cards.length })),
        h('label', { class: 'wm-inline-field' }, [h('span', { class: 'wm-help' }, tr('tasks.show') + ':'), modeSel])
      ]),
      h('p', { class: 'wm-help' }, tr('tasks.allocHelp')),
      cards.length ? h('div', { class: 'wm-table-wrap wm-scroll-y', 'data-keep-scroll': 'alloc-tasks' }, h('table', { class: 'wm-table wm-list-table' }, [
        h('thead', null, h('tr', null, [
          h('th', { scope: 'col', class: 'wm-col-card' }, tr('col.card')), h('th', { scope: 'col' }, tr('col.list')),
          h('th', { scope: 'col' }, tr('col.workLabels')), h('th', { scope: 'col' }, tr('col.source')),
          h('th', { scope: 'col', class: 'wm-num-col' }, tr('col.remaining')),
          h('th', { scope: 'col', class: 'wm-num-col' }, tr('col.allocated')), h('th', { scope: 'col', class: 'wm-num-col' }, tr('plan.unallocated')),
          h('th', { scope: 'col' }, tr('col.status')), h('th', { scope: 'col' }, '')
        ])),
        body
      ])) : h('p', { class: 'wm-empty' }, view.taskMode === 'issues' ? tr('tasks.noIssues') : tr('overview.noCards')),
      cards.length > shown.length ? h('button', { type: 'button', class: 'wm-link-btn', onclick: function () { view.showAllTasks = true; ctx.render(); } },
        tr('tasks.showAll', { count: cards.length })) : null
    ]);
  }

  /* ---------------------------------------------------- allocation editor */

  function findRec(ctx, cardId) {
    return ctx.state.recs.filter(function (r) { return r.id === cardId; })[0] || null;
  }

  /* Build editor rows from the current card data. */
  function editorModel(cfg, rec) {
    var rows = [];
    var cols = rec.phases.slice();
    M.people(cfg).forEach(function (p) {
      var st = B.allocState(cfg, rec, p.id);
      // Editing a legacy allocation during migration: show its own status (changed, partial, …).
      if (st.legacyStatus) st.status = st.legacyStatus;
      if (st.status === 'none' && !st.remaining && !st.noEstimate) return;
      if (st.noEstimate && st.type !== 'manual') return;
      Object.keys(st.alloc).forEach(function (fid) { if (cols.indexOf(fid) < 0) cols.push(fid); });
      var draft = {};
      Object.keys(st.alloc).forEach(function (fid) { draft[fid] = M.formatHours(st.alloc[fid], dec()); });
      rows.push({ p: p, st: st, draft: draft, ack: false });
    });
    return { rows: rows, cols: cols };
  }

  function openEditor(ctx, cardId) {
    var rec = findRec(ctx, cardId);
    if (!rec) return;
    var cfg = ctx.state.config;
    if (!view.editor) ctx.busy(true);
    var em = editorModel(cfg, rec);
    view.editor = { cardId: cardId, rows: em.rows, cols: em.cols, error: '', saving: false, note: '' };
    ctx.render();
    setTimeout(function () {
      var first = document.querySelector('.wm-editor input, .wm-editor button');
      if (first) first.focus();
    }, 0);
  }

  function closeEditor(ctx) {
    if (!view.editor) return;
    view.editor = null;
    ctx.render();
    ctx.busy(false);
  }

  /* Parse a row's draft. Returns { ok, h, sum, err } */
  function parseRow(row) {
    var hmap = {}, bad = false;
    Object.keys(row.draft).forEach(function (fid) {
      var p = M.parseHours(row.draft[fid]);
      if (!p.ok || p.v === M.NA) { bad = true; return; }
      if (typeof p.v === 'number' && p.v > 0) hmap[fid] = p.v;
    });
    if (bad) return { ok: false, err: 'invalid' };
    var v = B.validateAlloc(hmap, row.st.remaining);
    if (!v.ok) return { ok: false, err: v.err, h: hmap, sum: v.sum };
    return { ok: true, h: hmap, sum: v.sum, unallocated: v.unallocated };
  }

  function rowDirty(row, parsed) {
    if (row.ack) return true;
    if (!parsed.ok) return true;
    var st = row.st;
    if (st.type === 'manual') return !M.sameAlloc({ h: parsed.h, b: st.remaining }, { h: st.alloc, b: st.basis });
    var autoH = st.type === 'auto' ? st.alloc : {};
    return !M.sameAlloc({ h: parsed.h, b: 0 }, { h: autoH, b: 0 });
  }

  function saveEditor(ctx) {
    var ed = view.editor, cfg = ctx.state.config;
    var rec = findRec(ctx, ed.cardId);
    var ops = [], err = '';
    ed.rows.forEach(function (row) {
      if (row.clear) {
        if (row.st.type === 'manual') ops.push({ k: 'a', p: row.p.id, h: null, b: 0, o: { h: row.st.alloc, b: row.st.basis } });
        return;
      }
      var parsed = parseRow(row);
      if (!rowDirty(row, parsed)) return;
      if (!parsed.ok) { err = err || tr(parsed.err === 'over' ? 'editor.errOver' : 'editor.errInvalid', { person: row.p.n }); return; }
      ops.push({
        k: 'a', p: row.p.id, h: parsed.h, b: row.st.remaining,
        o: row.st.type === 'manual' ? { h: row.st.alloc, b: row.st.basis } : null
      });
    });
    if (err) { ed.error = err; ctx.render(); return; }
    if (!ops.length) { closeEditor(ctx); return; }
    ed.saving = true;
    ed.error = '';
    ctx.render();
    ctx.markWrite();
    // Refuse to save if an estimate changed after the editor was opened.
    S.loadCard(ctx.t, rec.id).then(function (fresh) {
      var changed = ops.filter(function (op) {
        var row = ed.rows.filter(function (r) { return r.p.id === op.p; })[0];
        return M.toCents(B.personRemaining(cfg, fresh, op.p).hours) !== M.toCents(row.st.remaining);
      });
      if (changed.length) {
        var e = new Error('estimate-changed');
        e.code = 'estimate-changed';
        e.card = fresh;
        throw e;
      }
      return S.commitCardOps(ctx.t, ops, rec.id);
    }).then(function (res) {
      ctx.markWrite();
      return ctx.refreshCard(rec.id, res.card).then(function () {
        if (res.conflicts.length) {
          ed.saving = false;
          var em = editorModel(cfg, findRec(ctx, rec.id));
          ed.rows = em.rows; ed.cols = em.cols;
          ed.error = tr('editor.conflict', { count: res.conflicts.length });
          ctx.render();
        } else {
          ctx.setStatus('ok', tr('editor.saved'));
          closeEditor(ctx);
        }
      });
    }).catch(function (e) {
      ed.saving = false;
      var refresh = e && e.code === 'estimate-changed' ? ctx.refreshCard(rec.id, e.card) : ctx.refreshCard(rec.id);
      return refresh.then(function () {
        var em = editorModel(cfg, findRec(ctx, rec.id));
        ed.rows = em.rows; ed.cols = em.cols;
        ed.error = e && e.code === 'estimate-changed' ? tr('editor.estimateChanged') : S.errorMessage(e);
        ctx.render();
      });
    });
  }

  /*
   * Read-only table of calculated (or legacy) allocations per person and
   * subphase. compare (optional): other allocations per person; differing
   * cells are highlighted.
   */
  function allocTable(cfg, rows, compare, cls) {
    var cols = [];
    function addCols(alloc) { Object.keys(alloc).forEach(function (fid) { if (alloc[fid] > 0 && cols.indexOf(fid) < 0) cols.push(fid); }); }
    rows.forEach(function (r) { addCols(r.alloc); });
    if (compare) Object.keys(compare).forEach(function (pid) { addCols(compare[pid].alloc); });
    var order = cfg.phases.map(function (f) { return f.id; });
    cols.sort(function (a, b) { return order.indexOf(a) - order.indexOf(b); });
    var head = h('thead', null, h('tr', null, [h('th', { scope: 'col', class: 'wm-col-person' }, tr('col.person')),
      h('th', { scope: 'col', class: 'wm-num-col' }, tr('col.remaining'))]
      .concat(cols.map(function (fid) { return h('th', { scope: 'col' }, phaseName(cfg, fid)); }))
      .concat([h('th', { scope: 'col', class: 'wm-num-col' }, tr('plan.unallocated'))])));
    var body = h('tbody', null, rows.map(function (r) {
      var other = compare && compare[r.p.id];
      return h('tr', null, [h('th', { scope: 'row', class: 'wm-person' }, r.p.n), h('td', { class: 'wm-num-cell' }, U.hours(r.remaining, r.incomplete))]
        .concat(cols.map(function (fid) {
          var v = r.alloc[fid] || 0;
          var diff = other && M.toCents(v) !== M.toCents(other.alloc[fid] || 0);
          return h('td', { class: 'wm-num-cell' + (diff ? ' wm-cell-diff' : '') }, v ? U.hours(v) : '–');
        }))
        .concat([h('td', { class: 'wm-num-cell' + (r.unallocated > 0 ? ' wm-cell-unalloc' : '') }, U.hours(r.unallocated))]));
    }));
    return h('div', { class: 'wm-table-wrap' }, h('table', { class: 'wm-table wm-agg ' + (cls || '') }, [head, body]));
  }

  /* Per-stage explanation of the Phase Planning calculation of a card. */
  function stageList(cfg, rec) {
    var chk = B.phaseCheck(cfg, rec);
    return h('ul', { class: 'wm-plain-list wm-pp-stages' }, chk.rows.map(function (r) {
      var txt = r.fids.length
        ? r.fids.map(function (fid) { return phaseName(cfg, fid); }).join(', ') + ' (' + tr('pp.each', { pct: sharePct(r.share) }) + ')'
        : (r.stage.ms ? '–' : tr('pp.unassigned'));
      return h('li', null, [h('strong', null, r.stage.n), ': ' + txt, !r.stage.ms && r.hours ? h('span', { class: 'wm-help' }, ' · ' + U.hours(r.hours) + ' ' + tr('unit.h')) : null]);
    }));
  }

  function phaseRows(cfg, rec) {
    var rows = [];
    M.people(cfg).forEach(function (p) {
      var pa = B.phaseAlloc(cfg, rec.data, p.id);
      var rem = B.personRemaining(cfg, rec.data, p.id);
      if (!rem.hours && !pa.allocated) return;
      rows.push({ p: p, remaining: rem.hours, incomplete: rem.missing > 0 && rem.filled > 0, alloc: pa.alloc, unallocated: pa.unallocated });
    });
    return rows;
  }

  function legacyRows(cfg, rec) {
    var rows = [];
    M.people(cfg).forEach(function (p) {
      var st = B.allocState(cfg, rec, p.id);
      if (st.status === 'none' && !st.remaining && !Object.keys(st.alloc).length) return;
      rows.push({ p: p, remaining: st.remaining, incomplete: st.incomplete, alloc: st.alloc, unallocated: st.unallocated });
    });
    return rows;
  }

  /* Write migration ops (adopt Phase Planning / keep legacy) to the card. */
  function migrate(ctx, rec, adopt) {
    var ed = view.editor, cfg = ctx.state.config;
    var data = rec.data, ops = [];
    if (adopt) {
      // Remove the legacy allocation of every person (also removed people), so nothing is counted twice.
      Object.keys((data.a && data.a.p) || {}).forEach(function (pid) {
        var x = data.a.p[pid];
        ops.push({ k: 'a', p: pid, h: null, b: 0, o: { h: x.h, b: x.b } });
      });
      if (M.keepLegacy(data)) ops.push({ k: 'l', v: 0, o: 1 });
    } else {
      ops.push({ k: 'l', v: 1, o: 0 });
    }
    ed.saving = true; ed.error = ''; ctx.render();
    ctx.markWrite();
    S.commitCardOps(ctx.t, ops, rec.id).then(function (res) {
      ctx.markWrite();
      return ctx.refreshCard(rec.id, res.card).then(function () {
        ed.saving = false;
        var fresh = findRec(ctx, rec.id);
        var em = editorModel(cfg, fresh);
        ed.rows = em.rows; ed.cols = em.cols;
        if (res.conflicts.length) ed.error = tr('editor.conflict', { count: res.conflicts.length });
        else { ed.note = tr(adopt ? 'migrate.adopted' : 'migrate.keptDone'); ctx.setStatus('ok', ed.note); }
        ctx.render();
      });
    }).catch(function (e) {
      ed.saving = false;
      return ctx.refreshCard(rec.id).then(function () {
        ed.error = S.errorMessage(e);
        ctx.render();
      });
    });
  }

  function renderPhasePanel(ctx, rec, src) {
    var cfg = ctx.state.config, ed = view.editor;
    var parts = [];
    if (src === 'phase') {
      parts.push(h('p', { class: 'wm-note wm-note-info' }, tr('editor.phaseInfo')));
      parts.push(stageList(cfg, rec));
      var rows = phaseRows(cfg, rec);
      parts.push(rows.length ? allocTable(cfg, rows, null, 'wm-calc-table') : h('p', { class: 'wm-empty' }, tr('editor.nothing')));
      return parts;
    }
    var legacy = legacyRows(cfg, rec);
    var calc = phaseRows(cfg, rec);
    var byPid = {};
    calc.forEach(function (r) { byPid[r.p.id] = r; });
    var legacyByPid = {};
    legacy.forEach(function (r) { legacyByPid[r.p.id] = r; });
    var same = legacy.every(function (r) { var c = byPid[r.p.id]; return Object.keys(r.alloc).concat(c ? Object.keys(c.alloc) : []).every(function (fid) {
      return M.toCents(r.alloc[fid] || 0) === M.toCents((c && c.alloc[fid]) || 0);
    }); });
    parts.push(h('div', { class: 'wm-note ' + (src === 'migrate' ? 'wm-note-warn' : 'wm-note-info'), role: src === 'migrate' ? 'alert' : null }, [
      h('p', null, h('strong', null, src === 'migrate' ? '⚠ ' + tr('migrate.title') : tr('migrate.keptTitle'))),
      h('p', null, tr(src === 'migrate' ? 'migrate.help' : 'migrate.keptHelp')),
      h('p', null, same ? tr('migrate.same') : tr('migrate.differs'))
    ]));
    parts.push(h('div', { class: 'wm-two-col' }, [
      h('div', null, [h('h3', null, tr('migrate.legacyTitle')), allocTable(cfg, legacy, byPid, 'wm-calc-table')]),
      h('div', null, [h('h3', null, tr('migrate.calcTitle')), allocTable(cfg, calc, legacyByPid, 'wm-calc-table'), stageList(cfg, rec)])
    ]));
    if (ctx.state.canWrite) {
      parts.push(h('div', { class: 'wm-pick-actions wm-migrate-actions' }, [
        h('button', { type: 'button', class: 'wm-btn wm-btn-primary', disabled: ed.saving, 'data-focus-key': 'mig-adopt',
          title: tr('migrate.adoptHelp'), onclick: function () { migrate(ctx, rec, true); } }, tr('migrate.adopt')),
        src === 'migrate' ? h('button', { type: 'button', class: 'wm-btn', disabled: ed.saving, 'data-focus-key': 'mig-keep',
          title: tr('migrate.keepHelp'), onclick: function () { migrate(ctx, rec, false); } }, tr('migrate.keep')) : null
      ]));
    }
    return parts;
  }

  function renderEditor(ctx) {
    var ed = view.editor, cfg = ctx.state.config;
    var rec = findRec(ctx, ed.cardId);
    if (!rec) { view.editor = null; ctx.busy(false); return null; }
    var src = B.allocSource(cfg, rec.data);
    if (src === 'phase' || (src !== 'legacy' && !ed.legacy)) return renderPhaseEditor(ctx, rec, src);
    var labelled = rec.phases;
    var head = h('thead', null, h('tr', null, [h('th', { scope: 'col', class: 'wm-col-person' }, tr('col.person')),
      h('th', { scope: 'col', class: 'wm-num-col' }, tr('col.remaining'))]
      .concat(ed.cols.map(function (fid) {
        var gone = labelled.indexOf(fid) < 0;
        return h('th', { scope: 'col', class: gone ? 'wm-th-warn' : '' }, [
          phaseName(cfg, fid),
          gone ? h('div', { class: 'wm-th-sub' }, '⚠ ' + tr('editor.noLabel')) : null
        ]);
      }))
      .concat([h('th', { scope: 'col', class: 'wm-num-col' }, tr('col.allocated')), h('th', { scope: 'col', class: 'wm-num-col' }, tr('plan.unallocated')),
        h('th', { scope: 'col' }, tr('col.status')), h('th', { scope: 'col' }, tr('editor.actions'))])));

    var rows = ed.rows.map(function (row, ri) {
      var st = row.st;
      var parsed = parseRow(row);
      var sum = parsed.sum !== undefined ? parsed.sum : 0;
      var rest = M.fromCents(M.toCents(st.remaining) - M.toCents(sum));
      var inputs = ed.cols.map(function (fid, ci) {
        var applicable = labelled.indexOf(fid) >= 0;
        var has = M.has(row.draft, fid) && row.draft[fid] !== '';
        var p = has ? M.parseHours(row.draft[fid]) : { ok: true };
        var invalid = !p.ok || p.v === M.NA;
        if (!applicable && !has) return h('td', { class: 'wm-cell wm-cell-disabled' }, '–');
        return h('td', { class: 'wm-cell' + (invalid ? ' wm-cell-invalid' : '') + (!applicable ? ' wm-cell-missing' : '') }, h('input', {
          type: 'text', inputmode: 'decimal', autocomplete: 'off', class: 'wm-num',
          value: row.draft[fid] || '',
          placeholder: row.clear ? '' : '–',
          disabled: ed.saving || row.clear,
          'aria-label': tr('editor.cellLabel', { person: row.p.n, phase: phaseName(cfg, fid) }),
          'aria-invalid': invalid ? 'true' : null,
          'data-focus-key': 'ed:' + row.p.id + ':' + fid,
          'data-ed-pos': ri + ':' + ci,
          oninput: function (e) { row.draft[fid] = e.target.value; e.target.setAttribute('data-dirty', '1'); },
          onchange: function (e) { row.draft[fid] = e.target.value; e.target.removeAttribute('data-dirty'); setTimeout(ctx.render, 0); },
          onkeydown: function (e) {
            if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
              e.preventDefault();
              var cur = M.parseHours(e.target.value);
              var base = cur.ok && typeof cur.v === 'number' ? cur.v : 0;
              row.draft[fid] = M.formatHours(M.step(base, (e.shiftKey ? 1 : 0.25) * (e.key === 'ArrowUp' ? 1 : -1)), dec());
              ctx.render();
              return;
            }
            if (e.key === 'Enter') { e.preventDefault(); row.draft[fid] = e.target.value; ctx.render(); }
          }
        }));
      });
      var applicableCols = labelled.filter(function (fid) { return ed.cols.indexOf(fid) >= 0; });
      var actions = [];
      if (!row.clear && applicableCols.length > 1 && st.remaining > 0) {
        actions.push(h('button', {
          type: 'button', class: 'wm-btn wm-btn-small', disabled: ed.saving,
          title: tr('editor.splitHelp'),
          onclick: function () {
            var split = B.splitEqual(st.remaining, applicableCols);
            row.draft = {};
            Object.keys(split).forEach(function (fid) { row.draft[fid] = M.formatHours(split[fid], dec()); });
            ctx.render();
          }
        }, tr('editor.split')));
      }
      if (!row.clear && applicableCols.length && rest > 0) {
        var sel = h('select', {
          class: 'wm-select-small', disabled: ed.saving, 'aria-label': tr('editor.restTo', { person: row.p.n }),
          onchange: function (e) {
            var fid = e.target.value;
            if (!fid) return;
            var cur = M.parseHours(row.draft[fid] || '');
            var base = cur.ok && typeof cur.v === 'number' ? cur.v : 0;
            row.draft[fid] = M.formatHours(M.fromCents(M.toCents(base) + M.toCents(rest)), dec());
            ctx.render();
          }
        }, [h('option', { value: '', text: tr('editor.restToShort') })].concat(applicableCols.map(function (fid) {
          return h('option', { value: fid, text: phaseName(cfg, fid) });
        })));
        actions.push(sel);
      }
      if (st.status === 'changed' && !row.ack && !row.clear) {
        actions.push(h('button', {
          type: 'button', class: 'wm-btn wm-btn-small', disabled: ed.saving, title: tr('editor.ackHelp'),
          onclick: function () { row.ack = true; ctx.render(); }
        }, tr('editor.ack')));
      }
      if (st.type === 'manual') {
        actions.push(h('button', {
          type: 'button', class: 'wm-btn wm-btn-small' + (row.clear ? ' wm-btn-active' : ''), disabled: ed.saving,
          title: tr('editor.clearHelp'),
          onclick: function () { row.clear = !row.clear; ctx.render(); }
        }, row.clear ? tr('editor.undoClear') : tr('editor.clear')));
      }
      var notes = [];
      if (st.status === 'changed') notes.push(tr('editor.changedNote', { from: U.hours(st.basis), to: U.hours(st.remaining) }));
      if (st.incomplete) notes.push(tr('editor.incompleteNote'));
      if (st.type === 'auto') notes.push(tr('editor.autoNote'));
      if (row.ack) notes.push(tr('editor.ackNote'));
      if (row.clear) notes.push(tr('editor.clearNote'));
      return h('tr', { class: row.clear ? 'wm-row-cleared' : '' }, [
        h('th', { scope: 'row', class: 'wm-person' }, [row.p.n, notes.length ? h('div', { class: 'wm-row-note' }, notes.join(' ')) : null]),
        h('td', { class: 'wm-num-cell' }, U.hours(st.remaining, st.incomplete))
      ].concat(inputs).concat([
        h('td', { class: 'wm-num-cell' + (parsed.err === 'over' ? ' wm-text-error' : '') }, U.hours(sum)),
        h('td', { class: 'wm-num-cell' + (rest < 0 ? ' wm-text-error' : (rest > 0 ? ' wm-cell-unalloc' : '')) },
          rest < 0 ? tr('editor.overBy', { hours: U.hours(-rest) }) : U.hours(rest)),
        h('td', null, statusChip(st.status)),
        h('td', { class: 'wm-actions' }, actions)
      ]));
    });

    var labels = rec.labels.filter(function (l) { return B.labelPhases(cfg, [l]).length; }).map(function (l) { return l.name; });
    return h('div', { class: 'wm-overlay', role: 'presentation', onclick: function (e) { if (e.target === e.currentTarget && !ed.saving) closeEditor(ctx); } },
      h('div', { class: 'wm-editor', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'wm-editor-title',
        onkeydown: function (e) { if (e.key === 'Escape' && !ed.saving) { e.stopPropagation(); closeEditor(ctx); } } }, [
        h('div', { class: 'wm-panel-head' }, [
          h('h2', { id: 'wm-editor-title' }, [tr('editor.title') + ': ', ctx.cardLink(rec)]),
          h('button', { type: 'button', class: 'wm-icon-btn', 'aria-label': tr('action.close'), disabled: ed.saving, onclick: function () { closeEditor(ctx); } }, '×')
        ]),
        h('p', { class: 'wm-help' }, tr('editor.labels') + ': ' + (labels.length ? labels.join(', ') : tr('plan.noWorkLabel'))),
        h('p', { class: 'wm-help' }, tr('editor.help')),
        ed.legacy ? h('p', null, h('button', { type: 'button', class: 'wm-link-btn', disabled: ed.saving,
          onclick: function () { ed.legacy = false; ed.error = ''; ctx.render(); } }, tr('migrate.back'))) : null,
        !rec.phases.length ? h('p', { class: 'wm-note wm-note-warn' }, tr('editor.noLabels')) : null,
        ed.rows.length ? h('div', { class: 'wm-table-wrap' }, h('table', { class: 'wm-table wm-agg wm-editor-table' }, [head, h('tbody', null, rows)]))
          : h('p', { class: 'wm-empty' }, tr('editor.nothing')),
        ed.error ? h('p', { class: 'wm-note wm-note-error', role: 'alert' }, ed.error) : null,
        h('div', { class: 'wm-editor-footer' }, [
          h('button', { type: 'button', class: 'wm-btn wm-btn-primary', disabled: ed.saving || !ed.rows.length, onclick: function () { saveEditor(ctx); } },
            ed.saving ? tr('status.saving') : tr('action.save')),
          h('button', { type: 'button', class: 'wm-btn', disabled: ed.saving, onclick: function () { closeEditor(ctx); } }, tr('action.cancel'))
        ])
      ]));
  }

  function renderPhaseEditor(ctx, rec, src) {
    var ed = view.editor, cfg = ctx.state.config;
    var labels = rec.labels.filter(function (l) { return B.labelPhases(cfg, [l]).length; }).map(function (l) { return l.name; });
    var legacyEditor = null;
    if (src !== 'phase' && ctx.state.canWrite) {
      // While the legacy allocation is in use it can still be edited as before.
      legacyEditor = h('p', null, h('button', { type: 'button', class: 'wm-link-btn', disabled: ed.saving, 'data-focus-key': 'mig-edit',
        onclick: function () { ed.legacy = true; ed.note = ''; ctx.render(); } }, tr('migrate.editLegacy')));
    }
    return h('div', { class: 'wm-overlay', role: 'presentation', onclick: function (e) { if (e.target === e.currentTarget && !ed.saving) closeEditor(ctx); } },
      h('div', { class: 'wm-editor', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'wm-editor-title',
        onkeydown: function (e) { if (e.key === 'Escape' && !ed.saving) { e.stopPropagation(); closeEditor(ctx); } } }, [
        h('div', { class: 'wm-panel-head' }, [
          h('h2', { id: 'wm-editor-title' }, [tr(src === 'phase' ? 'editor.phaseTitle' : 'editor.title') + ': ', ctx.cardLink(rec)]),
          h('button', { type: 'button', class: 'wm-icon-btn', 'aria-label': tr('action.close'), disabled: ed.saving, onclick: function () { closeEditor(ctx); } }, '×')
        ]),
        h('p', { class: 'wm-help' }, [tr('editor.labels') + ': ' + (labels.length ? labels.join(', ') : tr('plan.noWorkLabel')), ' · ', sourceChip(src)]),
        renderPhasePanel(ctx, rec, src),
        legacyEditor,
        ed.note ? h('p', { class: 'wm-note wm-note-info', role: 'status' }, ed.note) : null,
        ed.error ? h('p', { class: 'wm-note wm-note-error', role: 'alert' }, ed.error) : null,
        h('div', { class: 'wm-editor-footer' }, [
          h('button', { type: 'button', class: 'wm-btn', disabled: ed.saving, onclick: function () { closeEditor(ctx); } }, tr('action.close'))
        ])
      ]));
  }

  /* ------------------------------------------------------------- render */

  function render(ctx) {
    var cfg = ctx.state.config;
    var f = getFilter(ctx);
    var plan = B.planning(cfg, ctx.state.recs, { filter: f });
    var exportBtn = h('button', {
      type: 'button', class: 'wm-btn', 'aria-expanded': view.exportOpen ? 'true' : 'false',
      onclick: function () { view.exportOpen = !view.exportOpen; ctx.render(); }
    }, tr('export.csv'));
    var issues = plan.issues;
    return [
      h('div', { class: 'wm-view-head' }, [
        h('div', null, [h('h1', null, tr('board.planning')), h('p', { class: 'wm-help' }, tr('plan.intro'))]),
        exportBtn
      ]),
      view.exportOpen ? U.exportPanel('capacity-planning-' + U.dateStamp() + '.csv',
        WM.csv.planningCsv(cfg, plan, U.csvLabels(), WM.i18n.current),
        function () { view.exportOpen = false; ctx.render(); }) : null,
      renderFilters(ctx, cfg, f),
      !M.phases(cfg).length ? h('p', { class: 'wm-note wm-note-warn' }, tr('plan.noPhases')) : null,
      issues ? h('p', { class: 'wm-note wm-note-warn' }, '⚠ ' + tr('plan.issues', { count: issues })) : null,
      plan.migrate ? h('p', { class: 'wm-note wm-note-warn' }, '⚠ ' + tr('plan.migrateNote', { count: plan.migrate })) : null,
      renderPlanned(ctx, cfg, plan),
      renderCapacity(ctx, cfg, plan),
      renderBalance(ctx, cfg, plan),
      renderTasks(ctx, cfg, plan),
      view.editor ? renderEditor(ctx) : null
    ];
  }

  WM.planningView = { render: render, _editorModel: editorModel, _parseRow: parseRow };
})(this);
