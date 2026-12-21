// Google Analytics 4 de wizzcards.cl. Solo mide en wizzcards.cl y en la vista previa de github.io (?preview).
(function () {
  var ID = 'G-X82ZB6YM4H', h = location.hostname, preview = false;
  try { preview = h === 'wizzcardss.github.io' && sessionStorage.getItem('wizzPreview') === '1'; } catch (e) {}
  if (!/(^|\.)wizzcards\.cl$/.test(h) && !preview) return;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () { dataLayer.push(arguments); };
  gtag('js', new Date());
  gtag('config', ID, preview ? { debug_mode: true } : {});
  var s = document.createElement('script');
  s.async = true; s.src = 'https://www.googletagmanager.com/gtag/js?id=' + ID;
  document.head.appendChild(s);
})();
// Eventos de comercio: wizzTrack('add_to_cart', items) con items = [{p, q}] (p = carta del catálogo).
function wizzGaItems(rows) {
  return rows.filter(function (r) { return r && r.p; }).map(function (r) {
    return { item_id: r.p.id, item_name: r.p.name, item_brand: r.p.collection || undefined, item_category: r.p.category || undefined, price: Number(r.p.price) || 0, quantity: Number(r.q) || 1 };
  });
}
function wizzTrack(name, rows, extra) {
  try {
    if (!window.gtag) return;
    var items = wizzGaItems(rows || []), value = items.reduce(function (t, i) { return t + i.price * i.quantity; }, 0), params = { currency: 'CLP', value: value, items: items };
    for (var k in (extra || {})) params[k] = extra[k];
    gtag('event', name, params);
  } catch (e) {}
}
