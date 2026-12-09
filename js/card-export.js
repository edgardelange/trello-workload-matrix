/*
 * Popup: CSV export of the workload of the current card.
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

  function fit() { Promise.resolve(t.sizeTo('#wm-root')).catch(function () { /* ignore */ }); }

  var cardP = t.card('id', 'name', 'url', 'idList', 'labels', 'members', 'customFieldItems')
    .catch(function () { return t.card('id', 'name', 'url', 'idList', 'labels', 'members'); });
  var boardP = t.board('customFields').catch(function () { return {}; });

  Promise.all([S.loadConfig(t), S.loadCard(t), cardP, t.lists('id', 'name'), boardP]).then(function (res) {
    var cfg = res[0].config;
    i18n.setLanguage(cfg.lang);
    var rec = B.cardRecord(cfg, res[2], res[1], { lists: res[3], customFields: (res[4] && res[4].customFields) || [] });
    var csv = WM.csv.cardCsv(cfg, rec, U.csvLabels(), i18n.current);
    var safeName = (rec.name || 'card').replace(/[^\w\-]+/g, '_').slice(0, 40);
    U.rerender(rootEl, function () {
      return [
        h('p', { class: 'wm-help' }, tr('export.cardHelp')),
        U.exportPanel('workload-' + safeName + '-' + U.dateStamp() + '.csv', csv)
      ];
    });
    fit();
  }).catch(function () {
    U.rerender(rootEl, function () { return h('p', { class: 'wm-error' }, tr('error.load')); });
    fit();
  });
})();
