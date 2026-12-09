/*
 * Trello storage access with concurrency mitigation.
 *
 * Trello documents that shared Power-Up storage is NOT atomic: every t.set()
 * rewrites the shared data of that scope, so two users writing at nearly the
 * same moment can overwrite each other. Mitigations:
 *
 *  1. Changes are small deltas ("ops"). Just before writing, the latest data
 *     is read again and only the ops are applied to it.
 *  2. Each op carries the value the user saw ("o"). If the stored value was
 *     changed by someone else in the meantime, that op is NOT written and is
 *     reported as a conflict – other users' changes are never silently
 *     overwritten.
 *  3. After writing, the data is read back and every op is verified; if a
 *     concurrent write undid ours, the ops are re-applied after a random
 *     back-off (up to MAX_ATTEMPTS).
 *  4. One key per scope, so a write is always one consistent object.
 *  5. Board settings use optimistic locking (revision number); capacity
 *     values are written as ops and survive a settings save.
 *
 * The scope of card operations is 'card' (the card in context) or a card id
 * (board views: Trello allows reading and writing shared data of any card on
 * the current board by passing its id as scope).
 */
(function (root) {
  'use strict';
  var WM = root.WM = root.WM || {};
  var M = WM.model;
  var MAX_ATTEMPTS = 4;
  var LOAD_CONCURRENCY = 6;

  function delay(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  function jitter(attempt) { return 120 * attempt + Math.floor(Math.random() * 250); }

  function StoreError(code, extra) {
    var err = new Error(code);
    err.code = code;
    if (extra) Object.keys(extra).forEach(function (k) { err[k] = extra[k]; });
    return err;
  }

  /* Returns { config, stored } – stored is false when nothing is saved yet. */
  function loadConfig(t) {
    return t.get('board', 'shared', M.CONFIG_KEY, null).then(function (raw) {
      var cfg = M.normalizeConfig(raw);
      return cfg ? { config: cfg, stored: true } : { config: M.defaultConfig(), stored: false };
    });
  }

  function loadCard(t, scope) {
    return t.get(scope || 'card', 'shared', M.CARD_KEY, null).then(M.normalizeCard);
  }

  function canWrite(t, model) {
    try {
      return !!t.memberCanWriteToModel(model);
    } catch (e) {
      var ctx = t.getContext() || {};
      return !!(ctx.permissions && ctx.permissions[model] === 'write');
    }
  }
  function canWriteCard(t, scope) { return canWrite(t, !scope || scope === 'card' ? 'card' : 'board'); }
  function canWriteBoard(t) { return canWrite(t, 'board'); }

  /* "Admins only" for settings is a usability guard; Trello lets every board member write shared data. */
  function isBoardAdmin(t) {
    if (!canWriteBoard(t)) return Promise.resolve(false);
    return Promise.all([t.board('memberships'), t.member('id')]).then(function (res) {
      var memberships = (res[0] && res[0].memberships) || [];
      var me = res[1] && res[1].id;
      return memberships.some(function (m) { return m.idMember === me && m.memberType === 'admin'; });
    }).catch(function () { return false; });
  }

  /*
   * Apply ops to a card's data. scope: 'card' or a card id.
   * Resolves { card, conflicts } – conflicts are ops that were not written
   * because someone else changed the same value first.
   * Rejects with code 'too-large', 'no-permission' or 'conflict' (verification failed).
   */
  function commitCardOps(t, ops, scope) {
    scope = scope || 'card';
    if (!ops.length) return loadCard(t, scope).then(function (card) { return { card: card, conflicts: [] }; });
    if (!canWriteCard(t, scope)) return Promise.reject(StoreError('no-permission'));

    var conflicts = [];
    function attempt(n, todo) {
      return loadCard(t, scope).then(function (latest) {
        var apply = [];
        todo.forEach(function (op) {
          if (M.opConflicts(latest, op)) conflicts.push(op);
          else apply.push(op);
        });
        if (!apply.length) return { card: latest, conflicts: conflicts };
        var next = apply.reduce(M.applyOp, latest);
        var len = M.size(next);
        if (len > M.SAFE_LIMIT) throw StoreError('too-large', { size: len });
        return t.set(scope, 'shared', M.CARD_KEY, next)
          .then(function () { return loadCard(t, scope); })
          .then(function (stored) {
            var failed = apply.filter(function (op) { return !M.opSatisfied(stored, op); });
            if (!failed.length) return { card: stored, conflicts: conflicts };
            if (n >= MAX_ATTEMPTS) throw StoreError('conflict', { conflicts: conflicts.concat(failed) });
            return delay(jitter(n)).then(function () { return attempt(n + 1, failed); });
          });
      });
    }
    return attempt(1, ops);
  }

  /*
   * Save board settings with optimistic locking. baseRev is the revision the
   * editor loaded (0 if nothing was stored). The capacity matrix is taken from
   * the latest stored data, never from the editor, so concurrent capacity
   * edits survive a settings save.
   */
  function saveConfig(t, cfg, baseRev) {
    if (!canWriteBoard(t)) return Promise.reject(StoreError('no-permission'));
    return loadConfig(t).then(function (cur) {
      var storedRev = cur.stored ? cur.config.rev : 0;
      if (storedRev !== baseRev) throw StoreError('conflict', { latest: cur.config });
      var next = M.normalizeConfig(M.clone(cfg));
      next.rev = baseRev + 1;
      next.cap = cur.stored ? cur.config.cap : (next.cap || {});
      next = M.normalizeConfig(next);
      var len = M.size(next);
      if (len > M.SAFE_LIMIT) throw StoreError('too-large', { size: len });
      return t.set('board', 'shared', M.CONFIG_KEY, next)
        .then(function () { return loadConfig(t); })
        .then(function (check) {
          if (!check.stored || check.config.rev !== next.rev) throw StoreError('conflict', { latest: check.config });
          return check.config;
        });
    });
  }

  /*
   * Capacity ops: { p, f, v, o } – set available capacity of person p in
   * phase f to v (number, or null to clear); o = value the user saw.
   * Resolves { config, conflicts }.
   */
  function capValue(cfg, p, f) {
    return cfg.cap[p] && M.has(cfg.cap[p], f) ? cfg.cap[p][f] : null;
  }
  function applyCap(cfg, op) {
    var next = M.clone(cfg);
    if (op.v === null || op.v === undefined) {
      if (next.cap[op.p]) { delete next.cap[op.p][op.f]; if (!Object.keys(next.cap[op.p]).length) delete next.cap[op.p]; }
    } else {
      if (!next.cap[op.p]) next.cap[op.p] = {};
      next.cap[op.p][op.f] = M.round2(op.v);
    }
    return next;
  }
  function capSatisfied(cfg, op) {
    var want = op.v === null || op.v === undefined ? null : M.round2(op.v);
    return capValue(cfg, op.p, op.f) === want;
  }

  function commitCapOps(t, ops) {
    if (!canWriteBoard(t)) return Promise.reject(StoreError('no-permission'));
    var conflicts = [];
    function attempt(n, todo) {
      return loadConfig(t).then(function (cur) {
        var apply = [];
        todo.forEach(function (op) {
          var o = op.o === undefined ? null : op.o;
          if (!capSatisfied(cur.config, op) && capValue(cur.config, op.p, op.f) !== o) conflicts.push(op);
          else apply.push(op);
        });
        if (!apply.length) return { config: cur.config, conflicts: conflicts };
        var next = apply.reduce(applyCap, cur.config);
        if (!cur.stored) next.rev = 1;
        var len = M.size(next);
        if (len > M.SAFE_LIMIT) throw StoreError('too-large', { size: len });
        return t.set('board', 'shared', M.CONFIG_KEY, next)
          .then(function () { return loadConfig(t); })
          .then(function (check) {
            var failed = apply.filter(function (op) { return !capSatisfied(check.config, op); });
            if (!failed.length) return { config: check.config, conflicts: conflicts };
            if (n >= MAX_ATTEMPTS) throw StoreError('conflict', { conflicts: conflicts.concat(failed) });
            return delay(jitter(n)).then(function () { return attempt(n + 1, failed); });
          });
      });
    }
    return attempt(1, ops);
  }

  /* Run fn over items with limited parallelism (keeps load on Trello modest). */
  function pool(items, limit, fn, onProgress) {
    var i = 0, done = 0;
    var results = new Array(items.length);
    function worker() {
      if (i >= items.length) return Promise.resolve();
      var idx = i++;
      return Promise.resolve(fn(items[idx], idx)).then(function (r) {
        results[idx] = r;
        done++;
        if (onProgress) onProgress(done, items.length);
        return worker();
      });
    }
    var workers = [];
    for (var w = 0; w < Math.min(limit, items.length); w++) workers.push(worker());
    return Promise.all(workers).then(function () { return results; });
  }

  var CARD_FIELDS = ['id', 'name', 'url', 'idList', 'labels', 'members', 'customFieldItems'];

  /*
   * Load everything the board views need: lists, labels, custom fields, all
   * visible (non-archived) cards and the workload data of each card.
   * Resolves { cards: [{ card, data, error }], lists, labels, customFields, failed }.
   */
  function loadBoard(t, onProgress) {
    var cardsP = t.cards.apply(t, CARD_FIELDS).catch(function () {
      return t.cards('id', 'name', 'url', 'idList', 'labels', 'members');
    });
    var boardP = t.board('id', 'labels', 'customFields').catch(function () { return t.board('id', 'labels'); });
    return Promise.all([cardsP, t.lists('id', 'name'), boardP]).then(function (res) {
      var cards = (res[0] || []).filter(function (c) { return c && !c.closed; });
      var failed = 0;
      return pool(cards, LOAD_CONCURRENCY, function (card) {
        return t.get(card.id, 'shared', M.CARD_KEY, null).then(function (data) {
          return { card: card, data: data };
        }, function () {
          failed++;
          return { card: card, data: null, error: true };
        });
      }, onProgress).then(function (items) {
        return {
          cards: items,
          lists: res[1] || [],
          labels: (res[2] && res[2].labels) || [],
          customFields: (res[2] && res[2].customFields) || [],
          failed: failed
        };
      });
    });
  }

  function errorMessage(err) {
    var tr = WM.i18n.t;
    if (!err) return tr('error.generic');
    if (err.code === 'too-large') return tr('error.tooLarge', { size: err.size, limit: M.STORAGE_LIMIT });
    if (err.code === 'no-permission') return tr('error.noPermission');
    if (err.code === 'conflict') return tr('error.conflict');
    if (err.message && /PluginData length/i.test(err.message)) return tr('error.tooLarge', { size: '?', limit: M.STORAGE_LIMIT });
    return tr('error.generic');
  }

  WM.store = {
    loadConfig: loadConfig,
    loadCard: loadCard,
    canWriteCard: canWriteCard,
    canWriteBoard: canWriteBoard,
    isBoardAdmin: isBoardAdmin,
    commitCardOps: commitCardOps,
    saveConfig: saveConfig,
    commitCapOps: commitCapOps,
    loadBoard: loadBoard,
    pool: pool,
    errorMessage: errorMessage
  };
})(this);
