// Menú (categorías por deporte y vista de cartas vendidas), filtros, "ver más" y abanico de estrellas de la portada. Usa $, data, category, clp y draw de index.html.
const PAGE = 12;
let shown = PAGE, lastKey = '', filled = false;
let view = location.hash === '#vendidas' ? 'vendidas' : 'disponibles';
const isSold = p => !(p.stock > 0);
const isPageLot = p => /\$1\.000/.test(p.category);
const SPORTS = ['Fútbol', 'Béisbol', 'Básquetbol'];
let sport = '', starsOnly = false; // deporte elegido en "Categorías" y subcategoría "Estrellas y leyendas"

// ---- Estrellas y leyendas: van primero en el catálogo y en el abanico de la portada ----
const STARS = [[/messi/, 60], [/cristiano/, 50], [/haaland/, 40], [/mbappe/, 30], [/nazario/, 20],
  [/\bpele\b|maradona|ronaldinho|zidane|beckham|ronaldo|baggio|maldini|gerrard|buffon|casillas|ibrahimovic|totti|kaka\b|henry|cruyff|legend|leyenda|\bicon\b|hall of fame|all-time/, 10]];
const starText = p => [p.name, p.variant, p.collection].join(' ').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
function starScore(p) {
  if (isPageLot(p)) return 0;
  const t = starText(p), hit = STARS.find(([re]) => re.test(t));
  return hit ? hit[1] : 0;
}
// Orden "Destacadas primero": estrellas, luego las marcadas como destacadas, luego el resto.
const wizzRank = p => starScore(p) * 1e3 + (p.featured ? 500 : 0);
// Abanico de la portada: estrellas, leyendas y toda carta disponible de $10.000 o más.
// Se alternan los jugadores (Messi, Cristiano, Haaland, Mbappé, Ronaldo, luego el resto por su carta más cara), la más cara de cada uno primero.
const TOP_PRICE = 10000;
function showcaseCards() {
  const groups = {}, big = p => starScore(p) > 10 ? starScore(p) : 0;
  data.filter(p => p.imageFront && p.stock > 0 && !isPageLot(p) && (starScore(p) || p.price >= TOP_PRICE))
    .sort((a, b) => b.price - a.price)
    .forEach(p => (groups[big(p) || p.name] ||= []).push(p));
  const lists = Object.values(groups).sort((a, b) => big(b[0]) - big(a[0]) || b[0].price - a[0].price), out = [];
  while (lists.some(l => l.length)) lists.forEach(l => l.length && out.push(l.shift()));
  return out;
}

// ---- Cartas especiales (filtro "Tipo de carta"): se reconocen por la variante y el número de serie ----
const SPECIALS = [['refractor', 'Refractor / Prizm', /refractor|\bprizm\b/], ['numerada', 'Numeradas', /\/ ?\d+|numerad/],
  ['reliquia', 'Reliquias / parches', /relic|reliquia|patch|parche|memorabilia|swatch|jersey/],
  ['limitada', 'Ediciones limitadas y únicas', /limited|edicion unica|super rare|signature|autograf/]];
const specialText = p => [p.variant, p.serial && '/' + p.serial].join(' ').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const specialKinds = p => SPECIALS.filter(([, , re]) => re.test(specialText(p))).map(([k]) => k);

