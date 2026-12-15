// Menú (categorías por deporte y vista de cartas vendidas), filtros, "ver más", estrellas y carrusel de destacadas. Usa $, data, category, clp y draw de index.html.
const PAGE = 12;
let shown = PAGE, lastKey = '', filled = false;
let view = location.hash === '#vendidas' ? 'vendidas' : 'disponibles';
const isSold = p => !(p.stock > 0);
const isPageLot = p => /\$1\.000/.test(p.category);
const SPORTS = ['Fútbol', 'Béisbol', 'Básquetbol'];
let sport = '', starsOnly = false; // deporte elegido en "Categorías" y subcategoría "Estrellas y leyendas"

// ---- Estrellas y leyendas: van primero en el catálogo, en el carrusel y en su fila ----
const STARS = [[/messi/, 60], [/cristiano/, 50], [/haaland/, 40], [/mbappe/, 30], [/nazario/, 20],
  [/\bpele\b|maradona|ronaldinho|zidane|beckham|ronaldo|legend|leyenda|\bicon\b/, 10]];
const starText = p => [p.name, p.variant, p.collection].join(' ').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
function starScore(p) {
  if (isPageLot(p)) return 0;
  const t = starText(p), hit = STARS.find(([re]) => re.test(t));
  return hit ? hit[1] : 0;
}
// Orden "Destacadas primero": estrellas, luego las marcadas como destacadas, luego el resto.
const wizzRank = p => starScore(p) * 1e3 + (p.featured ? 500 : 0);
// Para la portada se alternan los jugadores (Messi, Cristiano, Haaland, Mbappé, Ronaldo, leyendas…), la más cara de cada uno primero.
function starCards() {
  const groups = {};
  data.filter(p => p.imageFront && p.stock > 0 && starScore(p)).sort((a, b) => b.price - a.price)
    .forEach(p => (groups[starScore(p) + (starScore(p) === 10 ? ':' + p.name : '')] ||= []).push(p));
  const lists = Object.keys(groups).sort((a, b) => parseInt(b) - parseInt(a)).map(k => groups[k]), out = [];
  while (lists.some(l => l.length)) lists.forEach(l => l.length && out.push(l.shift()));
  return out;
}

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
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeMenu(); closeDropdown(); } });

// ---- Categorías por deporte (menú desplegable) ----
const closeDropdown = () => { $('dd').classList.remove('open'); $('dd-btn').setAttribute('aria-expanded', 'false'); };
$('dd-btn').onclick = () => $('dd-btn').setAttribute('aria-expanded', $('dd').classList.toggle('open'));
document.addEventListener('click', e => {
  const toggle = e.target.closest('.dd-toggle');
  if (toggle) {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', open);
    toggle.nextElementSibling.hidden = !open;
    return;
  }
  const link = e.target.closest('[data-sport]');
  if (link) {
    clearFilters();
    view = 'disponibles';
    sport = link.dataset.sport;
    starsOnly = link.dataset.sub === 'stars';
    category = link.dataset.sub && !starsOnly ? link.dataset.sub : 'Todas';
    $('f-cat').value = category;
    draw();
    closeDropdown();
    closeMenu();
  } else if (!e.target.closest('#dd')) closeDropdown();
});
// Subcategorías: se arman solas con las marcas que hay cargadas en cada deporte.
// Cada deporte es una solapa: al tocarlo se despliegan sus subcategorías (marcas que hay cargadas + estrellas).
function fillSports() {
  const sportOf = p => p.sport ?? 'Fútbol';
  const link = (s, sub, text, n) => '<a href="#catalogo" class="dd-sub" data-sport="' + esc(s) + '"' + (sub ? ' data-sub="' + esc(sub) + '"' : '') + '>' + esc(text) + ' <small>' + n + '</small></a>';
  $('dd-menu').innerHTML = SPORTS.map(s => {
    const cards = data.filter(p => sportOf(p) === s && p.stock > 0 && !isPageLot(p));
    if (!cards.length) return '<a href="#catalogo" class="dd-sport" data-sport="' + esc(s) + '">' + esc(s) + ' <small>pronto</small></a>';
    const brands = {};
    cards.forEach(p => { brands[p.category] = (brands[p.category] || 0) + 1; });
    const stars = cards.filter(starScore).length;
    return '<div class="dd-group"><button class="dd-sport dd-toggle" aria-expanded="false">' + esc(s) + ' <span class="dd-arrow">▸</span></button><div class="dd-subs" hidden>' +
      link(s, '', 'Ver todo ' + s, cards.length) +
      (stars ? link(s, 'stars', '★ Estrellas y leyendas', stars) : '') +
      Object.keys(brands).filter(b => b !== 'Otros').sort((a, b) => a.localeCompare(b)).map(b => link(s, b, b, brands[b])).join('') +
      '</div></div>';
  }).join('');
}

