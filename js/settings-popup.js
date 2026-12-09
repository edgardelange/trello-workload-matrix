/*
 * Small popup shown by "show-settings". Popups are narrow, so the settings
 * editor opens in a larger modal.
 */
(function () {
  'use strict';
  var i18n = WM.i18n;
  var t = window.TrelloPowerUp.iframe();

  function fit() { Promise.resolve(t.sizeTo('#wm-root')).catch(function () { /* ignore */ }); }

  document.getElementById('wm-open').addEventListener('click', function () {
    t.modal({ url: './settings.html', title: i18n.t('settings.title'), fullscreen: false, height: 720 });
  });

  WM.store.loadConfig(t).then(function (res) {
    i18n.setLanguage(res.config.lang);
  }).catch(function () { /* keep the default language */ }).then(function () {
    i18n.apply();
    fit();
  });
})();
