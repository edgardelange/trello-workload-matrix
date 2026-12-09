/*
 * Browser test suite. Open tests/index.html (or run headless Chrome with
 * --dump-dom) and check the summary line. All data is fictional.
 */
(function () {
  'use strict';
  var M = WM.model;
  var B = WM.board;
  var C = WM.csv;
  var S = WM.store;
  var queue = [];
  var results = [];

  function test(name, fn) { queue.push({ name: name, fn: fn }); }
  function eq(a, b, msg) {
    var ja = JSON.stringify(a), jb = JSON.stringify(b);
    if (ja !== jb) throw new Error((msg || 'not equal') + ': ' + ja + ' !== ' + jb);
  }
  function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy'); }

  /* Default config: people p1 Edgar, p2 Marcel, p3 Kevin, p4 Extern (external);
     stages s5..s9; phases f10..f14 = 3.2, 3.3, 3.4, 4.1, 4.2 */
  function cfg0() { return M.defaultConfig(); }
  var P = { edgar: 'p1', marcel: 'p2', kevin: 'p3', ext: 'p4' };
  var ST = ['s5', 's6', 's7', 's8', 's9'];
  var F = { '3.2': 'f10', '3.3': 'f11', '3.4': 'f12', '4.1': 'f13', '4.2': 'f14' };

  function card(cells, alloc) {
    var c = { v: 1, e: {} };
    Object.keys(cells || {}).forEach(function (pid) { c.e[pid] = cells[pid]; });
    if (alloc) c.a = { v: 1, p: alloc };
    return M.normalizeCard(c);
  }
  function lbl(id, name) { return { id: id, name: name, color: 'green' }; }
  var L32 = lbl('d00000000000000000000032', 'Werk 3.2');
  var L33 = lbl('d00000000000000000000033', 'Werk 3.3');
  var L41 = lbl('d00000000000000000000041', 'werk  4.1');
  var LX = lbl('d000000000000000000000ff', 'Bug');
  var n = 0;
  function rec(cfg, labels, data, extra) {
    n++;
    var c = Object.assign({ id: 'e' + String(n).padStart(23, '0'), name: 'Task ' + n, url: 'https://trello.invalid/c/' + n,
      idList: 'a00000000000000000000001', labels: labels || [], members: [] }, extra || {});
    return B.cardRecord(cfg, c, data, { lists: [{ id: 'a00000000000000000000001', name: 'List A' }, { id: 'a00000000000000000000002', name: 'List B' }] });
  }
  /* Every cell of a card filled: each person gets the given hours in the first stage, 'na' elsewhere. */
  function full(hoursByPerson) {
    var cells = {};
    Object.keys(P).forEach(function (k) {
      var pid = P[k];
      cells[pid] = {};
      ST.forEach(function (s, i) { cells[pid][s] = i === 0 ? (hoursByPerson[k] || 0) : 'na'; });
    });
    return cells;
  }

  /* -------------------------------------------------- input and parsing */

  test('decimal input: comma and point', function () {
    eq(M.parseHours('1,5').v, 1.5);
    eq(M.parseHours('1.5').v, 1.5);
    eq(M.parseHours(' 0,25 ').v, 0.25);
    eq(M.parseHours(',5').v, 0.5);
    eq(M.parseHours('12').v, 12);
    eq(M.parseHours('350').v, 350);
    eq(M.parseHours('0.1').v, 0.1);
    eq(M.parseHours('4u').v, 4);
    eq(M.parseHours('2,5 h').v, 2.5);
  });

  test('empty input is "no estimate", 0 is zero, "-" is n/a', function () {
    eq(M.parseHours(''), { ok: true, v: null });
    eq(M.parseHours('   ').v, null);
    eq(M.parseHours('0').v, 0);
    eq(M.parseHours('0,0').v, 0);
    eq(M.parseHours('-').v, 'na');
    eq(M.parseHours('n.v.t.').v, 'na');
    eq(M.parseHours('NVT').v, 'na');
    eq(M.parseHours('n/a').v, 'na');
  });

  test('invalid input is rejected', function () {
    eq(M.parseHours('-3').err, 'negative');
    eq(M.parseHours('abc').err, 'invalid');
    eq(M.parseHours('1,2,3').err, 'invalid');
    eq(M.parseHours('1.000,5').err, 'invalid');
    eq(M.parseHours('1e3').err, 'invalid');
    eq(M.parseHours('100000').err, 'max');
    eq(M.parseHours('Infinity').err, 'invalid');
  });

  test('more than two decimals is rounded and reported', function () {
    var p = M.parseHours('0,125');
    eq(p.v, 0.13);
    ok(p.rounded);
    ok(!M.parseHours('0,25').rounded);
  });

  test('0.25 steps and formatting', function () {
    eq(M.step(1, 0.25), 1.25);
    eq(M.step(0, -0.25), 0);
    eq(M.step(1.1, 0.25), 1.25, 'snaps to the quarter grid');
    eq(M.step(2, 1), 3);
    eq(M.formatHours(1.5, ','), '1,5');
    eq(M.formatHours(1.5, '.'), '1.5');
    eq(M.formatHours(0, ','), '0');
    eq(M.formatHours(null, ','), '');
  });

  test('floating point sums stay exact', function () {
    var cfg = cfg0();
    var c = card({ p1: { s5: 0.1, s6: 0.2, s7: 0.7 } });
    eq(M.summarize(cfg, c).rows.p1.sum, 1);
  });

  /* ------------------------------------------------ card data and totals */

  test('empty value is not stored, zero and n/a are stored', function () {
    var c = M.emptyCard();
    c = M.applyOp(c, { k: 'e', p: 'p1', s: 's5', v: 0 });
    c = M.applyOp(c, { k: 'e', p: 'p1', s: 's6', v: 'na' });
    c = M.applyOp(c, { k: 'e', p: 'p1', s: 's7', v: 3 });
    eq(c.e.p1, { s5: 0, s6: 'na', s7: 3 });
    c = M.applyOp(c, { k: 'e', p: 'p1', s: 's7', v: null });
    eq(c.e.p1, { s5: 0, s6: 'na' });
    eq(M.getCell(c, 'p1', 's7'), null);
    eq(M.getCell(c, 'p1', 's5'), 0);
  });

  test('row, column, internal, external and card totals', function () {
    var cfg = cfg0();
    var c = card({
      p1: { s5: 2, s6: 4, s7: 1, s8: 'na', s9: 0 },
      p3: { s5: 0, s6: 1, s7: 1, s8: 10, s9: 2 },
      p2: { s5: 'na', s6: 'na', s7: 'na', s8: 'na', s9: 'na' },
      p4: { s5: 'na', s6: 'na', s7: 'na', s8: 8.5, s9: 'na' }
    });
    var s = M.summarize(cfg, c);
    eq(s.status, 'complete');
    eq(s.rows.p1.sum, 7);
    eq(s.rows.p3.sum, 14);
    eq(s.cols.s7.sum, 2, 'design review: Edgar 1 + Kevin 1 = 2 person-hours');
    eq(s.cols.s8.sum, 18.5);
    eq(s.internal, 21);
    eq(s.external, 8.5);
    eq(s.total, 29.5);
  });

  test('incomplete estimates are detected and totals are known totals', function () {
    var cfg = cfg0();
    var c = card({ p1: { s5: 2, s6: 3 } });
    var s = M.summarize(cfg, c);
    eq(s.status, 'incomplete');
    eq(s.total, 5);
    eq(s.missing, 18);
    eq(s.rows.p1.missing, 3);
    eq(M.summarize(cfg, M.emptyCard()).status, 'none');
  });

  test('badge distinguishes none, incomplete, zero and complete', function () {
    var cfg = cfg0();
    eq(M.badge(cfg, M.emptyCard()).kind, 'none');
    eq(M.badge(cfg, card({ p1: { s5: 2 } })), { kind: 'incomplete', hours: 2 });
    eq(M.badge(cfg, card(full({}))).kind, 'zero');
    eq(M.badge(cfg, card(full({ edgar: 27 }))), { kind: 'complete', hours: 27 });
  });

  test('fill empty cells with n/a only touches empty cells', function () {
    var cfg = cfg0();
    var c = card({ p1: { s5: 2 } });
    var ops = M.fillEmptyOps(cfg, c, 'p1');
    eq(ops.length, 4);
    c = ops.reduce(M.applyOp, c);
    eq(c.e.p1.s5, 2);
    eq(c.e.p1.s6, 'na');
    eq(M.fillEmptyOps(cfg, c).length, 15);
  });

  test('fill empty cells with 0 keeps numbers, explicit zeros and n/a', function () {
    var cfg = cfg0();
    var c = card({ p1: { s5: 2, s6: 0, s7: 'na' }, p4: { s8: 24 } });
    var ops = M.fillEmptyOps(cfg, c, null, 0);
    eq(ops.length, 16, '20 cells - 4 filled');
    ok(ops.every(function (op) { return op.v === 0 && op.o === null; }), 'zero, with "was empty" as seen value');
    c = ops.reduce(M.applyOp, c);
    eq(c.e.p1, { s5: 2, s6: 0, s7: 'na', s8: 0, s9: 0 });
    eq(c.e.p4.s8, 24);
    eq(c.e.p3, { s5: 0, s6: 0, s7: 0, s8: 0, s9: 0 });
    var s = M.summarize(cfg, c);
    eq([s.status, s.total, s.missing], ['complete', 26, 0]);
    eq(M.badge(cfg, c), { kind: 'complete', hours: 26 });
    eq(M.fillEmptyOps(cfg, c, null, 0), [], 'nothing left to fill');
  });

  test('fill empty cells with 0 on an empty card gives a zero badge', function () {
    var cfg = cfg0();
    var c = M.fillEmptyOps(cfg, M.emptyCard(), null, 0).reduce(M.applyOp, M.emptyCard());
    eq(M.badge(cfg, c).kind, 'zero');
    eq(M.fillEmptyOps(cfg, M.emptyCard(), null, 'na').length, 20, 'n/a fill on an empty card');
  });

  test('fill does not overwrite a cell someone else filled in the meantime', function () {
    var t = new MockTrello();
    var cfg = cfg0();
    var seen = card({ p1: { s5: 2 } });
    var ops = M.fillEmptyOps(cfg, seen, null, 0);
    t.rawSet('card', M.CARD_KEY, { v: 1, e: { p1: { s5: 2, s6: 7 } } });   // other user typed 7
    return S.commitCardOps(t, ops).then(function (res) {
      eq(res.conflicts.length, 1);
      eq(t.rawGet('card', M.CARD_KEY).e.p1.s6, 7);
      eq(t.rawGet('card', M.CARD_KEY).e.p1.s7, 0);
    });
  });

  test('normalizeCard rejects junk and prototype keys', function () {
    var c = M.normalizeCard(JSON.parse('{"v":1,"e":{"__proto__":{"s5":1},"p1":{"s5":-1,"s6":"x","s7":2,"constructor":3}},"a":{"v":1,"p":{"p1":{"h":{"f10":-2,"f11":1},"b":"x"}}}}'));
    eq(Object.keys(c.e), ['p1']);
    eq(c.e.p1, { s7: 2 });
    eq(c.a.p.p1, { h: { f11: 1 }, b: 0 });
    eq(({}).s5, undefined);
    eq(M.normalizeCard(null), M.emptyCard());
    eq(M.normalizeCard({ v: 9 }), M.emptyCard());
  });

  /* ------------------------------------------------------- configuration */

  test('default configuration: Dutch labels and stable ids', function () {
    var cfg = cfg0();
    eq(cfg.people.map(function (p) { return p.n; }), ['Edgar', 'Marcel', 'Kevin', 'Extern']);
    eq(cfg.people.map(function (p) { return p.x; }), [0, 0, 0, 1]);
    eq(cfg.stages.map(function (s) { return s.n; }), ['Brainstorm', 'Ontwerp', 'Ontwerp Review', 'Productie', 'Productie Review']);
    eq(cfg.phases.map(function (f) { return f.n; }), ['3.2', '3.3', '3.4', '4.1', '4.2']);
    eq(cfg.stages.map(function (s) { return s.id; }), ST);
    eq(M.normalizeConfig(M.clone(cfg)), cfg, 'round trip');
  });

  test('configuration change: rename and reorder keep estimates', function () {
    var cfg = cfg0();
    var c = card({ p1: { s5: 2 }, p3: { s6: 5 } });
    var before = M.summarize(cfg, c);
    cfg.people[0].n = 'Edgar dL';
    cfg.stages[0].n = 'Ideeën';
    M.moveEntity(cfg, 'people', 'p3', -1);
    M.moveEntity(cfg, 'stages', 's5', 1);
    eq(cfg.people.map(function (p) { return p.id; }), ['p1', 'p3', 'p2', 'p4']);
    var after = M.summarize(cfg, c);
    eq(after.rows.p1.sum, before.rows.p1.sum);
    eq(after.rows.p3.sum, before.rows.p3.sum);
    eq(after.total, before.total);
  });

  test('configuration change: removal is soft and data is kept', function () {
    var cfg = cfg0();
    var c = card({ p2: { s5: 4 }, p1: { s6: 1 } });
    var newCfg = M.clone(cfg);
    M.byId(newCfg.people, 'p2').off = 1;
    var r = rec(cfg, [], c);
    eq(B.usage('people', 'p2', [r]), { values: 1, cards: 1 });
    var impact = B.configImpact(cfg, newCfg, [r]);
    eq(impact.estimates, 1);
    eq(impact.cards, 1);
    eq(M.summarize(newCfg, c).total, 1, 'removed person no longer counted');
    eq(c.e.p2.s5, 4, 'but the estimate is still there');
    eq(M.orphans(newCfg, c).estimates, 1);
    delete M.byId(newCfg.people, 'p2').off;
    eq(M.summarize(newCfg, c).total, 5, 'restored');
  });

  test('new entities get fresh ids that never collide', function () {
    var cfg = cfg0();
    var a = M.addEntity(cfg, 'people', 'Anna');
    var s = M.addEntity(cfg, 'stages', 'Test');
    eq([a.id, s.id], ['p15', 's16']);
    var re = M.normalizeConfig({ v: 1, seq: 2, people: [{ id: 'p40', n: 'X' }], stages: [], phases: [] });
    eq(M.addEntity(re, 'people', 'Y').id, 'p41');
  });

  test('normalizeConfig validates capacity, dates and label ids', function () {
    var cfg = M.normalizeConfig({
      v: 1, people: [{ id: 'p1', n: 'A' }], stages: [], hpd: 99,
      phases: [{ id: 'f1', n: '3.2', a: '2026-01-05', b: 'nope', lb: ['zz', 'd00000000000000000000032'] }],
      cap: { p1: { f1: 40, f9: 3, bad: -1 }, p9: { f1: 1 } }
    });
    eq(cfg.cap, { p1: { f1: 40 } });
    eq(cfg.phases[0].a, '2026-01-05');
    eq(cfg.phases[0].b, '');
    eq(cfg.phases[0].lb, ['d00000000000000000000032']);
    eq(cfg.hpd, 8);
  });

  /* ------------------------------------------------- labels and filters */

  test('automatic recognition of work-phase labels', function () {
    var cfg = cfg0();
    eq(B.labelPhases(cfg, [L32]), [F['3.2']]);
    eq(B.labelPhases(cfg, [L41, LX, L32]), [F['3.2'], F['4.1']], 'case/spacing ignored, config order');
    eq(B.labelPhases(cfg, [LX]), []);
    eq(B.labelPhases(cfg, [lbl('d00000000000000000000099', 'Werk 3.21')]), [], 'no partial match');
    cfg.phases[0].lb = [LX.id];
    eq(B.labelPhases(cfg, [L32]), [], 'explicit mapping overrides name matching');
    eq(B.labelPhases(cfg, [LX]), [F['3.2']]);
  });

  test('multiple-label filter with OR and AND', function () {
    var cfg = cfg0();
    var a = rec(cfg, [L32], card(full({ edgar: 1 })));
    var b = rec(cfg, [L33], card(full({ edgar: 2 })));
    var c = rec(cfg, [L32, L33], card(full({ edgar: 4 })));
    var orAgg = B.aggregate(cfg, [a, b, c], { labels: [L32.id, L33.id], labelMode: 'or' });
    eq(orAgg.cards.length, 3);
    eq(orAgg.total, 7, 'card with both labels counted once');
    var andAgg = B.aggregate(cfg, [a, b, c], { labels: [L32.id, L33.id], labelMode: 'and' });
    eq(andAgg.cards.length, 1);
    eq(andAgg.total, 4);
  });

  test('aggregation without duplicate counting', function () {
    var cfg = cfg0();
    var recs = [
      rec(cfg, [L32, L33, L41], card(full({ edgar: 10, ext: 5 }))),
      rec(cfg, [L32], card(full({ kevin: 3 })))
    ];
    var agg = B.aggregate(cfg, recs, {});
    eq(agg.total, 18);
    eq(agg.internal, 13);
    eq(agg.external, 5);
    eq(agg.byPerson.p1.sum, 10);
    eq(agg.byStage.s5.sum, 18);
  });

  test('filters: list, person, stage, internal/external, responsibility, delivery subphase, status', function () {
    var cfg = cfg0();
    var r1 = rec(cfg, [L32], card({ p1: { s5: 2, s6: 3 }, p4: { s5: 7 } }), { members: [{ fullName: 'Anna' }] });
    var r2 = rec(cfg, [L33], card(full({ kevin: 4 })), { idList: 'a00000000000000000000002' });
    var r3 = rec(cfg, [], M.emptyCard());
    var all = [r1, r2, r3];
    eq(B.aggregate(cfg, all, { lists: ['a00000000000000000000002'] }).total, 4);
    eq(B.aggregate(cfg, all, { people: ['p1'] }).total, 5);
    eq(B.aggregate(cfg, all, { stages: ['s6'] }).total, 3);
    eq(B.aggregate(cfg, all, { kind: 'ext' }).total, 7);
    eq(B.aggregate(cfg, all, { kind: 'int' }).total, 9);
    eq(B.aggregate(cfg, all, { resp: ['Anna'] }).cards.length, 1);
    eq(B.aggregate(cfg, all, { resp: [''] }).cards.length, 2, '"not set" option');
    eq(B.aggregate(cfg, all, { del: ['3.3'] }).total, 4);
    var agg = B.aggregate(cfg, all, {});
    eq(agg.noEstimate.length, 1);
    eq(agg.incomplete.length, 1);
    eq(B.aggregate(cfg, all, { status: ['none'] }).cards.length, 1);
  });

  test('responsibility and delivery subphase from custom fields', function () {
    var cfg = cfg0();
    cfg.resp = { src: 'field', cf: 'cf0000000000000000000001' };
    cfg.del = { src: 'field', cf: 'cf0000000000000000000002' };
    var ctx = { lists: [], customFields: [
      { id: 'cf0000000000000000000001', type: 'list', options: [{ id: 'op1', value: { text: 'Team X' } }] },
      { id: 'cf0000000000000000000002', type: 'text' }
    ] };
    var r = B.cardRecord(cfg, { id: 'x', name: 'n', idList: '', labels: [], members: [], customFieldItems: [
      { idCustomField: 'cf0000000000000000000001', idValue: 'op1' },
      { idCustomField: 'cf0000000000000000000002', value: { text: '4.1' } }
    ] }, null, ctx);
    eq(r.resp, ['Team X']);
    eq(r.del, ['4.1']);
  });

  /* ---------------------------------------------------------- allocation */

  test('single work-phase label: automatic allocation', function () {
    var cfg = cfg0();
    var r = rec(cfg, [L33], card(full({ edgar: 6 })));
    var st = B.allocState(cfg, r, 'p1');
    eq(st.status, 'auto');
    eq(st.alloc, { f11: 6 });
    var plan = B.planning(cfg, [r]);
    eq(plan.planned.p1.f11, 6);
    eq(plan.unallocated.p1, 0);
  });

  test('multiple work-phase labels: unallocated until the user distributes', function () {
    var cfg = cfg0();
    var r = rec(cfg, [L32, L33], card(full({ edgar: 10 })));
    var st = B.allocState(cfg, r, 'p1');
    eq(st.status, 'multi');
    eq(st.unallocated, 10);
    var plan = B.planning(cfg, [r]);
    eq(plan.planned.p1.f10, 0, 'not assigned to every phase');
    eq(plan.planned.p1.f11, 0, 'not split equally by itself');
    eq(plan.unallocated.p1, 10);
  });

  test('manual allocation for multiple labels', function () {
    var cfg = cfg0();
    var data = card(full({ edgar: 10 }));
    data = M.applyOp(data, { k: 'a', p: 'p1', h: { f10: 4, f11: 6 }, b: 10 });
    var r = rec(cfg, [L32, L33], data);
    var st = B.allocState(cfg, r, 'p1');
    eq(st.status, 'ok');
    var plan = B.planning(cfg, [r]);
    eq([plan.planned.p1.f10, plan.planned.p1.f11, plan.unallocated.p1], [4, 6, 0]);
    ok(B.isConfirmed('ok') && B.isConfirmed('auto') && !B.isConfirmed('multi'));
  });

  test('no work-phase label: unallocated', function () {
    var cfg = cfg0();
    var r = rec(cfg, [LX], card(full({ kevin: 3 })));
    eq(B.allocState(cfg, r, 'p3').status, 'nolabel');
    eq(B.planning(cfg, [r]).unallocated.p3, 3);
  });

  test('partially allocated work shows the unallocated rest', function () {
    var cfg = cfg0();
    var data = M.applyOp(card(full({ edgar: 10 })), { k: 'a', p: 'p1', h: { f10: 4 }, b: 10 });
    var r = rec(cfg, [L32, L33], data);
    var st = B.allocState(cfg, r, 'p1');
    eq([st.status, st.allocated, st.unallocated], ['partial', 4, 6]);
  });

  test('estimate changed after scheduling: flagged, never adjusted', function () {
    var cfg = cfg0();
    var data = M.applyOp(card(full({ edgar: 10 })), { k: 'a', p: 'p1', h: { f10: 4, f11: 6 }, b: 10 });
    data = M.applyOp(data, { k: 'e', p: 'p1', s: 's5', v: 12 });
    var st = B.allocState(cfg, rec(cfg, [L32, L33], data), 'p1');
    eq(st.status, 'changed');
    eq(st.alloc, { f10: 4, f11: 6 }, 'allocation untouched');
    eq(st.unallocated, 2);
    eq(data.a.p.p1.b, 10);
  });

  test('allocation conflict: more allocated than estimated', function () {
    var cfg = cfg0();
    var data = M.applyOp(card(full({ edgar: 10 })), { k: 'a', p: 'p1', h: { f10: 4, f11: 6 }, b: 10 });
    data = M.applyOp(data, { k: 'e', p: 'p1', s: 's5', v: 7 });
    var st = B.allocState(cfg, rec(cfg, [L32, L33], data), 'p1');
    eq(st.status, 'conflict');
    eq(st.over, 3);
    eq(st.allocated, 10, 'conflict is reported, not resolved silently');
    eq(B.validateAlloc({ f10: 4, f11: 6 }, 7).err, 'over');
    ok(B.validateAlloc({ f10: 4, f11: 3 }, 7).ok);
    eq(B.validateAlloc({ f10: -1 }, 7).err, 'invalid');
  });

  test('explicit allocation overrides automatic allocation for a single label', function () {
    var cfg = cfg0();
    var data = M.applyOp(card(full({ edgar: 10 })), { k: 'a', p: 'p1', h: { f10: 5 }, b: 10 });
    var st = B.allocState(cfg, rec(cfg, [L32], data), 'p1');
    eq([st.type, st.status, st.unallocated], ['manual', 'partial', 5]);
  });

  test('removing a work-phase label keeps allocations and warns', function () {
    var cfg = cfg0();
    var data = M.applyOp(card(full({ edgar: 10 })), { k: 'a', p: 'p1', h: { f10: 4, f11: 6 }, b: 10 });
    var r = rec(cfg, [L32], data);   // label 3.3 removed from the card
    var st = B.allocState(cfg, r, 'p1');
    eq(st.status, 'label');
    eq(st.labelGone, ['f11']);
    eq(st.alloc, { f10: 4, f11: 6 });
    var plan = B.planning(cfg, [r]);
    eq(plan.planned.p1.f11, 6, 'still counted where it was planned');
    eq(r.data.a.p.p1.h.f11, 6, 'nothing deleted');
  });

  test('changing the label mapping reports lost label links', function () {
    var cfg = cfg0();
    var data = M.applyOp(card(full({ edgar: 10 })), { k: 'a', p: 'p1', h: { f10: 4, f11: 6 }, b: 10 });
    var r = rec(cfg, [L32, L33], data);
    var next = M.clone(cfg);
    next.phases[1].lb = [LX.id];
    eq(B.configImpact(cfg, next, [r]).labelLost, 1);
  });

  test('moving allocated hours between subphases', function () {
    eq(B.moveHours({ f10: 4, f11: 6 }, 'f11', 'f10', 2), { f10: 6, f11: 4 });
    eq(B.moveHours({ f10: 4 }, 'f10', 'f11', 9), { f11: 4 }, 'clamped, source removed when empty');
    eq(B.splitEqual(10, ['f10', 'f11', 'f12']), { f10: 3.34, f11: 3.33, f12: 3.33 });
  });

  test('allocations are stored separately from estimates', function () {
    var data = M.applyOp(card({ p1: { s5: 3 } }), { k: 'a', p: 'p1', h: { f10: 3, f11: 0 }, b: 3 });
    eq(data.e, { p1: { s5: 3 } });
    eq(data.a, { v: 1, p: { p1: { h: { f10: 3 }, b: 3 } } });
    data = M.applyOp(data, { k: 'a', p: 'p1', h: null });
    eq(data.a, undefined);
    eq(data.e, { p1: { s5: 3 } });
  });

  /* ------------------------------------------------------------ capacity */

  test('capacity calculations', function () {
    var cfg = cfg0();
    cfg.cap = { p1: { f10: 40, f11: 10 } };
    var b = B.balance(cfg, 'p1', 'f10', 30);
    eq([b.cap, b.planned, b.balance, b.over], [40, 30, 10, false]);
    eq(b.pct, 0.75);
    var over = B.balance(cfg, 'p1', 'f11', 12.5);
    eq([over.balance, over.over], [-2.5, true]);
    var tot = B.sumBalances([b, over]);
    eq([tot.cap, tot.planned, tot.balance, tot.over], [50, 42.5, 7.5, false]);
  });

  test('unconfigured capacity is never reported as a shortage', function () {
    var cfg = cfg0();
    var b = B.balance(cfg, 'p1', 'f10', 80);
    eq([b.cap, b.balance, b.pct, b.over], [null, null, null, false]);
    var tot = B.sumBalances([b, B.balance(cfg, 'p1', 'f11', 5)]);
    eq([tot.cap, tot.over, tot.planned], [null, false, 85]);
  });

  test('overallocated capacity with partially configured capacity', function () {
    var cfg = cfg0();
    cfg.cap = { p1: { f10: 0 } };
    var b = B.balance(cfg, 'p1', 'f10', 2);
    ok(b.over);
    eq(b.pct, Infinity);
    var tot = B.sumBalances([b, B.balance(cfg, 'p1', 'f11', 50)]);
    ok(tot.partial, 'planned hours without capacity are flagged');
    eq(tot.balance, -2, 'only cells with capacity count in the balance');
  });

  test('external workload is separate from internal capacity', function () {
    var cfg = cfg0();
    ok(!B.inCapacity(cfg, M.byId(cfg.people, 'p4')));
    ok(B.inCapacity(cfg, M.byId(cfg.people, 'p1')));
    cfg.xc = 1;
    ok(B.inCapacity(cfg, M.byId(cfg.people, 'p4')));
  });

  test('working days between dates', function () {
    eq(B.workdays('2026-01-05', '2026-01-09'), 5);
    eq(B.workdays('2026-01-05', '2026-01-18'), 10);
    eq(B.workdays('2026-01-10', '2026-01-11'), 0);
    eq(B.workdays('', '2026-01-11'), null);
    eq(B.workdays('2026-02-01', '2026-01-01'), null);
  });

  /* ----------------------------------------------------------------- CSV */

  test('CSV: card export with Dutch separators and estimate states', function () {
    WM.i18n.setLanguage('nl');
    var cfg = cfg0();
    var r = rec(cfg, [L32], card({ p1: { s5: 1.5, s6: 'na' } }), { name: '=HYPERLINK("x")' });
    var csv = C.cardCsv(cfg, r, WM.ui.csvLabels(), 'nl');
    var lines = csv.replace('﻿', '').trim().split('\r\n');
    eq(lines.length, 1 + 20);
    ok(lines[0].indexOf('Kaart-ID;Kaartnaam;Kaart-URL') >= 0, 'header');
    ok(lines[1].indexOf(';1,5;geschat') >= 0, 'decimal comma: ' + lines[1]);
    ok(lines[2].indexOf(';;n.v.t.') >= 0, 'n/a is not a number');
    ok(lines[3].indexOf(';;ontbreekt') >= 0, 'missing is empty, not zero');
    ok(lines[1].indexOf('"\'=HYPERLINK(""x"")"') >= 0, 'formula injection neutralised and quoted: ' + lines[1]);
    ok(lines[1].indexOf('3.2') >= 0, 'delivery subphase from labels');
  });

  test('CSV: overview export respects filters', function () {
    WM.i18n.setLanguage('en');
    var cfg = cfg0();
    var recs = [rec(cfg, [L32], card(full({ edgar: 2, ext: 3 }))), rec(cfg, [L33], card(full({ kevin: 4 })))];
    var agg = B.aggregate(cfg, recs, { labels: [L32.id], kind: 'ext', stages: [ST[0]] });
    var csv = C.overviewCsv(cfg, agg, WM.ui.csvLabels(), 'en');
    var lines = csv.replace('﻿', '').trim().split('\r\n');
    eq(lines.length, 2, 'one card, one external person, one stage');
    ok(/,Extern,external,Brainstorm,3,estimated$/.test(lines[1]), lines[1]);
  });

  test('CSV: planning export keeps allocations, unallocated hours and capacity distinguishable', function () {
    WM.i18n.setLanguage('en');
    var cfg = cfg0();
    cfg.cap = { p1: { f10: 10 } };
    var data = M.applyOp(card(full({ edgar: 10 })), { k: 'a', p: 'p1', h: { f10: 4 }, b: 10 });
    var plan = B.planning(cfg, [rec(cfg, [L32, L33], data)]);
    var csv = C.planningCsv(cfg, plan, WM.ui.csvLabels(), 'en');
    var lines = csv.replace('﻿', '').trim().split('\r\n');
    var types = lines.slice(1).map(function (l) { return l.split(',')[0]; });
    eq(types.filter(function (x) { return x === 'allocation'; }).length, 1);
    eq(types.filter(function (x) { return x === 'unallocated'; }).length, 1);
    eq(types.filter(function (x) { return x === 'capacity'; }).length, 15, '3 internal people × 5 subphases');
    var alloc = lines[types.indexOf('allocation') + 1].split(',');
    eq(alloc.slice(-8), ['3.2', '4', 'manual', '', 'Partly allocated', '10', '4', '6']);
    var un = lines[types.indexOf('unallocated') + 1].split(',');
    eq(un.slice(-5)[0], '6', 'unallocated hours (indexed from the end: the subphase column is quoted)');
    WM.i18n.setLanguage('nl');
  });

  /* --------------------------------------------------- storage (mocked) */

  test('data persistence: ops are written and read back', function () {
    var t = new MockTrello();
    return S.commitCardOps(t, [{ k: 'e', p: 'p1', s: 's5', v: 2.5, o: null }, { k: 'e', p: 'p1', s: 's6', v: 0, o: null }]).then(function (res) {
      eq(res.conflicts, []);
      eq(t.rawGet('card', M.CARD_KEY), { v: 1, e: { p1: { s5: 2.5, s6: 0 } } });
      return S.loadCard(t);
    }).then(function (c) {
      eq(M.getCell(c, 'p1', 's6'), 0, 'zero survives');
      eq(M.getCell(c, 'p1', 's7'), null, 'empty stays empty');
    });
  });

  test('concurrent edit of another cell is merged, not overwritten', function () {
    // The user loaded the card when only p1/s5 existed; meanwhile someone else added p3/s9.
    var t = new MockTrello();
    t.rawSet('card', M.CARD_KEY, { v: 1, e: { p1: { s5: 1 }, p3: { s9: 8 } } });
    return S.commitCardOps(t, [{ k: 'e', p: 'p1', s: 's7', v: 3, o: null }]).then(function (res) {
      eq(res.conflicts, []);
      eq(t.rawGet('card', M.CARD_KEY).e, { p1: { s5: 1, s7: 3 }, p3: { s9: 8 } }, 'latest data is read before writing');
    });
  });

  test('concurrent edit of the same cell is reported, not overwritten', function () {
    var t = new MockTrello();
    t.rawSet('card', M.CARD_KEY, { v: 1, e: { p1: { s5: 5 } } });   // someone changed 1 -> 5 after we loaded
    return S.commitCardOps(t, [
      { k: 'e', p: 'p1', s: 's5', v: 2, o: 1 },
      { k: 'e', p: 'p1', s: 's6', v: 3, o: null }
    ]).then(function (res) {
      eq(res.conflicts.length, 1);
      eq(t.rawGet('card', M.CARD_KEY).e.p1, { s5: 5, s6: 3 });
    });
  });

  test('lost update after writing is detected and re-applied', function () {
    var t = new MockTrello();
    var undo = 1;
    var origSet = t.set.bind(t);
    t.set = function (scope, vis, key, value) {
      return origSet(scope, vis, key, value).then(function () {
        if (undo-- > 0) t.rawSet('card', M.CARD_KEY, { v: 1, e: { p3: { s9: 1 } } });   // other write lands after ours
      });
    };
    return S.commitCardOps(t, [{ k: 'e', p: 'p1', s: 's5', v: 2 }]).then(function () {
      eq(t.rawGet('card', M.CARD_KEY).e, { p3: { s9: 1 }, p1: { s5: 2 } });
      eq(t.sets, 2);
    });
  });

  test('save failures are reported: permission, size, Trello error', function () {
    var t = new MockTrello({ writable: false });
    return S.commitCardOps(t, [{ k: 'e', p: 'p1', s: 's5', v: 1 }]).then(function () { throw new Error('should fail'); }, function (err) {
      eq(err.code, 'no-permission');
      var t2 = new MockTrello();
      t2.failSet = function () { return new Error('network down'); };
      return S.commitCardOps(t2, [{ k: 'e', p: 'p1', s: 's5', v: 1 }]);
    }).then(function () { throw new Error('should fail'); }, function (err) {
      eq(err.message, 'network down');
      eq(S.errorMessage(err), WM.i18n.t('error.generic'));
      var t3 = new MockTrello();
      var ops = [];
      for (var i = 0; i < 300; i++) ops.push({ k: 'e', p: 'p' + (100 + i), s: 's5', v: 12345.25 });
      return S.commitCardOps(t3, ops);
    }).then(function () { throw new Error('should fail'); }, function (err) {
      eq(err.code, 'too-large');
    });
  });

  test('allocation writes to another card (board view) use the card id as scope', function () {
    var t = new MockTrello();
    var other = 'e00000000000000000000777';
    t.rawSet(other, M.CARD_KEY, { v: 1, e: { p1: { s5: 10 } } });
    return S.commitCardOps(t, [{ k: 'a', p: 'p1', h: { f10: 4, f11: 6 }, b: 10, o: null }], other).then(function (res) {
      eq(res.card.a.p.p1.h, { f10: 4, f11: 6 });
      eq(t.rawGet(other, M.CARD_KEY).e, { p1: { s5: 10 } }, 'estimates untouched');
      eq(t.rawGet('card', M.CARD_KEY), null, 'card in context untouched');
      // a second editor that saw no allocation now conflicts instead of overwriting
      return S.commitCardOps(t, [{ k: 'a', p: 'p1', h: { f10: 10 }, b: 10, o: null }], other);
    }).then(function (res) {
      eq(res.conflicts.length, 1);
      eq(t.rawGet(other, M.CARD_KEY).a.p.p1.h, { f10: 4, f11: 6 });
    });
  });

  test('board loading reads every visible card once', function () {
    var cards = [];
    for (var i = 0; i < 25; i++) cards.push({ id: 'e' + String(i).padStart(23, '0'), name: 'T' + i, idList: 'a00000000000000000000001', labels: [], members: [] });
    cards.push({ id: 'e99999999999999999999999', name: 'archived', closed: true, idList: 'a00000000000000000000001', labels: [] });
    var t = new MockTrello({ cards: cards });
    t.rawSet(cards[3].id, M.CARD_KEY, { v: 1, e: { p1: { s5: 4 } } });
    var progress = 0;
    return S.loadBoard(t, function (d) { progress = d; }).then(function (b) {
      eq(b.cards.length, 25, 'archived card excluded');
      eq(progress, 25);
      eq(b.cards[3].data, { v: 1, e: { p1: { s5: 4 } } });
      eq(t.gets, 25);
    });
  });

  test('capacity ops: saved, conflicts detected, survive a settings save', function () {
    var t = new MockTrello();
    var cfg = cfg0();
    cfg.rev = 1;
    t.rawSet('board', M.CONFIG_KEY, cfg);
    return S.commitCapOps(t, [{ p: 'p1', f: 'f10', v: 40, o: null }]).then(function (res) {
      eq(res.config.cap, { p1: { f10: 40 } });
      return S.commitCapOps(t, [{ p: 'p1', f: 'f10', v: 30, o: null }]);   // stale view
    }).then(function (res) {
      eq(res.conflicts.length, 1);
      eq(t.rawGet('board', M.CONFIG_KEY).cap.p1.f10, 40);
      var edited = M.clone(cfg);   // settings editor opened before the capacity edit
      edited.people[0].n = 'Edgar 2';
      return S.saveConfig(t, edited, 1);
    }).then(function (saved) {
      eq(saved.rev, 2);
      eq(saved.people[0].n, 'Edgar 2');
      eq(saved.cap, { p1: { f10: 40 } }, 'capacity kept');
    });
  });

  test('settings save is refused when someone else saved first', function () {
    var t = new MockTrello();
    var cfg = cfg0();
    cfg.rev = 3;
    t.rawSet('board', M.CONFIG_KEY, cfg);
    return S.saveConfig(t, cfg, 2).then(function () { throw new Error('should fail'); }, function (err) {
      eq(err.code, 'conflict');
      eq(t.rawGet('board', M.CONFIG_KEY).rev, 3);
    });
  });

  test('storage size of a full card stays well within the Trello limit', function () {
    var cfg = cfg0();
    var c = M.emptyCard();
    M.people(cfg).forEach(function (p) {
      M.stages(cfg).forEach(function (s) { c = M.applyOp(c, { k: 'e', p: p.id, s: s.id, v: 123.75 }); });
      c = M.applyOp(c, { k: 'a', p: p.id, h: { f10: 100.25, f11: 100.25, f12: 100.25, f13: 100.25, f14: 395 }, b: 618.75 });
    });
    ok(M.size({ wmd: c }) < 1200, 'size ' + M.size(c));
    var big = cfg0();
    big.cap = {};
    M.people(big).forEach(function (p) { big.cap[p.id] = {}; M.phases(big).forEach(function (f) { big.cap[p.id][f.id] = 480.5; }); });
    big.phases.forEach(function (f) { f.a = '2026-01-05'; f.b = '2026-03-27'; f.lb = ['d00000000000000000000032']; });
    ok(M.size(big) < 2000, 'config size ' + M.size(big));
  });

  /* ---------------------------------------------------------------- i18n */

  test('every language has exactly the same keys as Dutch', function () {
    var base = WM.i18n.keys('nl').sort();
    WM.i18n.languages().forEach(function (l) { eq(WM.i18n.keys(l.code).sort(), base, 'keys of ' + l.code); });
  });

  test('every translation key used in the code exists', function () {
    var used = window.WM_USED_KEYS || [];
    var missing = used.filter(function (k) { return WM.i18n.keys('nl').indexOf(k) < 0; });
    eq(missing, []);
  });

  /* -------------------------------------------------------------- runner */

  function run(i) {
    if (i >= queue.length) return Promise.resolve();
    var tc = queue[i];
    return Promise.resolve().then(tc.fn).then(function () {
      results.push({ name: tc.name, ok: true });
    }, function (err) {
      results.push({ name: tc.name, ok: false, err: String(err && err.message || err) });
    }).then(function () { return run(i + 1); });
  }

  run(0).then(function () {
    var failed = results.filter(function (r) { return !r.ok; });
    var out = document.getElementById('results');
    results.forEach(function (r) {
      var li = document.createElement('li');
      li.textContent = (r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.ok ? '' : ' — ' + r.err);
      li.className = r.ok ? 'pass' : 'fail';
      out.appendChild(li);
    });
    var sum = document.getElementById('summary');
    sum.textContent = 'RESULT: ' + (results.length - failed.length) + '/' + results.length + ' passed';
    sum.className = failed.length ? 'fail' : 'pass';
  });
})();
