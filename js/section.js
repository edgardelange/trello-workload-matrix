/*
 * Workload Matrix on the back of a card (card-back-section iframe):
 * people × development stages, estimated remaining person-hours.
 *
 * Deliberately contains no subphases, scheduling or capacity – those live
 * only in the board-level Capacity Planning view.
 */
(function () {
  'use strict';
  var M = WM.model;
  var S = WM.store;
  var U = WM.ui;
  var h = U.h;
  var i18n = WM.i18n;
  var tr = i18n.t;

  var t = window.TrelloPowerUp.iframe();
  var rootEl = document.getElementById('wm-root');

  /*
   * Trello reloads this iframe after every change to the card's Power-Up data,
   * which would interrupt typing. Edits are therefore collected while the user
   * works in the matrix and written when focus leaves it, after a short idle
   * period, or when the page is hidden. Unsaved edits survive a reload via
   * sessionStorage.
   */
  var IDLE_SAVE = 3500;
  var LEAVE_SAVE = 150;
  var PENDING_MAX_AGE = 30000;

  var cardId = (t.getContext() || {}).card;
  var state = {
    config: null, stored: null, card: null, canWrite: false,
    pending: [], inflight: [], timer: null,
    status: { kind: '', text: '' },
    invalid: {}         // focus-key -> error code
  };

  function dec() { return i18n.current === 'en' ? '.' : ','; }

  /* -------------------------------------------------------------- saving */

  function rememberPending() {
    var ops = state.inflight.concat(state.pending);
    U.setSession('pending.' + cardId, ops.length ? { ts: Date.now(), ops: ops } : null);
  }

  function queue(op) {
    // Replace an earlier unsaved edit of the same cell, keeping the value the user originally saw.
    var prev = state.pending.filter(function (x) { return x.k === op.k && x.p === op.p && x.s === op.s; })[0];
    if (prev) {
      op.o = prev.o;
      state.pending = state.pending.filter(function (x) { return x !== prev; });
    }
    state.pending.push(op);
    state.card = M.applyOp(state.card, op);
    rememberPending();
    setStatus('pending', tr('status.pending'));
    scheduleFlush(IDLE_SAVE);
  }

  function scheduleFlush(ms) {
    clearTimeout(state.timer);
    if (state.pending.length) state.timer = setTimeout(flush, ms);
  }

  function flush() {
    clearTimeout(state.timer);
    if (state.inflight.length || !state.pending.length) return;
    state.inflight = state.pending;
    state.pending = [];
    rememberPending();
    setStatus('saving', tr('status.saving'));
    S.commitCardOps(t, state.inflight).then(function (res) {
      state.stored = res.card;
      if (res.conflicts.length) setStatus('error', tr('status.conflictCells', { count: res.conflicts.length }));
      else setStatus('ok', tr('status.saved'));
    }).catch(function (err) {
      setStatus('error', S.errorMessage(err));
    }).then(function () {
      state.inflight = [];
      rememberPending();
      return reload();
    }).then(function () {
      if (state.pending.length) scheduleFlush(IDLE_SAVE);
    });
  }

  function setStatus(kind, text) {
    state.status = { kind: kind, text: text };
    var el = document.getElementById('wm-status');
    if (el) {
      el.className = 'wm-status wm-status-' + kind;
      el.textContent = text;
    }
  }

  /* ------------------------------------------------------------- loading */

  function reload() {
    return Promise.all([S.loadConfig(t), S.loadCard(t)]).then(function (res) {
      state.config = res[0].config;
      state.stored = res[1];
      i18n.setLanguage(state.config.lang);
      state.card = state.inflight.concat(state.pending).reduce(M.applyOp, state.stored);
      render();
    });
  }

  function replayPending() {
    var saved = U.getSession('pending.' + cardId);
    U.setSession('pending.' + cardId, null);
    if (!saved || !Array.isArray(saved.ops) || Date.now() - saved.ts > PENDING_MAX_AGE) return;
    if (!state.canWrite) return;
    saved.ops.forEach(function (op) { if (op && op.k === 'e') queue(op); });
    if (state.pending.length) { render(); scheduleFlush(LEAVE_SAVE); }
  }

  /* --------------------------------------------------------------- input */

  function displayValue(v) {
    if (v === null) return '';
    if (v === M.NA) return tr('value.na');
    return M.formatHours(v, dec());
  }

  function cellKey(pid, sid) { return 'c:' + pid + ':' + sid; }

  /* Commit the text of an input. Returns false if it is invalid. */
  function commitInput(input) {
    if (input.getAttribute('data-dirty') !== '1') return true;
    var pid = input.getAttribute('data-p');
    var sid = input.getAttribute('data-s');
    var key = cellKey(pid, sid);
    var parsed = M.parseHours(input.value);
    if (!parsed.ok) {
      state.invalid[key] = parsed.err;
      input.setAttribute('aria-invalid', 'true');
      input.parentNode.classList.add('wm-cell-invalid');
      setStatus('error', tr('input.' + parsed.err, { max: M.MAX_HOURS }));
      return false;
    }
    delete state.invalid[key];
    input.removeAttribute('data-dirty');
    var current = M.getCell(state.card, pid, sid);
    if (parsed.v !== current) {
      queue({ k: 'e', p: pid, s: sid, v: parsed.v, o: current });
      if (parsed.rounded) setStatus('pending', tr('input.rounded'));
    }
    renderSoon();
    return true;
  }

  function focusCell(r, c) {
    var el = rootEl.querySelector('[data-pos="' + r + ':' + c + '"]');
    if (el) { el.focus(); el.select(); }
  }

  function onKeyDown(e) {
    var input = e.target;
    var pos = input.getAttribute('data-pos').split(':');
    var r = +pos[0], c = +pos[1];
    var key = e.key;
    scheduleFlush(IDLE_SAVE);

    if (e.altKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
      e.preventDefault();
      if (!state.canWrite) return;
      var parsed = M.parseHours(input.value);
      var base = parsed.ok && typeof parsed.v === 'number' ? parsed.v : 0;
      var delta = (e.shiftKey ? 1 : 0.25) * (key === 'ArrowUp' ? 1 : -1);
      input.value = M.formatHours(M.step(base, delta), dec());
      input.setAttribute('data-dirty', '1');
      commitInput(input);
      return;
    }
    if (key === 'Escape') {
      if (input.getAttribute('data-dirty') === '1') {
        e.preventDefault();
        input.removeAttribute('data-dirty');
        delete state.invalid[cellKey(input.getAttribute('data-p'), input.getAttribute('data-s'))];
        render();
      }
      return;
    }
    var move = null;
    if (key === 'Enter') move = [e.shiftKey ? -1 : 1, 0];
    else if (key === 'ArrowDown') move = [1, 0];
    else if (key === 'ArrowUp') move = [-1, 0];
    else if (key === 'ArrowLeft' && input.selectionStart === 0 && input.selectionEnd === 0) move = [0, -1];
    else if (key === 'ArrowRight' && input.selectionStart === input.value.length && input.selectionEnd === input.value.length) move = [0, 1];
    else if (key === 'ArrowLeft' && input.selectionStart === 0 && input.selectionEnd === input.value.length) move = [0, -1];
    else if (key === 'ArrowRight' && input.selectionStart === 0 && input.selectionEnd === input.value.length) move = [0, 1];
    if (!move) return;
    e.preventDefault();
    if (!commitInput(input)) return;
    focusCell(r + move[0], c + move[1]);
  }

  /* ------------------------------------------------------------ rendering */

  function fmtTotal(v, partial, none) {
    if (none) return '–';
    return U.hours(v, partial);
  }

  function renderTable(cfg, card, sum) {
    var ps = M.people(cfg), ss = M.stages(cfg);
    var none = sum.status === 'none';
    var head = h('thead', null, h('tr', null, [
      h('th', { scope: 'col', class: 'wm-col-person' }, tr('col.person'))
    ].concat(ss.map(function (s) {
      return h('th', { scope: 'col', class: 'wm-col-stage' }, s.n);
    })).concat([h('th', { scope: 'col', class: 'wm-col-total' }, tr('col.total'))])));

    var body = h('tbody', null, ps.map(function (p, r) {
      var row = sum.rows[p.id];
      var cells = ss.map(function (s, c) {
        var v = M.getCell(card, p.id, s.id);
        var key = cellKey(p.id, s.id);
        var cls = 'wm-cell' +
          (v === null && sum.status === 'incomplete' ? ' wm-cell-missing' : '') +
          (v === M.NA ? ' wm-cell-na' : '') +
          (v === 0 ? ' wm-cell-zero' : '') +
          (state.invalid[key] ? ' wm-cell-invalid' : '');
        var label = tr('cell.label', { person: p.n, stage: s.n }) +
          (v === null ? ' – ' + tr('cell.missing') : '');
        return h('td', { class: cls }, h('input', {
          type: 'text',
          inputmode: 'decimal',
          autocomplete: 'off',
          spellcheck: 'false',
          class: 'wm-num',
          value: displayValue(v),
          placeholder: '',
          readonly: !state.canWrite,
          'aria-label': label,
          'aria-invalid': state.invalid[key] ? 'true' : null,
          'data-focus-key': key,
          'data-pos': r + ':' + c,
          'data-p': p.id,
          'data-s': s.id,
          onfocus: function (e) { var el = e.target; setTimeout(function () { if (document.activeElement === el) el.select(); }, 0); },
          oninput: function (e) { e.target.setAttribute('data-dirty', '1'); },
          onkeydown: onKeyDown,
          onchange: function (e) { commitInput(e.target); }
        }));
      });
      var fillBtn = state.canWrite && row.missing && !none ? h('button', {
        type: 'button',
        class: 'wm-row-action',
        title: tr('fill.row', { person: p.n }),
        'aria-label': tr('fill.row', { person: p.n }),
        onclick: function () { M.fillEmptyOps(cfg, state.card, p.id).forEach(queue); render(); scheduleFlush(LEAVE_SAVE); }
      }, '∅') : null;
      return h('tr', { class: 'wm-row' + (p.x ? ' wm-row-ext' : '') }, [
        h('th', { scope: 'row', class: 'wm-person' }, [
          h('span', { class: 'wm-person-name' }, p.n),
          p.x ? h('span', { class: 'wm-tag', title: tr('person.external') }, tr('person.extShort')) : null,
          fillBtn
        ])
      ].concat(cells).concat([
        h('td', { class: 'wm-total' + (row.missing && !none ? ' wm-total-partial' : '') },
          fmtTotal(row.sum, row.missing > 0, none || !row.filled))
      ]));
    }));

    var foot = h('tfoot', null, h('tr', null, [
      h('th', { scope: 'row', class: 'wm-person' }, tr('col.total'))
    ].concat(ss.map(function (s) {
      var col = sum.cols[s.id];
      return h('td', { class: 'wm-total' + (col.missing && !none ? ' wm-total-partial' : '') }, fmtTotal(col.sum, col.missing > 0, none));
    })).concat([
      h('td', { class: 'wm-total wm-grand' + (sum.missing && !none ? ' wm-total-partial' : '') }, fmtTotal(sum.total, sum.missing > 0, none))
    ])));

    var table = h('table', {
      class: 'wm-table wm-matrix',
      onfocusout: function (e) {
        var to = e.relatedTarget;
        if (!to || !table.contains(to)) scheduleFlush(LEAVE_SAVE);
      }
    }, [head, body, foot]);
    return h('div', { class: 'wm-table-wrap', 'data-keep-scroll': 'matrix' }, table);
  }

  /*
   * Fill every empty cell with 0 or 'na'. Acts immediately – there is no
   * two-step confirmation, because only empty cells change (numbers, explicit
   * zeros and n.v.t. are never overwritten). The edits are queued like typed
   * edits (so they survive an iframe reload) and written right away.
   *
   * Earlier bug: a two-click confirmation re-rendered on the first click,
   * which removed the focused button; the resulting blur event cancelled the
   * confirmation, so the second click never happened and nothing was saved.
   */
  function fillEmpty(cfg, value) {
    var ops = M.fillEmptyOps(cfg, state.card, null, value);
    if (!ops.length) return;
    ops.forEach(function (op) {
      delete state.invalid[cellKey(op.p, op.s)];
      queue(op);
    });
    render();
    flush();
    if (state.inflight.length) {
      setStatus('saving', tr(value === 0 ? 'fill.doneZero' : 'fill.doneNa', { count: ops.length }));
    }
  }

  function fillButton(cfg, value, label, help) {
    return h('button', {
      type: 'button',
      class: 'wm-btn wm-btn-mini',
      title: help,
      'data-focus-key': 'fill-' + value,
      onclick: function () { fillEmpty(cfg, value); }
    }, label);
  }

  function renderSummary(cfg, card, sum) {
    var parts = [];
    if (sum.status === 'none') {
      parts.push(h('span', { class: 'wm-summary-text' }, tr('summary.none')));
    } else {
      parts.push(h('span', { class: 'wm-summary-text' }, [
        tr('summary.internal') + ' ', h('strong', null, U.hours(sum.internal, sum.intMissing > 0) + ' ' + tr('unit.h')),
        ' · ' + tr('summary.external') + ' ', h('strong', null, U.hours(sum.external, sum.extMissing > 0) + ' ' + tr('unit.h')),
        ' · ' + (sum.missing ? tr('summary.knownTotal') : tr('summary.total')) + ' ',
        h('strong', null, U.hours(sum.total, sum.missing > 0) + ' ' + tr('unit.h'))
      ]));
    }
    if (sum.status === 'incomplete') {
      parts.push(h('span', { class: 'wm-warn-chip', title: tr('summary.incompleteHelp') }, '⚠ ' + tr('summary.missing', { count: sum.missing })));
    }
    if (state.canWrite && sum.missing) {
      parts.push(h('span', { class: 'wm-fill-actions', role: 'group', 'aria-label': tr('fill.group') }, [
        fillButton(cfg, 0, tr('fill.zero'), tr('fill.zeroHelp')),
        fillButton(cfg, M.NA, tr('fill.all'), tr('fill.allHelp'))
      ]));
    }
    var orph = M.orphans(cfg, card);
    var notes = [];
    if (orph.estimates) notes.push(h('p', { class: 'wm-note wm-note-warn' }, tr('orphans.estimates', { count: orph.estimates })));
    return [h('div', { class: 'wm-summary' }, parts)].concat(notes);
  }

  var renderTimer = null;
  function renderSoon() {
    // Deferred so that focus has already moved to the next cell; rerender keeps it there.
    clearTimeout(renderTimer);
    renderTimer = setTimeout(render, 0);
  }

  function render() {
    clearTimeout(renderTimer);
    var cfg = state.config, card = state.card;
    if (!cfg || !card) return;
    U.rerender(rootEl, function () {
      var parts = [];
      if (!M.people(cfg).length || !M.stages(cfg).length) {
        parts.push(h('p', { class: 'wm-empty' }, tr('empty.noConfig')));
      } else {
        var sum = M.summarize(cfg, card);
        parts.push(renderTable(cfg, card, sum));
        parts = parts.concat(renderSummary(cfg, card, sum));
        parts.push(h('p', { class: 'wm-help wm-hint' }, tr('section.hint')));
      }
      if (!state.canWrite) parts.push(h('p', { class: 'wm-note' }, tr('status.readOnly')));
      parts.push(h('div', {
        id: 'wm-status',
        class: 'wm-status wm-status-' + state.status.kind,
        role: 'status',
        'aria-live': 'polite'
      }, state.status.text));
      return parts;
    });
    Promise.resolve(t.sizeTo('#wm-root')).catch(function () { /* ignore */ });
  }

  /* ---------------------------------------------------------------- start */

  state.canWrite = S.canWriteCard(t);

  t.render(function () {
    if (state.inflight.length || state.pending.length) return;
    var active = document.activeElement;
    if (active && active.getAttribute && active.getAttribute('data-dirty') === '1') return;
    return reload().catch(function () { setStatus('error', tr('error.load')); });
  });

  function flushNow() { if (state.pending.length) flush(); }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flushNow(); });
  window.addEventListener('pagehide', flushNow);

  Promise.resolve().then(reload).then(replayPending).catch(function () {
    U.rerender(rootEl, function () { return h('p', { class: 'wm-error' }, tr('error.load')); });
  });
})();
