/*
 * Minimal translation layer.
 *
 * Each language lives in its own file in js/locales/ and calls
 * WM.i18n.register('<code>', { name: '<native name>' }, { key: 'text' }).
 * To add a language: copy js/locales/nl.js, translate the values, and add a
 * <script> tag for the new file to every HTML page (see README.md).
 *
 * Placeholders use {name} syntax: t('summary', { done: 3, total: 8 }).
 */
(function (root) {
  'use strict';
  var WM = root.WM = root.WM || {};
  var FALLBACK = 'nl';
  var dicts = Object.create(null);
  var names = Object.create(null);
  var current = FALLBACK;

  function register(code, meta, dict) {
    dicts[code] = dict;
    names[code] = (meta && meta.name) || code;
  }

  function setLanguage(code) {
    current = dicts[code] ? code : FALLBACK;
    if (root.document) root.document.documentElement.lang = current;
    return current;
  }

  function t(key, params) {
    var s = (dicts[current] && dicts[current][key]);
    if (s == null) s = dicts[FALLBACK] && dicts[FALLBACK][key];
    if (s == null) s = key;
    if (params) {
      s = s.replace(/\{(\w+)\}/g, function (m, name) {
        return Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : m;
      });
    }
    return s;
  }

  /* Fill static markup: data-i18n="key" (text) and data-i18n-attr="attr:key;attr:key". */
  function apply(rootEl) {
    var scope = rootEl || root.document;
    scope.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    scope.querySelectorAll('[data-i18n-attr]').forEach(function (el) {
      el.getAttribute('data-i18n-attr').split(';').forEach(function (pair) {
        var parts = pair.split(':');
        if (parts.length === 2) el.setAttribute(parts[0].trim(), t(parts[1].trim()));
      });
    });
  }

  function languages() {
    return Object.keys(dicts).map(function (code) { return { code: code, name: names[code] }; });
  }

  WM.i18n = {
    register: register,
    setLanguage: setLanguage,
    t: t,
    apply: apply,
    languages: languages,
    keys: function (code) { return dicts[code] ? Object.keys(dicts[code]) : []; },
    get current() { return current; }
  };
})(this);
