/*
 * Small DOM helpers shared by the iframe pages.
 *
 * All user-provided text (names of people, stages, subphases, cards, labels)
 * is inserted with textContent / setAttribute – never via innerHTML – so it
 * cannot inject markup or script.
 */
(function (root) {
  'use strict';
  var WM = root.WM = root.WM || {};

  /* h('button', { class: 'x', onclick: fn, 'aria-label': 'y' }, ['text', node]) */
  function h(tag, props, children) {
    var el = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var val = props[key];
        if (val === undefined || val === null || val === false) return;
        if (key.slice(0, 2) === 'on' && typeof val === 'function') {
          el.addEventListener(key.slice(2), val);
        } else if (key === 'class') {
          el.className = val;
        } else if (key === 'checked' || key === 'disabled' || key === 'value' || key === 'indeterminate' || key === 'open') {
          el[key] = val;
        } else if (key === 'text') {
          el.textContent = val;
        } else {
          el.setAttribute(key, val === true ? '' : String(val));
        }
      });
    }
    append(el, children);
    return el;
  }

  function append(el, children) {
    if (children === undefined || children === null || children === false) return;
    if (!Array.isArray(children)) children = [children];
    children.forEach(function (c) {
      if (c === undefined || c === null || c === false) return;
      if (Array.isArray(c)) { append(el, c); return; }
      el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    });
  }

  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }

  function cssEscape(s) {
    return root.CSS && root.CSS.escape ? root.CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&');
  }

  /*
   * Re-render while keeping keyboard focus on the "same" control
   * (data-focus-key), including text being typed and the caret position.
   */
  function rerender(container, build) {
    var active = document.activeElement;
    var key = active && active.getAttribute && active.getAttribute('data-focus-key');
    var typed = null;
    if (key && active.tagName === 'INPUT' && active.type === 'text' && active.getAttribute('data-dirty') === '1') {
      typed = { value: active.value, start: active.selectionStart, end: active.selectionEnd };
    }
    var openDetails = [];
    container.querySelectorAll('details[open][data-focus-key]').forEach(function (d) {
      openDetails.push(d.getAttribute('data-focus-key'));
    });
    var scroll = [];
    container.querySelectorAll('[data-keep-scroll]').forEach(function (el) {
      scroll.push([el.getAttribute('data-keep-scroll'), el.scrollLeft, el.scrollTop]);
    });
    clear(container);
    append(container, build());
    openDetails.forEach(function (k) {
      var d = container.querySelector('details[data-focus-key="' + cssEscape(k) + '"]');
      if (d) d.open = true;
    });
    scroll.forEach(function (s) {
      var el = container.querySelector('[data-keep-scroll="' + cssEscape(s[0]) + '"]');
      if (el) { el.scrollLeft = s[1]; el.scrollTop = s[2]; }
    });
    if (key) {
      var again = container.querySelector('[data-focus-key="' + cssEscape(key) + '"]');
      if (again) {
        if (typed) {
          again.value = typed.value;
          again.setAttribute('data-dirty', '1');
        }
        again.focus();
        if (typed && again.setSelectionRange) {
          try { again.setSelectionRange(typed.start, typed.end); } catch (e) { /* ignore */ }
        }
      }
    }
  }

  /* Browser-local preferences (never project data). Fails silently if storage is blocked. */
  function getPref(key, fallback) {
    try {
      var raw = root.localStorage.getItem('wm.' + key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }
  function setPref(key, value) {
    try { root.localStorage.setItem('wm.' + key, JSON.stringify(value)); } catch (e) { /* ignore */ }
  }
  function getSession(key) {
    try {
      var raw = root.sessionStorage.getItem('wm.' + key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function setSession(key, value) {
    try {
      if (value === null) root.sessionStorage.removeItem('wm.' + key);
      else root.sessionStorage.setItem('wm.' + key, JSON.stringify(value));
    } catch (e) { /* ignore */ }
  }

  /* Hours formatted for the current language; "≥" when the value is only partly known. */
  function hours(v, partial) {
    var M = WM.model;
    var tr = WM.i18n.t;
    if (v === M.NA) return tr('value.na');
    var s = M.formatHours(v, WM.i18n.current === 'en' ? '.' : ',');
    return partial ? '≥ ' + s : s;
  }

  function pct(p) {
    if (p === null || p === undefined) return '';
    if (!isFinite(p)) return '∞';
    return Math.round(p * 100) + '%';
  }

  /*
   * Multi-select dropdown built on <details>: options [{ value, label }],
   * selected values array, onChange(newValues).
   */
  function multiSelect(opts) {
    var tr = WM.i18n.t;
    var selected = opts.selected || [];
    var summary = selected.length
      ? (selected.length === 1
        ? (opts.options.filter(function (o) { return o.value === selected[0]; })[0] || { label: '1' }).label
        : tr('filter.nSelected', { count: selected.length }))
      : (opts.emptyText || tr('filter.all'));
    var list = h('ul', { class: 'wm-ms-list' }, opts.options.map(function (o) {
      return h('li', null, h('label', { class: 'wm-ms-option' }, [
        h('input', {
          type: 'checkbox',
          checked: selected.indexOf(o.value) >= 0,
          onchange: function (e) {
            var next = selected.filter(function (v) { return v !== o.value; });
            if (e.target.checked) next.push(o.value);
            opts.onChange(next);
          }
        }),
        o.swatch ? h('span', { class: 'wm-swatch wm-label-' + o.swatch, 'aria-hidden': 'true' }) : null,
        h('span', null, o.label)
      ]));
    }));
    return h('details', { class: 'wm-ms' + (selected.length ? ' wm-ms-active' : ''), 'data-focus-key': 'ms-' + opts.key }, [
      h('summary', { class: 'wm-ms-summary', 'aria-label': opts.label + ': ' + summary }, [
        h('span', { class: 'wm-ms-label' }, opts.label + ': '),
        h('span', { class: 'wm-ms-value' }, summary)
      ]),
      h('div', { class: 'wm-ms-panel' }, [
        opts.extra || null,
        opts.options.length ? list : h('p', { class: 'wm-help' }, tr('filter.noOptions')),
        selected.length ? h('button', { type: 'button', class: 'wm-link-btn', onclick: function () { opts.onChange([]); } }, tr('filter.clear')) : null
      ])
    ]);
  }

  /* Close open dropdowns when clicking elsewhere. */
  if (root.document) {
    root.document.addEventListener('click', function (e) {
      root.document.querySelectorAll('details.wm-ms[open]').forEach(function (d) {
        if (!d.contains(e.target)) d.open = false;
      });
    });
  }

  /* Shared hover tooltip for charts. */
  var tipEl = null;
  function tooltip(target, text) {
    function show(e) {
      if (!tipEl) {
        tipEl = h('div', { class: 'wm-tooltip', role: 'tooltip' });
        document.body.appendChild(tipEl);
      }
      tipEl.textContent = text;
      tipEl.style.display = 'block';
      move(e);
    }
    function move(e) {
      if (!tipEl) return;
      var x = e.clientX + 12, y = e.clientY + 12;
      var w = tipEl.offsetWidth, hh = tipEl.offsetHeight;
      if (x + w > root.innerWidth - 4) x = e.clientX - w - 12;
      if (y + hh > root.innerHeight - 4) y = e.clientY - hh - 12;
      tipEl.style.left = x + 'px';
      tipEl.style.top = y + 'px';
    }
    function hide() { if (tipEl) tipEl.style.display = 'none'; }
    target.addEventListener('mouseenter', show);
    target.addEventListener('mousemove', move);
    target.addEventListener('mouseleave', hide);
    target.addEventListener('focus', function () {
      var r = target.getBoundingClientRect();
      show({ clientX: r.left, clientY: r.bottom });
    });
    target.addEventListener('blur', hide);
    return target;
  }

  /* Offer a file download; returns false if the browser blocks it. */
  function download(filename, text, mime) {
    try {
      var blob = new Blob([text], { type: mime || 'text/csv;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = h('a', { href: url, download: filename, style: 'display:none' });
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1000);
      return true;
    } catch (e) {
      return false;
    }
  }

  function copyText(text, textarea) {
    function fallback() {
      if (!textarea) return false;
      textarea.focus();
      textarea.select();
      try { return document.execCommand('copy'); } catch (e) { return false; }
    }
    if (root.navigator && navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, fallback);
    }
    return Promise.resolve(fallback());
  }

  /* An export panel: download button, copy button and a read-only preview (fallback when downloads are blocked). */
  function exportPanel(filename, text, onClose) {
    var tr = WM.i18n.t;
    var ta = h('textarea', { class: 'wm-input wm-mono wm-export-text', rows: 6, readonly: true, 'aria-label': tr('export.preview') });
    ta.value = text;
    var status = h('span', { class: 'wm-status', role: 'status', 'aria-live': 'polite' });
    var lines = text.split('\r\n').length - 2;
    return h('div', { class: 'wm-export' }, [
      h('div', { class: 'wm-export-actions' }, [
        h('button', {
          type: 'button', class: 'wm-btn wm-btn-primary',
          onclick: function () { if (!download(filename, text)) status.textContent = tr('export.blocked'); }
        }, tr('export.download')),
        h('button', {
          type: 'button', class: 'wm-btn',
          onclick: function () {
            Promise.resolve(copyText(text, ta)).then(function (ok) { status.textContent = ok ? tr('export.copied') : tr('export.copyFailed'); });
          }
        }, tr('export.copy')),
        onClose ? h('button', { type: 'button', class: 'wm-btn', onclick: onClose }, tr('action.close')) : null,
        h('span', { class: 'wm-help' }, tr('export.rows', { count: Math.max(0, lines) })),
        status
      ]),
      ta
    ]);
  }

  function dateStamp() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  /* Translated header and value labels for the CSV builders (WM.csv). */
  function csvLabels() {
    var tr = WM.i18n.t;
    var C = WM.csv;
    var out = {};
    C.EST_HEADER.concat(C.PLAN_HEADER).forEach(function (k) { out['h.' + k] = tr('csv.h.' + k); });
    ['internal', 'external', 'missing', 'na', 'estimate', 'yes', 'no',
      'type.estimate', 'type.allocation', 'type.unallocated', 'type.capacity',
      'alloc.auto', 'alloc.manual', 'alloc.none', 'alloc.phase'].forEach(function (k) { out[k] = tr('csv.' + k); });
    ['ok', 'auto', 'none', 'nolabel', 'multi', 'partial', 'changed', 'label', 'conflict', 'phase', 'phaseun', 'migrate'].forEach(function (s) {
      out['status.' + s] = tr('alloc.status.' + s);
    });
    ['phase', 'legacy', 'migrate', 'kept'].forEach(function (s) { out['source.' + s] = tr('alloc.source.' + s); });
    return out;
  }

  WM.ui = {
    csvLabels: csvLabels,
    h: h,
    append: append,
    clear: clear,
    rerender: rerender,
    getPref: getPref,
    setPref: setPref,
    getSession: getSession,
    setSession: setSession,
    hours: hours,
    pct: pct,
    multiSelect: multiSelect,
    tooltip: tooltip,
    download: download,
    copyText: copyText,
    exportPanel: exportPanel,
    dateStamp: dateStamp
  };
})(this);