// ---- Filtros ----
function fill(select, first, values) {
  select.replaceChildren(new Option(first, ''), ...values.map(v => new Option(v, v)));
}
function fillFilters() {
  if (filled || !data.length) return;
  filled = true;
  fillSports();
  startShowcase();
  fillStars();
  const unique = list => [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  fill($('f-cat'), 'Todas', unique(data.map(p => p.category)));
  $('f-cat').options[0].value = 'Todas';
  fill($('f-team'), 'Todos', unique(data.filter(p => !isPageLot(p)).map(p => p.team)));
}
function clearFilters() {
  $('f-team').value = $('f-price').value = $('search').value = '';
  sport = ''; starsOnly = false;
}
function wizzFilter(list) {
  fillFilters();
  const team = $('f-team').value, price = $('f-price').value;
  const [min, max] = price ? price.split('-').map(Number) : [0, Infinity];
  const active = [category !== 'Todas', team, price, starsOnly].filter(Boolean).length;
  $('filterbtn').textContent = 'FILTROS' + (active ? ' (' + active + ')' : '') + ($('filters').classList.contains('open') ? ' ▴' : ' ▾');
  list = list.filter(p => (!team || p.team === team) && p.price >= min && p.price <= (max || Infinity) &&
    (!sport || (p.sport ?? 'Fútbol') === sport && !isPageLot(p)) && (!starsOnly || starScore(p)));
  return wizzView(list);
}
$('filterbtn').onclick = () => { $('filterbtn').setAttribute('aria-expanded', $('filters').classList.toggle('open')); draw(); };
$('f-cat').onchange = () => { category = $('f-cat').value; draw(); };
['f-team', 'f-price'].forEach(id => $(id).onchange = draw);
$('f-clear').onclick = () => { clearFilters(); category = 'Todas'; $('f-cat').value = category; draw(); };

// ---- Disponibles / Vendidas (se cambia desde el menú) ----
function wizzView(list) {
  const sold = view === 'vendidas';
  $('cat-title').textContent = sold ? 'CARTAS VENDIDAS' : sport
    ? sport.toUpperCase() + (starsOnly ? ' · ESTRELLAS Y LEYENDAS' : category !== 'Todas' ? ' · ' + category.toUpperCase() : '')
    : 'CATÁLOGO DE COLECCIONABLES';
  $('vendidas').hidden = !sold;
  return list.filter(p => isSold(p) === sold);
}

// ---- Ver más ----
function wizzPage(list) {
  const key = [view, sport, starsOnly, category, $('search').value, $('sort').value, $('f-team').value, $('f-price').value].join('|');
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
  let list = starCards();
  if (list.length < 3) list = data.filter(p => p.imageFront && p.stock > 0 && !isPageLot(p)).sort((a, b) => wizzRank(b) - wizzRank(a) || b.price - a.price);
  list = list.slice(0, 10);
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

// ---- Fila de estrellas bajo la portada: de 4 en 4, con puntos para pasar ----
function fillStars() {
  const list = starCards().slice(0, 20), track = $('stars-row'), dots = $('stars-dots');
  $('estrellas').hidden = !list.length;
  const pages = [];
  for (let i = 0; i < list.length; i += 4) pages.push(list.slice(i, i + 4));
  track.innerHTML = pages.map(page => '<div class="stars-page">' + page.map(p => '<a class="star-card" href="product.html?id=' + encodeURIComponent(p.id) + '"><img loading="lazy" decoding="async" src="' + p.imageFront + '" alt="Carta ' + esc(p.name) + '"><b>' + esc(p.name) + '</b><span>' + clp(p.price) + '</span></a>').join('') + '</div>').join('');
  dots.innerHTML = pages.length > 1 ? pages.map((_, i) => '<button aria-label="Ver grupo ' + (i + 1) + '"' + (i ? '' : ' class="on"') + '></button>').join('') : '';
  const buttons = [...dots.children];
  buttons.forEach((b, i) => b.onclick = () => track.scrollTo({ left: i * track.clientWidth, behavior: 'smooth' }));
  const at = () => Math.round(track.scrollLeft / track.clientWidth);
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches; // con "reducir movimiento" se cambia sin deslizar
  const go = i => track.scrollTo({ left: i * track.clientWidth, behavior: calm ? 'auto' : 'smooth' });
  track.onscroll = () => buttons.forEach((b, i) => b.classList.toggle('on', i === at()));
  if (pages.length < 2) return;
  // Arrastrar con el mouse (en el celular el dedo ya desliza solo).
  let drag = null, moved = false, touched = 0;
  track.addEventListener('pointerdown', e => {
    touched = Date.now();
    if (e.pointerType !== 'mouse' || e.button) return;
    drag = { x: e.clientX, left: track.scrollLeft }; moved = false;
  });
  addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!moved && Math.abs(dx) > 5) { moved = true; track.classList.add('dragging'); }
    if (moved) track.scrollLeft = drag.left - dx;
  });
  addEventListener('pointerup', () => {
    if (!drag) return;
    if (!moved) { drag = null; return; }
    const dx = track.scrollLeft - drag.left, page = Math.round(drag.left / track.clientWidth);
    drag = null; touched = Date.now();
    go(Math.max(0, Math.min(pages.length - 1, page + (dx > 60 ? 1 : dx < -60 ? -1 : 0))));
    setTimeout(() => track.classList.remove('dragging'), 450); // tras el deslizamiento, vuelve el ajuste por página
  });
  track.addEventListener('click', e => { if (moved) { e.preventDefault(); moved = false; } }, true);
  track.addEventListener('dragstart', e => e.preventDefault());
  buttons.forEach(b => b.addEventListener('click', () => { touched = Date.now(); }));
  // Pasa solo cada 4 segundos; se detiene mientras el cliente lo mira con el mouse, lo arrastra o lo acaba de tocar.
  setInterval(() => {
    if (document.hidden || drag || track.matches(':hover') || Date.now() - touched < 6000) return;
    go((at() + 1) % pages.length);
  }, calm ? 6000 : 4000);
}
