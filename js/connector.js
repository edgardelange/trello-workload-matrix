/*
 * Connector: registers the Power-Up capabilities with Trello.
 * Loaded by index.html, the "iframe connector URL" of the Power-Up.
 *
 * Capabilities: card-back-section (Workload Matrix), card-badges (one badge),
 * board-buttons (Workload Overview, Capacity Planning), show-settings.
 */
(function () {
  'use strict';
  var M = WM.model;
  var S = WM.store;
  var i18n = WM.i18n;
  var tr = i18n.t;

  var BASE = new URL('./', window.location.href).href;
  var ICON_GRAY = BASE + 'img/icon-gray.svg';
  var ICON_WHITE = BASE + 'img/icon-white.svg';

  function loadAll(t) {
    return Promise.all([S.loadConfig(t), S.loadCard(t), t.card('idList')]).then(function (res) {
      var cfg = res[0].config;
      i18n.setLanguage(cfg.lang);
      return { config: cfg, card: res[1], enabled: M.cardEnabled(cfg, res[2] && res[2].idList) };
    });
  }

  function openBoardView(tab) {
    return function (t) {
      return S.loadConfig(t).then(function (res) {
        i18n.setLanguage(res.config.lang);
        return t.modal({
          url: './board.html',
          title: tr('app.name'),
          fullscreen: true,
          args: { tab: tab }
        });
      });
    };
  }

  function badgeText(b) {
    var hours = M.formatHours(b.hours, i18n.current === 'en' ? '.' : ',');
    if (b.kind === 'none') return tr('badge.none');
    if (b.kind === 'incomplete') return tr('badge.incomplete', { hours: hours });
    return tr('badge.remaining', { hours: hours });
  }

  var BADGE_COLOR = { none: 'light-gray', incomplete: 'yellow', zero: 'green', complete: null };

  window.TrelloPowerUp.initialize({
    'card-back-section': function (t) {
      return loadAll(t).then(function (d) {
        if (!d.enabled) return undefined;
        return {
          title: tr('app.name'),
          icon: ICON_GRAY,
          content: { type: 'iframe', url: t.signUrl('./section.html'), height: 230 },
          action: {
            text: tr('section.exportAction'),
            callback: function (tt) {
              return tt.popup({ title: tr('export.cardTitle'), url: './card-export.html', height: 260 });
            }
          }
        };
      });
    },

    'card-badges': function (t) {
      return loadAll(t).then(function (d) {
        if (!d.enabled) return [];
        var b = M.badge(d.config, d.card);
        return [{ icon: ICON_GRAY, text: badgeText(b), color: BADGE_COLOR[b.kind] }];
      }).catch(function () { return []; });
    },

    'board-buttons': function (t) {
      return S.loadConfig(t).then(function (res) {
        i18n.setLanguage(res.config.lang);
        return [
          { icon: { dark: ICON_WHITE, light: ICON_GRAY }, text: tr('board.overview'), condition: 'signedIn', callback: openBoardView('overview') },
          { icon: { dark: ICON_WHITE, light: ICON_GRAY }, text: tr('board.planning'), condition: 'signedIn', callback: openBoardView('planning') }
        ];
      });
    },

    'show-settings': function (t) {
      return S.loadConfig(t).then(function (res) {
        i18n.setLanguage(res.config.lang);
        return t.popup({ title: tr('settings.title'), url: './settings-popup.html', height: 120 });
      });
    }
  });
})();
