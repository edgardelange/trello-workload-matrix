/*
 * In-memory stand-in for the Trello client library, for tests and local
 * previews only. Never loaded by the real Power-Up pages. All data is
 * fictional.
 */
(function (root) {
  'use strict';

  function MockTrello(opts) {
    opts = opts || {};
    this.cardId = opts.cardId || 'c00000000000000000000001';
    this.boardData = {};                 // board/shared
    this.cardData = {};                  // cardId -> { key: json }
    this.writable = opts.writable !== false;
    this.admin = opts.admin !== false;
    this.listData = opts.lists || [
      { id: 'a00000000000000000000001', name: 'List A' },
      { id: 'a00000000000000000000002', name: 'List B' }
    ];
    this.labelData = opts.labels || [];
    this.cardList = opts.cards || [{ id: this.cardId, name: 'Card 1', url: 'https://trello.invalid/c/1', idList: this.listData[0].id, labels: [], members: [] }];
    this.customFields = opts.customFields || [];
    this.args = opts.args || {};
    this.beforeSet = null;   // hook(scope, key, value) – may change data to simulate another user
    this.failSet = null;     // function(scope) -> Error to make a write fail
    this.sets = 0;
    this.gets = 0;
  }

  MockTrello.prototype._bucket = function (scope, create) {
    if (scope === 'board') return this.boardData;
    var id = scope === 'card' ? this.cardId : scope;
    if (!this.cardData[id] && create) this.cardData[id] = {};
    return this.cardData[id] || {};
  };

  MockTrello.prototype.get = function (scope, vis, key, def) {
    this.gets++;
    var bucket = this._bucket(scope, false);
    var val = Object.prototype.hasOwnProperty.call(bucket, key) ? JSON.parse(bucket[key]) : def;
    return Promise.resolve(val === undefined ? def : val);
  };

  MockTrello.prototype.set = function (scope, vis, key, value) {
    var self = this;
    return Promise.resolve().then(function () {
      if (self.failSet) { var err = self.failSet(scope); if (err) throw err; }
      if (self.beforeSet) self.beforeSet(scope, key, value);
      var bucket = self._bucket(scope, true);
      var next = {};
      Object.keys(bucket).forEach(function (k) { next[k] = JSON.parse(bucket[k]); });
      next[key] = value;
      // Trello: 4096 characters for all keys of one scope/visibility together.
      if (JSON.stringify(next).length > 4096) throw new Error('PluginData length of 4096 characters exceeded.');
      bucket[key] = JSON.stringify(value);
      self.sets++;
    });
  };

  /* Direct access, bypassing hooks: simulates another user. */
  MockTrello.prototype.rawSet = function (scope, key, value) { this._bucket(scope, true)[key] = JSON.stringify(value); };
  MockTrello.prototype.rawGet = function (scope, key) {
    var v = this._bucket(scope, false)[key];
    return v ? JSON.parse(v) : null;
  };

  MockTrello.prototype.memberCanWriteToModel = function () { return this.writable; };
  MockTrello.prototype.getContext = function () {
    return { card: this.cardId, board: 'b00000000000000000000001', permissions: { board: 'write', card: 'write' } };
  };
  MockTrello.prototype.arg = function (k) { return this.args[k]; };
  MockTrello.prototype.board = function () {
    return Promise.resolve({
      id: 'b00000000000000000000001',
      labels: this.labelData,
      customFields: this.customFields,
      memberships: [{ idMember: 'me', memberType: this.admin ? 'admin' : 'normal' }]
    });
  };
  MockTrello.prototype.member = function () { return Promise.resolve({ id: 'me' }); };
  MockTrello.prototype.card = function () {
    var self = this;
    var c = this.cardList.filter(function (x) { return x.id === self.cardId; })[0] || { id: this.cardId, idList: this.listData[0].id };
    return Promise.resolve(JSON.parse(JSON.stringify(c)));
  };
  MockTrello.prototype.cards = function () {
    return Promise.resolve(JSON.parse(JSON.stringify(this.cardList.filter(function (c) { return !c.closed; }))));
  };
  MockTrello.prototype.lists = function () { return Promise.resolve(this.listData); };
  MockTrello.prototype.render = function (fn) { setTimeout(fn, 0); };
  MockTrello.prototype.sizeTo = function () { return Promise.resolve(); };
  MockTrello.prototype.signUrl = function (u) { return u; };
  MockTrello.prototype.popup = function () { return Promise.resolve(); };
  MockTrello.prototype.modal = function () { return Promise.resolve(); };
  MockTrello.prototype.showCard = function () { return Promise.resolve(); };

  root.MockTrello = MockTrello;
})(this);
