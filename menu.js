// Menú, filtros, pestañas Disponibles/Vendidas, "ver más" y carrusel de destacadas. Usa $, data, category, clp y draw de index.html.
const PAGE = 12;
let shown = PAGE, lastKey = '', filled = false;
let view = location.hash === '#vendidas' ? 'vendidas' : 'disponibles';
const isSold = p => !(p.stock > 0);
const isPageLot = p => /\$1\.000/.test(p.category);

// ---- Menú ----
const closeMenu = () => { $('menu').classList.remove('open'); $('burger').setAttribute('aria-expanded', 'false'); };
$('burger').onclick = () => $('burger').setAttribute('aria-expanded', $('menu').classList.toggle('open'));
$('menu').addEventListener('click', e => {
  const link = e.target.closest('a');
  if (!link) return;
  if (link.dataset.go) {
    clearFilters();
    view = link.dataset.go === 'vendidas' ? 'vendidas' : 'disponibles';
    category = link.dataset.go === 'mil' ? ((data.find(isPageLot) || {}).category || 'Todas') : 'Todas';
    $('f-cat').value = category;
    draw();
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
  $('f-team').value = $('f-price').value = $('search').value = '';
}
function wizzFilter(list) {
  fillFilters();
  const team = $('f-team').value, price = $('f-price').value;
  const [min, max] = price ? price.split('-').map(Number) : [0, Infinity];
  const active = [category !== 'Todas', team, price].filter(Boolean).length;
  $('filterbtn').textContent = 'FILTROS' + (active ? ' (' + active + ')' : '') + ($('filters').classList.contains('open') ? ' ▴' : ' ▾');
  list = list.filter(p => (!team || p.team === team) && p.price >= min && p.price <= (max || Infinity));
  return wizzTabs(list);
}
$('filterbtn').onclick = () => { $('filterbtn').setAttribute('aria-expanded', $('filters').classList.toggle('open')); draw(); };
$('f-cat').onchange = () => { category = $('f-cat').value; draw(); };
['f-team', 'f-price'].forEach(id => $(id).onchange = draw);
$('f-clear').onclick = () => { clearFilters(); category = 'Todas'; $('f-cat').value = category; draw(); };

// ---- Pestañas: Disponibles / Vendidas ----
function wizzTabs(list) {
  const sold = list.filter(isSold).length;
  document.querySelectorAll('.tabs button').forEach(b => {
    b.setAttribute('aria-selected', b.dataset.view === view);
    b.querySelector('span').textContent = '(' + (b.dataset.view === 'vendidas' ? sold : list.length - sold) + ')';
  });
  $('tabnote').hidden = view !== 'vendidas';
  return list.filter(p => isSold(p) === (view === 'vendidas'));
}
document.querySelector('.tabs').onclick = e => {
  const b = e.target.closest('[data-view]');
  if (b && b.dataset.view !== view) { view = b.dataset.view; draw(); }
};

// ---- Ver más ----
function wizzPage(list) {
  const key = [view, category, $('search').value, $('sort').value, $('f-team').value, $('f-price').value].join('|');
  if (key !== lastKey) { lastKey = key; shown = PAGE; }
  const left = list.length - shown;
  $('more').hidden = left <= 0;
  $('more').textContent = 'VER MÁS (' + left + ')';
  return list.slice(0, shown);
}
$('more').onclick = () => { shown += PAGE; draw(); };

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