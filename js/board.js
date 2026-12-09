/*
 * Board-level window (fullscreen modal opened from the board buttons) with
 * two separate views: Workload Overview and Capacity Planning.
 *
 * Data: all visible (non-archived) cards of the board via t.cards(), and the
 * workload data of each card via t.get(<cardId>, 'shared', 'wmd'). No REST
 * API token is needed.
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
  var boardId = (t.getContext() || {}).board || 'local';

  var tabArg = null;
  try { tabArg = t.arg('tab'); } catch (e) { tabArg = null; }

  var state = {
    tab: tabArg === 'planning' ? 'planning' : (tabArg === 'overview' ? 'overview' : U.getPref('tab', 'overview')),
    config: null,
    configStored: false,
    board: null,          // result of store.loadBoard
    recs: [],
    loading: true,
    progress: [0, 0],
    canWrite: false,
    status: { kind: '', text: '' },
    busy: 0,              // > 0 while an editor is open: postpone automatic reloads
    stale: false,
    error: null
  };

  function setStatus(kind, text) {
    state.status = { kind: kind, text: text };
    var el = document.getElementById('wm-board-status');
    if (el) { el.className = 'wm-status wm-status-' + kind; el.textContent = text; }
  }

  function buildRecs() {
    var cfg = state.config, b = state.board;
    if (!cfg || !b) { state.recs = []; return; }
    var ctx = { lists: b.lists, customFields: b.customFields };
    state.recs = b.cards
      .filter(function (it) { return M.cardEnabled(cfg, it.card.idList); })
      .map(function (it) {
        var rec = B.cardRecord(cfg, it.card, it.data, ctx);
        rec.loadError = !!it.error;
        return rec;
      });
  }

  function loadAll() {
    state.loading = true;
    state.progress = [0, 0];
    render();
    return S.loadConfig(t).then(function (res) {
      state.config = res.config;
      state.configStored = res.stored;
      i18n.setLanguage(res.config.lang);
      return S.loadBoard(t, function (done, total) {
        state.progress = [done, total];
        var el = document.getElementById('wm-progress');
        if (el) el.textContent = tr('board.loadingCards', { done: done, total: total });
      });
    }).then(function (b) {
      state.board = b;
      state.loading = false;
      state.stale = false;
      state.error = null;
      buildRecs();
      if (b.failed) setStatus('error', tr('board.loadFailedCards', { count: b.failed }));
      render();
    }).catch(function () {
      state.loading = false;
      state.error = tr('error.load');
      render();
    });
  }

  /* Re-read one card after writing to it (cheaper than reloading the board). */
  function refreshCard(cardId, data) {
    var it = state.board && state.board.cards.filter(function (x) { return x.card.id === cardId; })[0];
    if (!it) return Promise.resolve();
    var p = data ? Promise.resolve(data) : S.loadCard(t, cardId);
    return p.then(function (d) { it.data = d; it.error = false; buildRecs(); });
  }

  function refreshConfig(cfg) {
    var p = cfg ? Promise.resolve({ config: cfg, stored: true }) : S.loadConfig(t);
    return p.then(function (res) {
      state.config = res.config;
      state.configStored = res.stored;
      buildRecs();
    });
  }

  var ctx = {
    t: t,
    state: state,
    boardId: boardId,
    render: function () { render(); },
    setStatus: setStatus,
    refreshCard: refreshCard,
    refreshConfig: refreshConfig,
    reload: loadAll,
    // Our own writes also trigger t.render; ignore those for a few seconds (the view is already up to date).
    markWrite: function () { state.ignoreUntil = Date.now() + 4000; },
    busy: function (on) {
      state.busy = Math.max(0, state.busy + (on ? 1 : -1));
      if (!state.busy && state.stale) loadAll();
    },
    showCard: function (rec) {
      return function (e) {
        if (e && (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1)) return;
        if (e) e.preventDefault();
        Promise.resolve(t.showCard(rec.id)).catch(function () { window.open(rec.url, '_blank', 'noopener'); });
      };
    },
    cardLink: function (rec) {
      return h('a', {
        href: rec.url, target: '_blank', rel: 'noopener noreferrer', class: 'wm-card-link',
        onclick: ctx.showCard(rec)
      }, rec.name || tr('card.unnamed'));
    }
  };

  function renderTabs() {
    function tab(id, label) {
      var sel = state.tab === id;
      return h('button', {
        type: 'button', role: 'tab', id: 'tab-' + id,
        class: 'wm-tab' + (sel ? ' wm-tab-active' : ''),
        'aria-selected': sel ? 'true' : 'false',
        'aria-controls': 'wm-panel',
        'data-focus-key': 'tab-' + id,
        onclick: function () {
          if (state.tab === id) return;
          state.tab = id;
          U.setPref('tab', id);
          render();
        }
      }, label);
    }
    return h('header', { class: 'wm-board-header' }, [
      h('div', { class: 'wm-tabs', role: 'tablist', 'aria-label': tr('app.name') }, [
        tab('overview', tr('board.overview')),
        tab('planning', tr('board.planning'))
      ]),
      h('div', { class: 'wm-board-meta' }, [
        state.loading ? h('span', { id: 'wm-progress', class: 'wm-help' }, tr('board.loading'))
          : h('span', { class: 'wm-help' }, tr('board.cardCount', { count: state.recs.length })),
        state.stale ? h('span', { class: 'wm-warn-chip' }, tr('board.stale')) : null,
        h('button', { type: 'button', class: 'wm-btn wm-btn-small', disabled: state.loading, onclick: loadAll }, tr('action.refresh')),
        h('span', { id: 'wm-board-status', class: 'wm-status wm-status-' + state.status.kind, role: 'status', 'aria-live': 'polite' }, state.status.text)
      ])
    ]);
  }

  function render() {
    U.rerender(rootEl, function () {
      var body;
      if (state.error) body = h('p', { class: 'wm-error' }, state.error);
      else if (state.loading && !state.board) body = h('p', { class: 'wm-loading' }, tr('status.loading'));
      else if (state.tab === 'planning') body = WM.planningView.render(ctx);
      else body = WM.overviewView.render(ctx);
      return [
        renderTabs(),
        h('main', { id: 'wm-panel', class: 'wm-board-main', role: 'tabpanel', 'aria-labelledby': 'tab-' + state.tab }, body)
      ];
    });
  }

  /* Trello calls this when board data may have changed. Reload, but not in the middle of an edit. */
  var renderTimer = null;
  var first = true;
  t.render(function () {
    if (first) { first = false; return; }
    clearTimeout(renderTimer);
    renderTimer = setTimeout(function () {
      if (state.loading) return;
      if (Date.now() < (state.ignoreUntil || 0)) return;
      if (state.busy) { state.stale = true; render(); return; }
      loadAll();
    }, 1500);
  });

  state.canWrite = S.canWriteBoard(t);
  loadAll();
})();
