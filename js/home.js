// Fills the "Your advisor" and "What clients say" parts from js/config.js.
// Each part stays hidden until there is something real to show.
(function () {
  'use strict';
  const { site, make } = window.App;
  const $ = function (id) { return document.getElementById(id); };
  const a = site.advisor || {};
  if (a.text) {
    $('about-title').textContent = a.title || 'Your advisor';
    $('about-text').textContent = a.text;
    (a.facts || []).forEach(function (f) { $('about-facts').append(make('li', '', f)); });
    $('about-facts').hidden = !(a.facts || []).length;
    $('about').hidden = false;
  }
  (site.reviews || []).forEach(function (r) {
    const q = make('figure');
    q.append(make('blockquote', '', r.text), make('figcaption', '', r.by || 'Client'));
    $('quotes').append(q);
    $('reviews').hidden = false;
  });
})();
