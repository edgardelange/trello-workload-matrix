/*
 * Local preview with FICTIONAL data (never contacts Trello). Query parameters:
 *   ?theme=dark|light   ?lang=nl|en   ?readonly=1   ?tab=overview|planning   ?card=<n>
 */
(function () {
  'use strict';
  var M = WM.model;
  var q = new URLSearchParams(window.location.search);
  document.documentElement.setAttribute('data-color-mode', q.get('theme') === 'dark' ? 'dark' : 'light');

  function id(prefix, n) { return prefix + String(n).padStart(24 - prefix.length, '0'); }
  var lists = [{ id: id('a', 1), name: 'Backlog' }, { id: id('a', 2), name: 'In progress' }, { id: id('a', 3), name: 'Review' }];
  var labels = ['3.2', '3.3', '3.4', '4.1', '4.2'].map(function (p, i) { return { id: id('d', i + 1), name: 'Werk ' + p, color: ['green', 'yellow', 'orange', 'purple', 'blue'][i] }; });
  labels.push({ id: id('d', 9), name: 'Bug', color: 'red' });
  var members = [{ id: 'm1', fullName: 'Person A' }, { id: 'm2', fullName: 'Person B' }];

  var cards = [];
  function add(name, list, lbls, mem) {
    var n = cards.length + 1;
    cards.push({ id: id('e', n), name: name, url: 'https://trello.invalid/c/' + n, idList: lists[list].id,
      labels: lbls.map(function (i) { return labels[i]; }), members: mem.map(function (i) { return members[i]; }) });
    return id('e', n);
  }
  var c1 = add('Topic A – frame design', 1, [0], [0]);
  var c2 = add('Topic B – wiring harness', 1, [0, 1], [1]);
  var c3 = add('Topic C – control software', 0, [1, 2], [0]);
  var c4 = add('Topic D – test rig', 0, [3], []);
  var c5 = add('Topic E – documentation', 2, [5], [1]);
  var c6 = add('Topic F – packaging', 0, [4], []);
  var c7 = add('Topic G – supplier part', 1, [2], [0, 1]);

  var t = new MockTrello({ cardId: id('e', +(q.get('card') || 2)), lists: lists, labels: labels, cards: cards,
    writable: q.get('readonly') !== '1', admin: q.get('readonly') !== '1', args: { tab: q.get('tab') || 'overview' } });
  var cfg = M.defaultConfig();
  cfg.rev = 1;
  cfg.lang = q.get('lang') || 'nl';
  var dates = [['2026-01-05', '2026-02-13'], ['2026-02-16', '2026-03-27'], ['2026-03-30', '2026-05-08'], ['2026-05-11', '2026-06-19'], ['2026-06-22', '2026-07-31']];
  cfg.phases.forEach(function (f, i) { f.a = dates[i][0]; f.b = dates[i][1]; });
  cfg.cap = { p1: { f10: 80, f11: 60, f12: 120 }, p2: { f10: 40, f11: 40 }, p3: { f10: 100, f11: 20, f12: 90, f13: 90 } };
  t.rawSet('board', M.CONFIG_KEY, cfg);

  function row(vals) { var o = {}; ['s5', 's6', 's7', 's8', 's9'].forEach(function (s, i) { if (vals[i] !== undefined) o[s] = vals[i]; }); return o; }
  // Topic A: Phase Planning (Ontwerp over 3.2 + 3.3, Productie over 3.3 + 3.4) – label 3.3/3.4 missing on purpose.
  t.rawSet(c1, M.CARD_KEY, { v: 1, e: { p1: row([2, 8, 1, 12, 1]), p2: row(['na', 'na', 'na', 'na', 'na']), p3: row([0, 4, 1, 16, 2]), p4: row(['na', 'na', 'na', 'na', 'na']) },
    m: { v: 1, s: { s5: ['f10'], s6: ['f10', 'f11'], s7: ['f11'], s8: ['f11', 'f12'], s15: ['f13'] } } });
  t.rawSet(c2, M.CARD_KEY, { v: 1, e: { p1: row([1, 6, 1.5]), p2: row([0, 10, 1, 30, 1]), p4: row([undefined, undefined, undefined, 24]) },
    a: { v: 1, p: { p2: { h: { f10: 20, f11: 23 }, b: 42 } } } });
  t.rawSet(c3, M.CARD_KEY, { v: 1, e: { p1: row(['na', 'na', 'na', 'na', 'na']), p2: row(['na', 'na', 'na', 'na', 'na']), p3: row([4, 20, 2, 60, 4]), p4: row(['na', 'na', 'na', 'na', 'na']) },
    a: { v: 1, p: { p3: { h: { f11: 40, f12: 40 }, b: 80 } } },
    // Topic C: Phase Planning added while a legacy manual allocation exists (migration conflict).
    m: { v: 1, s: { s6: 'f11', s8: ['f11', 'f12', 'f13'], s9: ['f13'] } } });
  t.rawSet(c5, M.CARD_KEY, { v: 1, e: { p1: row([0.5, 3, 0.5, 'na', 'na']), p2: row(['na', 'na', 'na', 'na', 'na']), p3: row(['na', 'na', 'na', 'na', 'na']), p4: row(['na', 'na', 'na', 'na', 'na']) } });
  t.rawSet(c6, M.CARD_KEY, { v: 1, e: { p1: row([0, 0, 0, 0, 0]), p2: row([0, 0, 0, 0, 0]), p3: row([0, 0, 0, 0, 0]), p4: row([0, 0, 0, 0, 0]) } });
  t.rawSet(c7, M.CARD_KEY, { v: 1, e: { p1: row(['na', 2, 1, 'na', 'na']), p2: row(['na', 'na', 'na', 'na', 'na']), p3: row(['na', 'na', 'na', 'na', 'na']), p4: row(['na', 'na', 'na', 40, 'na']) } });

  // ?data=<json>: replace the stored data of the current card (used by the UI tests to "reopen" a card).
  if (q.get('data')) t.rawSet('card', M.CARD_KEY, JSON.parse(q.get('data')));

  window.TrelloPowerUp = { iframe: function () { return t; } };
  window.mockTrello = t;
})();

/* Preview only: ?click=<selector>|<selector> clicks elements after loading (for screenshots). */
(function () {
  'use strict';
  var q = new URLSearchParams(window.location.search);
  var sel = q.get('click');
  if (!sel) return;
  var steps = sel.split('|');
  function next(i) {
    if (i >= steps.length) return;
    setTimeout(function () {
      var el = document.querySelectorAll(steps[i].replace(/#(\d+)$/, ''))[+(/#(\d+)$/.exec(steps[i]) || [0, 0])[1]];
      if (el) el.click();
      next(i + 1);
    }, 600);
  }
  window.addEventListener('load', function () { next(0); });
})();
