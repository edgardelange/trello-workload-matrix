/*
 * Board settings (modal). Admins only (a usability guard: Trello lets every
 * member with write access write shared Power-Up data).
 *
 * Removing a person, stage or subphase is a soft delete: the item is hidden
 * but kept, so estimates and allocations never lose their reference and the
 * item can be restored. Before saving, the impact of the change on existing
 * data is computed and shown.
 */
(function () {
  'use strict';
  var M = WM.model;
  var B = WM.board;
  var S = WM.store;
  var U = WM.ui;
  var h = U.h;
  var i18n = WM.i18n;
  var tr = i18n.t;

  var t = window.TrelloPowerUp.iframe();
  var rootEl = document.getElementById('wm-root');

  var state = {
    cfg: null, stored: null, baseRev: 0, isAdmin: false,
    board: null, recs: null, recsLoading: true,
    status: { kind: '', text: '' },
    dirty: false, confirm: null, removing: null, saving: false
  };

  function setStatus(kind, text) {
    state.status = { kind: kind, text: text };
    var el = document.getElementById('wm-status');
    if (el) { el.className = 'wm-status wm-status-' + kind; el.textContent = text; }
  }

  function change(fn) {
    fn();
    state.dirty = true;
    state.confirm = null;
    setStatus('', '');
    render();
  }

  /* ---------------------------------------------------------- entities */

  var KINDS = {
    people: { title: 'settings.people', help: 'settings.peopleHelp', add: 'settings.addPerson' },
    stages: { title: 'settings.stages', help: 'settings.stagesHelp', add: 'settings.addStage' },
    phases: { title: 'settings.phases', help: 'settings.phasesHelp', add: 'settings.addPhase' }
  };

  function requestRemove(kind, item) {
    var use = state.recs ? B.usage(kind, item.id, state.recs) : null;
    state.removing = { kind: kind, id: item.id, usage: use };
    render();
  }

  function labelMapping(cfg, f, disabled) {
    var labels = state.board ? state.board.labels : [];
    var auto = B.phaseLabels(cfg, { id: f.id, n: f.n, lb: [] }, labels).map(function (l) { return l.name; });
    var opts = labels.map(function (l) {
      return { value: l.id, label: l.name || tr('label.unnamed', { color: l.color || '' }), swatch: l.color || 'none' };
    });
    if (disabled) {
      var names = f.lb.length ? labels.filter(function (l) { return f.lb.indexOf(l.id) >= 0; }).map(function (l) { return l.name; }) : auto;
      return h('span', { class: 'wm-help' }, names.join(', ') || '–');
    }
    return h('div', { class: 'wm-label-map' }, [
      U.multiSelect({
        key: 'lb-' + f.id, label: tr('settings.labels'), options: opts, selected: f.lb, emptyText: tr('settings.auto'),
        onChange: function (v) { change(function () { f.lb = v; }); }
      }),
      !f.lb.length ? h('div', { class: 'wm-help' }, auto.length ? tr('settings.autoMatched', { labels: auto.join(', ') })
        : tr('settings.autoNone', { name: (cfg.lp ? cfg.lp + ' ' : '') + f.n })) : null
    ]);
  }

  function renderEntities(kind) {
    var cfg = state.cfg;
    var disabled = !state.isAdmin;
    var k = KINDS[kind];
    var items = cfg[kind].filter(function (e) { return !e.off; });
    var head = [h('th', null, tr('settings.name'))];
    if (kind === 'people') head.push(h('th', { class: 'wm-center' }, tr('settings.external')));
    if (kind === 'stages') head.push(h('th', { class: 'wm-center', title: tr('settings.milestoneHelp') }, tr('settings.milestone')));
    if (kind === 'phases') head.push(h('th', null, tr('settings.start')), h('th', null, tr('settings.end')), h('th', null, tr('settings.labels')));
    head.push(h('th', { class: 'wm-actions' }, ''));

    var rows = items.map(function (e, i) {
      var cells = [h('td', { class: 'wm-name-cell' }, h('input', {
        type: 'text', class: 'wm-input', value: e.n, maxlength: 60, disabled: disabled,
        'aria-label': tr('settings.name') + ' ' + (i + 1), 'data-focus-key': kind + ':n:' + e.id,
        oninput: function (ev) { e.n = ev.target.value; state.dirty = true; },
        onchange: function (ev) { change(function () { e.n = M.sanitizeName(ev.target.value) || e.n; }); }
      }))];
      if (kind === 'people') {
        cells.push(h('td', { class: 'wm-center' }, h('input', {
          type: 'checkbox', checked: !!e.x, disabled: disabled, 'aria-label': tr('settings.externalFor', { name: e.n }),
          'data-focus-key': kind + ':x:' + e.id,
          onchange: function (ev) { change(function () { e.x = ev.target.checked ? 1 : 0; }); }
        })));
      }
      if (kind === 'stages') {
        cells.push(h('td', { class: 'wm-center' }, h('input', {
          type: 'checkbox', checked: !!e.ms, disabled: disabled, 'aria-label': tr('settings.milestoneFor', { name: e.n }),
          title: tr('settings.milestoneHelp'), 'data-focus-key': kind + ':ms:' + e.id,
          onchange: function (ev) { change(function () { if (ev.target.checked) e.ms = 1; else delete e.ms; }); }
        })));
      }
      if (kind === 'phases') {
        ['a', 'b'].forEach(function (fld) {
          var bad = fld === 'b' && e.a && e.b && e.b < e.a;
          cells.push(h('td', null, h('input', {
            type: 'date', class: 'wm-input wm-date' + (bad ? ' wm-input-invalid' : ''), value: e[fld], disabled: disabled,
            'aria-label': tr(fld === 'a' ? 'settings.startFor' : 'settings.endFor', { name: e.n }),
            'data-focus-key': kind + ':' + fld + ':' + e.id,
            onchange: function (ev) { change(function () { e[fld] = ev.target.value || ''; }); }
          })));
        });
        cells.push(h('td', null, labelMapping(cfg, e, disabled)));
      }
      cells.push(h('td', { class: 'wm-actions' }, disabled ? null : [
        h('button', { type: 'button', class: 'wm-icon-btn', disabled: i === 0, 'aria-label': tr('settings.moveUp', { name: e.n }), 'data-focus-key': kind + ':up:' + e.id,
          onclick: function () { change(function () { M.moveEntity(cfg, kind, e.id, -1); }); } }, '↑'),
        h('button', { type: 'button', class: 'wm-icon-btn', disabled: i === items.length - 1, 'aria-label': tr('settings.moveDown', { name: e.n }), 'data-focus-key': kind + ':down:' + e.id,
          onclick: function () { change(function () { M.moveEntity(cfg, kind, e.id, 1); }); } }, '↓'),
        h('button', { type: 'button', class: 'wm-icon-btn wm-btn-danger', 'aria-label': tr('settings.remove', { name: e.n }),
          onclick: function () { requestRemove(kind, e); } }, '×')
      ]));
      return h('tr', null, cells);
    });

    var removing = state.removing && state.removing.kind === kind ? renderRemoveConfirm() : null;
    var addInput = h('input', { type: 'text', class: 'wm-input', maxlength: 60, placeholder: tr(k.add), 'aria-label': tr(k.add), 'data-focus-key': kind + ':add' });
    function add() {
      var name = M.sanitizeName(addInput.value);
      if (!name) return;
      change(function () { M.addEntity(cfg, kind, name); });
    }
    addInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); add(); } });

    return h('section', { class: 'wm-section' }, [
      h('h2', null, tr(k.title)),
      h('p', { class: 'wm-help' }, tr(k.help)),
      items.length ? h('table', { class: 'wm-edit-table' }, [h('thead', null, h('tr', null, head)), h('tbody', null, rows)])
        : h('p', { class: 'wm-empty' }, tr('settings.none')),
      removing,
      disabled ? null : h('div', { class: 'wm-add-row' }, [addInput, h('button', { type: 'button', class: 'wm-btn', onclick: add }, tr('action.add'))])
    ]);
  }

  function renderRemoveConfirm() {
    var r = state.removing;
    var item = M.byId(state.cfg[r.kind], r.id);
    var msg;
    if (!state.recs) msg = tr('settings.removeUnknownUsage');
    else if (r.usage.values) msg = tr('settings.removeUsage.' + r.kind, { values: r.usage.values, cards: r.usage.cards });
    else msg = tr('settings.removeNoUsage');
    return h('div', { class: 'wm-note wm-note-warn wm-confirm', role: 'alertdialog', 'aria-label': tr('settings.removeTitle', { name: item.n }) }, [
      h('p', null, h('strong', null, tr('settings.removeTitle', { name: item.n }))),
      h('p', null, msg),
      h('p', { class: 'wm-help' }, tr('settings.removeKeeps')),
      h('div', { class: 'wm-pick-actions' }, [
        h('button', { type: 'button', class: 'wm-btn wm-btn-confirm', onclick: function () {
          change(function () { item.off = 1; state.removing = null; });
        } }, tr('settings.removeConfirm')),
        h('button', { type: 'button', class: 'wm-btn', onclick: function () { state.removing = null; render(); } }, tr('action.cancel'))
      ])
    ]);
  }

  function renderRemoved() {
    var cfg = state.cfg;
    var list = [];
    ['people', 'stages', 'phases'].forEach(function (kind) {
      cfg[kind].forEach(function (e) { if (e.off) list.push({ kind: kind, e: e }); });
    });
    if (!list.length) return null;
    return h('section', { class: 'wm-section' }, [
      h('h2', null, tr('settings.removed')),
      h('p', { class: 'wm-help' }, tr('settings.removedHelp')),
      h('ul', { class: 'wm-plain-list' }, list.map(function (x) {
        return h('li', null, [
          h('span', null, x.e.n + ' '),
          h('span', { class: 'wm-help' }, '(' + tr('settings.kind.' + x.kind) + ') '),
          state.isAdmin ? h('button', { type: 'button', class: 'wm-link-btn', onclick: function () { change(function () { delete x.e.off; }); } }, tr('settings.restore')) : null
        ]);
      }))
    ]);
  }

  /* ----------------------------------------------------- other settings */

  function renderPlanning() {
    var cfg = state.cfg, disabled = !state.isAdmin;
    return h('section', { class: 'wm-section' }, [
      h('h2', null, tr('settings.planning')),
      h('label', { class: 'wm-field' }, [
        h('span', { class: 'wm-label' }, tr('settings.hpd')),
        h('input', { type: 'text', inputmode: 'decimal', class: 'wm-input wm-input-short', value: M.formatHours(cfg.hpd, i18n.current === 'en' ? '.' : ','),
          disabled: disabled, 'data-focus-key': 'hpd',
          onchange: function (e) {
            var p = M.parseHours(e.target.value);
            if (p.ok && typeof p.v === 'number' && p.v > 0 && p.v <= 24) change(function () { cfg.hpd = p.v; });
            else { setStatus('error', tr('settings.hpdInvalid')); e.target.value = M.formatHours(cfg.hpd, i18n.current === 'en' ? '.' : ','); }
          } }),
        h('span', { class: 'wm-help' }, tr('settings.hpdHelp'))
      ]),
      h('label', { class: 'wm-field wm-toggle' }, [
        h('input', { type: 'checkbox', checked: !!cfg.xc, disabled: disabled, 'data-focus-key': 'xc',
          onchange: function (e) { change(function () { cfg.xc = e.target.checked ? 1 : 0; }); } }),
        ' ' + tr('settings.xc')
      ]),
      h('label', { class: 'wm-field' }, [
        h('span', { class: 'wm-label' }, tr('settings.lp')),
        h('input', { type: 'text', class: 'wm-input wm-input-short', value: cfg.lp, maxlength: 60, disabled: disabled, 'data-focus-key': 'lp',
          onchange: function (e) { change(function () { cfg.lp = M.sanitizeName(e.target.value); }); } }),
        h('span', { class: 'wm-help' }, tr('settings.lpHelp'))
      ])
    ]);
  }

  function sourceSelect(key, src, options) {
    var cfg = state.cfg, disabled = !state.isAdmin;
    var fields = (state.board ? state.board.customFields : []).filter(function (f) { return ['list', 'text'].indexOf(f.type) >= 0; });
    var sel = h('select', { disabled: disabled, 'data-focus-key': key + ':src', 'aria-label': tr('settings.' + key),
      onchange: function (e) { change(function () { cfg[key].src = e.target.value; }); } },
      options.map(function (o) { return h('option', { value: o, text: tr('settings.src.' + o) }); }));
    sel.value = src.src;
    var cf = null;
    if (src.src === 'field') {
      cf = h('select', { disabled: disabled, 'data-focus-key': key + ':cf', 'aria-label': tr('settings.customField'),
        onchange: function (e) { change(function () { cfg[key].cf = e.target.value; }); } },
        [h('option', { value: '', text: tr('settings.chooseField') })].concat(fields.map(function (f) { return h('option', { value: f.id, text: f.name }); })));
      cf.value = src.cf;
    }
    return h('div', { class: 'wm-field' }, [
      h('span', { class: 'wm-label' }, tr('settings.' + key)),
      h('div', { class: 'wm-inline-field' }, [sel, cf]),
      src.src === 'field' && !fields.length ? h('p', { class: 'wm-help' }, tr('settings.noFields')) : null
    ]);
  }

  function renderSources() {
    var cfg = state.cfg;
    return h('section', { class: 'wm-section' }, [
      h('h2', null, tr('settings.sources')),
      h('p', { class: 'wm-help' }, tr('settings.sourcesHelp')),
      sourceSelect('resp', cfg.resp, ['members', 'field']),
      sourceSelect('del', cfg.del, ['labels', 'field'])
    ]);
  }

  function renderScope() {
    var cfg = state.cfg, disabled = !state.isAdmin;
    var lists = state.board ? state.board.lists : [];
    var mode = cfg.lists.length ? 'lists' : 'all';
    return h('section', { class: 'wm-section' }, [
      h('h2', null, tr('settings.scope')),
      h('p', { class: 'wm-help' }, tr('settings.scopeHelp')),
      lists.length ? U.multiSelect({
        key: 'scope-lists', label: tr('settings.scopeLists'),
        options: lists.map(function (l) { return { value: l.id, label: l.name }; }),
        selected: cfg.lists,
        onChange: function (v) { if (!disabled) change(function () { cfg.lists = v; }); }
      }) : null,
      h('p', { class: 'wm-help' }, mode === 'all' ? tr('settings.scopeAll') : tr('settings.scopeSome', { count: cfg.lists.length }))
    ]);
  }

  function renderLanguage() {
    var cfg = state.cfg;
    var sel = h('select', { disabled: !state.isAdmin, 'data-focus-key': 'lang', 'aria-label': tr('settings.language'),
      onchange: function (e) { change(function () { cfg.lang = e.target.value; i18n.setLanguage(cfg.lang); }); } },
      i18n.languages().map(function (l) { return h('option', { value: l.code, text: l.name }); }));
    sel.value = cfg.lang;
    return h('section', { class: 'wm-section' }, [h('h2', null, tr('settings.language')), sel]);
  }

  /* ---------------------------------------------------------------- save */

  function validate() {
    var cfg = state.cfg;
    var errs = [];
    ['people', 'stages', 'phases'].forEach(function (kind) {
      var seen = {};
      cfg[kind].forEach(function (e) {
        e.n = M.sanitizeName(e.n);
        if (!e.n) errs.push(tr('settings.errEmptyName'));
        if (!e.off) {
          var key = e.n.toLowerCase();
          if (seen[key]) errs.push(tr('settings.errDuplicate', { name: e.n }));
          seen[key] = true;
        }
      });
    });
    cfg.phases.forEach(function (f) {
      if (f.a && f.b && f.b < f.a) errs.push(tr('settings.errDates', { name: f.n }));
    });
    return errs;
  }

  function save(force) {
    var errs = validate();
    if (errs.length) { setStatus('error', errs[0]); return; }
    var next = M.normalizeConfig(M.clone(state.cfg));
    if (!force && state.recs) {
      var impact = B.configImpact(state.stored, next, state.recs);
      if (impact.estimates || impact.allocations || impact.labelLost || impact.mappings) {
        state.confirm = impact;
        render();
        return;
      }
    }
    state.confirm = null;
    state.saving = true;
    setStatus('saving', tr('status.saving'));
    render();
    S.saveConfig(t, next, state.baseRev).then(function (saved) {
      state.stored = saved;
      state.cfg = M.clone(saved);
      state.baseRev = saved.rev;
      state.dirty = false;
      state.saving = false;
      i18n.setLanguage(saved.lang);
      setStatus('ok', tr('settings.saved'));
      render();
    }).catch(function (err) {
      state.saving = false;
      setStatus('error', err && err.code === 'conflict' ? tr('settings.conflict') : S.errorMessage(err));
      render();
    });
  }

  function renderConfirm() {
    var c = state.confirm;
    var lines = [];
    if (c.estimates) lines.push(tr('impact.estimates', { count: c.estimates }));
    if (c.allocations) lines.push(tr('impact.allocations', { count: c.allocations }));
    if (c.labelLost) lines.push(tr('impact.labelLost', { count: c.labelLost }));
    if (c.mappings) lines.push(tr('impact.mappings', { count: c.mappings }));
    return h('div', { class: 'wm-note wm-note-warn wm-confirm', role: 'alertdialog', 'aria-label': tr('impact.title') }, [
      h('p', null, h('strong', null, tr('impact.title', { cards: c.cards }))),
      h('ul', null, lines.map(function (l) { return h('li', null, l); })),
      h('p', { class: 'wm-help' }, tr('impact.keeps')),
      h('div', { class: 'wm-pick-actions' }, [
        h('button', { type: 'button', class: 'wm-btn wm-btn-confirm', onclick: function () { save(true); } }, tr('impact.saveAnyway')),
        h('button', { type: 'button', class: 'wm-btn', onclick: function () { state.confirm = null; render(); } }, tr('action.cancel'))
      ])
    ]);
  }

  function render() {
    if (!state.cfg) return;
    U.rerender(rootEl, function () {
      var size = M.size(M.normalizeConfig(M.clone(state.cfg)) || {});
      var over = size > M.SAFE_LIMIT;
      return h('div', { class: 'wm-settings' }, [
        h('div', { class: 'wm-settings-main' }, [
          !state.isAdmin ? h('p', { class: 'wm-note' }, tr('settings.adminOnly')) : null,
          state.recsLoading ? h('p', { class: 'wm-help' }, tr('settings.scanning')) : null,
          renderEntities('people'),
          renderEntities('stages'),
          renderEntities('phases'),
          renderPlanning(),
          renderSources(),
          renderScope(),
          renderLanguage(),
          renderRemoved()
        ]),
        h('div', { class: 'wm-settings-footer' }, [
          state.confirm ? renderConfirm() : null,
          h('div', { class: 'wm-footer-row' }, [
            h('button', { type: 'button', class: 'wm-btn wm-btn-primary', disabled: !state.isAdmin || state.saving || over, onclick: function () { save(false); } }, tr('action.save')),
            h('span', { class: 'wm-size' + (over ? ' wm-size-over' : '') }, tr('settings.size', { size: size, limit: M.STORAGE_LIMIT })),
            h('div', { id: 'wm-status', class: 'wm-status wm-status-' + state.status.kind, role: 'status', 'aria-live': 'polite' }, state.status.text)
          ])
        ])
      ]);
    });
  }

  /* --------------------------------------------------------------- start */

  Promise.all([S.loadConfig(t), S.isBoardAdmin(t)]).then(function (res) {
    state.stored = res[0].config;
    state.cfg = M.clone(res[0].config);
    state.baseRev = res[0].stored ? res[0].config.rev : 0;
    state.isAdmin = res[1];
    i18n.setLanguage(state.cfg.lang);
    render();
    // Load the board (labels, lists, custom fields, card data) for label
    // mapping and to warn about data affected by configuration changes.
    return S.loadBoard(t).then(function (b) {
      state.board = b;
      var ctx = { lists: b.lists, customFields: b.customFields };
      state.recs = b.cards.map(function (it) { return B.cardRecord(state.stored, it.card, it.data, ctx); });
      state.recsLoading = false;
      render();
    }, function () {
      state.recsLoading = false;
      setStatus('error', tr('settings.scanFailed'));
      render();
    });
  }).catch(function () {
    U.rerender(rootEl, function () { return h('p', { class: 'wm-error' }, tr('error.load')); });
  });
})();
