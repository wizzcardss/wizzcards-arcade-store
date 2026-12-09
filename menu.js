// Menú, filtros, carrito y "ver más". Usa $, data, cart, category, clp, draw y chips de index.html.
const PAGE = 12;
let shown = PAGE, lastKey = '', filled = false, lastCount = null;
const isPageLot = p => /\$1\.000/.test(p.category);

// ---- Menú ----
const closeMenu = () => { $('menu').classList.remove('open'); $('burger').setAttribute('aria-expanded', 'false'); };
$('burger').onclick = () => $('burger').setAttribute('aria-expanded', $('menu').classList.toggle('open'));
$('menu').addEventListener('click', e => {
  const link = e.target.closest('a');
  if (!link) return;
  if (link.dataset.go) {
    clearFilters();
    category = link.dataset.go === 'mil' ? ((data.find(isPageLot) || {}).category || 'Todas') : 'Todas';
    $('f-cat').value = category;
    chips(); draw();
  }
  closeMenu();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });

// ---- Filtros ----
function fill(select, first, values) {
  select.replaceChildren(new Option(first, ''), ...values.map(v => new Option(v, v)));
}
function fillFilters() {
  if (filled || !data.length) return;
  filled = true;
  startShowcase();
  const unique = list => [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  fill($('f-cat'), 'Todas', unique(data.map(p => p.category)));
  $('f-cat').options[0].value = 'Todas';
  fill($('f-team'), 'Todos', unique(data.filter(p => !isPageLot(p)).map(p => p.team)));
}
function clearFilters() {
  $('f-team').value = $('f-price').value = $('f-stock').value = $('search').value = '';
}
function wizzFilter(list) {
  fillFilters();
  const team = $('f-team').value, price = $('f-price').value, stock = $('f-stock').value;
  const [min, max] = price ? price.split('-').map(Number) : [0, Infinity];
  const active = [category !== 'Todas', team, price, stock].filter(Boolean).length;
  $('filterbtn').textContent = 'FILTROS' + (active ? ' (' + active + ')' : '') + ($('filters').classList.contains('open') ? ' ▴' : ' ▾');
  return list.filter(p => (!team || p.team === team) && p.price >= min && p.price <= (max || Infinity) && (!stock || p.stock > 0));
}
$('filterbtn').onclick = () => { $('filterbtn').setAttribute('aria-expanded', $('filters').classList.toggle('open')); draw(); };
$('f-cat').onchange = () => { category = $('f-cat').value; chips(); draw(); };
['f-team', 'f-price', 'f-stock'].forEach(id => $(id).onchange = draw);
$('f-clear').onclick = () => { clearFilters(); category = 'Todas'; $('f-cat').value = category; chips(); draw(); };

// ---- Ver más ----
function wizzPage(list) {
  const key = [category, $('search').value, $('sort').value, $('f-team').value, $('f-price').value, $('f-stock').value].join('|');
  if (key !== lastKey) { lastKey = key; shown = PAGE; }
  const left = list.length - shown;
  $('more').hidden = left <= 0;
  $('more').textContent = 'VER MÁS (' + left + ')';
  return list.slice(0, shown);
}
$('more').onclick = () => { shown += PAGE; draw(); };

// ---- Carrito (reemplaza al update original) ----
update = function () {
  const rows = Object.entries(cart).map(([id, q]) => ({ p: data.find(p => p.id === id), q })).filter(x => x.p);
  const count = rows.reduce((t, x) => t + x.q, 0);
  $('count').textContent = count;
  $('total').textContent = clp(rows.reduce((t, x) => t + x.p.price * x.q, 0));
  $('items').innerHTML = rows.length ? rows.map(({ p, q }) =>
    '<div class="item">' + (p.imageFront ? '<img src="' + p.imageFront + '" alt="">' : '<span class="noimg"></span>') +
    '<div class="info"><b>' + esc(p.name) + '</b><br><small>' + clp(p.price) + ' c/u · ' + clp(p.price * q) + '</small><br><button class="remove" data-remove="' + p.id + '">Quitar</button></div>' +
    '<div class="qty"><button data-dec="' + p.id + '" aria-label="Quitar una">−</button> ' + q + ' <button data-inc="' + p.id + '" aria-label="Agregar una">+</button></div></div>'
  ).join('') : '<p class="muted">Tu carrito está vacío.</p>';
  $('items').querySelectorAll('[data-remove]').forEach(b => b.onclick = () => { delete cart[b.dataset.remove]; save(); });
  $('items').querySelectorAll('[data-dec]').forEach(b => b.onclick = () => { if (--cart[b.dataset.dec] <= 0) delete cart[b.dataset.dec]; save(); });
  $('items').querySelectorAll('[data-inc]').forEach(b => b.onclick = () => addCartItem(b.dataset.inc));
  $('checkout').disabled = !rows.length;
  if (lastCount !== null && count > lastCount) {
    const button = $('open');
    button.classList.remove('bump'); void button.offsetWidth; button.classList.add('bump');
  }
  lastCount = count;
};

// Tocar fuera del menú lo cierra.
document.addEventListener('click', e => { if ($('menu').classList.contains('open') && !e.target.closest('#menu, #burger')) { e.preventDefault(); e.stopPropagation(); closeMenu(); } }, true);

// ---- Carrusel de destacadas ----
function startShowcase() {
  const usable = data.filter(p => p.imageFront && p.stock > 0 && !isPageLot(p));
  let list = usable.filter(p => p.featured);
  if (list.length < 3) list = [...usable].sort((a, b) => b.price - a.price);
  list = list.slice(0, 8);
  const box = $('showcase');
  if (!list.length) { box.hidden = true; return; }
  let index = 0;
  const show = () => {
    const p = list[index];
    $('sc-img').src = p.imageFront;
    $('sc-img').alt = p.name;
    $('sc-link').href = 'product.html?id=' + encodeURIComponent(p.id);
    $('sc-name').textContent = p.name;
    $('sc-price').textContent = clp(p.price);
    box.classList.remove('fade');
  };
  const move = step => { index = (index + step + list.length) % list.length; box.classList.add('fade'); setTimeout(show, 250); };
  $('sc-prev').onclick = () => move(-1);
  $('sc-next').onclick = () => move(1);
  show();
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
    setInterval(() => { if (!document.hidden && !box.matches(':hover, :focus-within')) move(1); }, 3500);
}