// ---- Menú ----
// Subastas: pestaña en revisión, solo aparece en la vista previa de github.io.
if (location.hostname === 'wizzcardss.github.io') $('acct-link').insertAdjacentHTML('beforebegin', '<a href="subastas.html">Subastas</a>');
// La flecha pixel queda marcando la sección elegida (Inicio al entrar, o Cartas vendidas con #vendidas).
function markMenu(el) {
  document.querySelectorAll('.menu>a.is-on, .dd.is-on').forEach(x => x.classList.remove('is-on'));
  if (el) el.classList.add('is-on');
}
markMenu(document.querySelector(view === 'vendidas' ? '#menu a[data-go="vendidas"]' : '#menu>a[href="#"]'));
const closeMenu = () => { $('menu').classList.remove('open'); $('burger').setAttribute('aria-expanded', 'false'); };
$('burger').onclick = () => $('burger').setAttribute('aria-expanded', $('menu').classList.toggle('open'));
$('menu').addEventListener('click', e => {
  const link = e.target.closest('a');
  if (!link) return;
  if (link.parentElement === $('menu') && link.target !== '_blank') markMenu(link);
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

// Inicio (menú o logo): marca Inicio y deja el catálogo completo, sin el filtro que se haya elegido antes.
const homeLink = document.querySelector('#menu>a[href="#"]');
let catalogMark = null; // lo último elegido para el catálogo (Catálogo, $1.000, vendidas o una categoría)
document.querySelector('.brand').addEventListener('click', () => markMenu(homeLink));
document.addEventListener('click', e => {
  const a = e.target.closest('a[href="#"]');
  if (!a || !(a === homeLink || a.classList.contains('brand'))) return;
  clearFilters(); view = 'disponibles'; category = 'Todas'; catalogMark = null;
  $('f-cat').value = category; draw();
});
// Al bajar o subir con el dedo/rueda, la flecha sigue a la sección que se está viendo.
document.addEventListener('click', e => {
  const a = e.target.closest('#menu>a[href="#catalogo"], #dd [data-sport]');
  if (a) catalogMark = a.closest('#dd') ? $('dd') : a;
});
const spy = [['.hero', () => homeLink], ['#catalogo', () => catalogMark || document.querySelector('#menu a[data-go="todo"]')],
  ['#videos', () => document.querySelector('#menu>a[href="#videos"]')], ['#como-comprar', () => document.querySelector('#menu>a[href="#como-comprar"]')]];
const spyEls = spy.map(([sel, mark]) => [document.querySelector(sel), mark]).filter(([el]) => el);
let spyTick = 0;
addEventListener('scroll', () => {
  if (spyTick) return;
  spyTick = requestAnimationFrame(() => {
    spyTick = 0;
    const line = innerHeight * 0.35;
    let current = null;
    for (const [el, mark] of spyEls) if (el.getBoundingClientRect().top <= line) current = mark;
    if (scrollY < 40) current = () => homeLink;
    if (current) { const el = current(); if (el && !el.classList.contains('is-on')) markMenu(el); }
  });
}, { passive: true });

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
    markMenu($('dd'));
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
  const unique = list => [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  fill($('f-cat'), 'Todas', unique(data.map(p => p.category)));
  $('f-cat').options[0].value = 'Todas';
  fill($('f-team'), 'Todos', unique(data.filter(p => !isPageLot(p)).map(p => p.team)));
  // Cada tipo muestra cuántas cartas disponibles tiene.
  const count = k => data.filter(p => p.stock > 0 && specialKinds(p).some(x => !k || x === k)).length;
  $('f-type').replaceChildren(new Option('Todas', ''), new Option('★ Todas las especiales (' + count() + ')', 'todas'),
    ...SPECIALS.map(([k, label]) => new Option(label + ' (' + count(k) + ')', k)));
}
function clearFilters() {
  $('f-team').value = $('f-price').value = $('f-type').value = $('search').value = '';
  sport = ''; starsOnly = false;
}
function wizzFilter(list) {
  fillFilters();
  const team = $('f-team').value, price = $('f-price').value, type = $('f-type').value;
  const [min, max] = price ? price.split('-').map(Number) : [0, Infinity];
  const active = [category !== 'Todas', team, price, type, starsOnly].filter(Boolean).length;
  $('filterbtn').textContent = 'FILTROS' + (active ? ' (' + active + ')' : '') + ($('filters').classList.contains('open') ? ' ▴' : ' ▾');
  list = list.filter(p => (!team || p.team === team) && p.price >= min && p.price <= (max || Infinity) &&
    (!sport || (p.sport ?? 'Fútbol') === sport && !isPageLot(p)) && (!starsOnly || starScore(p)) &&
    (!type || specialKinds(p).some(k => type === 'todas' || k === type)));
  return wizzView(list);
}
$('filterbtn').onclick = () => { $('filterbtn').setAttribute('aria-expanded', $('filters').classList.toggle('open')); draw(); };
$('f-cat').onchange = () => { category = $('f-cat').value; draw(); };
['f-team', 'f-price', 'f-type'].forEach(id => $(id).onchange = draw);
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
  const key = [view, sport, starsOnly, category, $('search').value, $('sort').value, $('f-team').value, $('f-price').value, $('f-type').value].join('|');
  if (key !== lastKey) { lastKey = key; shown = PAGE; }
  const left = list.length - shown;
  $('more').hidden = left <= 0;
  $('more').textContent = 'VER MÁS (' + left + ')';
  return list.slice(0, shown);
}
$('more').onclick = () => { shown += PAGE; draw(); };

// Tocar fuera del menú lo cierra.
document.addEventListener('click', e => { if ($('menu').classList.contains('open') && !e.target.closest('#menu, #burger')) { e.preventDefault(); e.stopPropagation(); closeMenu(); } }, true);

// ---- Abanico de destacadas en la portada: pasa solo, se arrastra (mouse o dedo) y los puntos (o flechas, si son muchas) llevan a cada carta ----
function startShowcase() {
  let list = showcaseCards();
  if (list.length < 3) list = data.filter(p => p.imageFront && p.stock > 0 && !isPageLot(p)).sort((a, b) => wizzRank(b) - wizzRank(a) || b.price - a.price).slice(0, 10);
  const box = $('showcase'), fan = $('fan'), n = list.length;
  if (n < 3) return;
  box.hidden = false;
  fan.innerHTML = list.map(p => '<a class="fan-card" draggable="false" href="' + wizzCardUrl(p) + '"><img data-src="' + p.imageFront + '" alt="Carta ' + esc(p.name) + '" draggable="false"></a>').join('');
  const many = n > 12;
  $('sc-dots').innerHTML = many
    ? '<button class="sc-step" data-step="-1" aria-label="Anterior">◀</button><span class="sc-count"></span><button class="sc-step" data-step="1" aria-label="Siguiente">▶</button>'
    : list.map(p => '<button aria-label="Ver ' + esc(p.name) + '"></button>').join('');
  const cards = [...fan.children], dots = many ? [] : [...$('sc-dots').children];
  let index = 0, touched = 0, drag = null, moved = false;
  const show = i => {
    index = (i + n) % n;
    cards.forEach((c, k) => c.className = 'fan-card' + (k === index ? ' is-center' : k === (index + n - 1) % n ? ' is-left' : k === (index + 1) % n ? ' is-right' : ''));
    // Las imágenes se cargan solo al acercarse al centro, para no bajar todas al entrar.
    [-2, -1, 0, 1, 2, 3].forEach(d => { const img = cards[(index + d + n) % n].firstChild; if (!img.src) img.src = img.dataset.src; });
    dots.forEach((d, k) => d.classList.toggle('on', k === index));
    if (many) $('sc-dots').querySelector('.sc-count').textContent = (index + 1) + ' / ' + n;
    $('sc-name').textContent = list[index].name;
    $('sc-price').textContent = list[index].auction ? 'EN SUBASTA' : clp(list[index].price);
  };
  dots.forEach((d, k) => d.onclick = () => { touched = Date.now(); show(k); });
  $('sc-dots').querySelectorAll('.sc-step').forEach(b => b.onclick = () => { touched = Date.now(); show(index + +b.dataset.step); });
  fan.addEventListener('dragstart', e => e.preventDefault());
  fan.addEventListener('pointerdown', e => { touched = Date.now(); if (e.button) return; drag = e.clientX; moved = false; });
  addEventListener('pointermove', e => {
    if (drag === null || moved || Math.abs(e.clientX - drag) < 40) return;
    moved = true; fan.classList.add('dragging');
    show(index + (e.clientX < drag ? 1 : -1));
  });
  addEventListener('pointerup', () => { drag = null; touched = Date.now(); setTimeout(() => fan.classList.remove('dragging')); });
  addEventListener('pointercancel', () => { drag = null; fan.classList.remove('dragging'); });
  // Tocar una carta de los costados la trae al centro; la del centro abre su ficha.
  fan.addEventListener('click', e => {
    const card = e.target.closest('.fan-card');
    if (moved) { e.preventDefault(); moved = false; return; }
    if (card && !card.classList.contains('is-center')) { e.preventDefault(); touched = Date.now(); show(cards.indexOf(card)); }
  });
  show(0);
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  setInterval(() => {
    if (document.hidden || drag !== null || fan.matches(':hover') || Date.now() - touched < 6000) return;
    show(index + 1);
  }, calm ? 6000 : 3500);
}
