/*
 * Minimal, dependency-free horizontal stacked bar chart (HTML, no canvas).
 *
 * - Series colours are categorical slots --wm-c1 … --wm-c8 assigned in fixed
 *   order by entity (never by rank); a 9th+ series uses the neutral "other"
 *   colour. Light and dark steps are defined in css/style.css.
 * - 2px surface gap between segments, 4px rounded data end, bars ≤ 18px.
 * - Legend for ≥ 2 series, value at the bar tip, hover/focus tooltip per
 *   segment. The tables next to the charts are the accessible table view.
 */
(function (root) {
  'use strict';
  var WM = root.WM = root.WM || {};

  function colorVar(slot) {
    return slot >= 0 && slot < 8 ? 'var(--wm-c' + (slot + 1) + ')' : 'var(--wm-c-other)';
  }

  /*
   * opts: { title, caption, series: [{ key, label, slot }],
   *         rows: [{ label, total, partial, values: { key: hours } }], empty }
   */
  function stackedBars(opts) {
    var U = WM.ui;
    var h = U.h;
    var tr = WM.i18n.t;
    var max = 0;
    opts.rows.forEach(function (r) { if (r.total > max) max = r.total; });
    var legend = opts.series.length >= 2 ? h('ul', { class: 'wm-legend', 'aria-label': tr('chart.legend') }, opts.series.map(function (s) {
      return h('li', null, [h('span', { class: 'wm-legend-key', style: 'background:' + colorVar(s.slot) }), s.label]);
    })) : null;

    var body;
    if (!max) {
      body = h('p', { class: 'wm-empty' }, opts.empty || tr('chart.empty'));
    } else {
      body = h('div', { class: 'wm-bars', role: 'list' }, opts.rows.map(function (r) {
        var segs = opts.series.filter(function (s) { return (r.values[s.key] || 0) > 0; });
        var track = h('div', { class: 'wm-bar-track' }, [
          h('div', { class: 'wm-bar', style: 'width:' + (r.total / max * 100).toFixed(2) + '%' }, segs.map(function (s) {
            var v = r.values[s.key];
            var text = r.label + ' · ' + s.label + ': ' + U.hours(v) + ' ' + tr('unit.h');
            return U.tooltip(h('span', {
              class: 'wm-seg',
              tabindex: '0',
              role: 'img',
              'aria-label': text,
              style: 'flex-grow:' + v + ';background:' + colorVar(s.slot)
            }), text);
          }))
        ]);
        return h('div', { class: 'wm-bar-row', role: 'listitem' }, [
          h('span', { class: 'wm-bar-label', title: r.label }, r.label),
          track,
          h('span', { class: 'wm-bar-value' }, U.hours(r.total, r.partial))
        ]);
      }));
    }
    return h('figure', { class: 'wm-chart' }, [
      h('figcaption', null, [h('span', { class: 'wm-chart-title' }, opts.title), opts.caption ? h('span', { class: 'wm-help' }, opts.caption) : null]),
      legend,
      body
    ]);
  }

  WM.charts = { stackedBars: stackedBars, colorVar: colorVar };
})(this);
