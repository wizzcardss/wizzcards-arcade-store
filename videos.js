// Sección "Videos": carrusel con los videos del canal de YouTube de WizzCards (sin Shorts;
// los Shorts se ven directo en YouTube con el botón "Ver Shorts").
// La lista viene de la función wizzcards-youtube (feed público del canal) y se actualiza sola.
// Los videos se reproducen con el reproductor oficial de YouTube, así que las vistas cuentan en el canal.
(() => {
  const box = document.getElementById('videos');
  if (!box) return;
  const CHANNEL = 'https://www.youtube.com/@Wizzcards';
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let list = [], index = 0;

  // Imagen grande nítida: WEBP de 640 px en celular y 1280 px en pantallas anchas (solo se baja la del video visible).
  // Si el video no tiene esas versiones, se usa la miniatura estándar.
  const poster = v => {
    const id = encodeURIComponent(v.id), w = 'https://i.ytimg.com/vi_webp/' + id + '/';
    return '<img alt="" decoding="async" srcset="' + w + 'sddefault.webp 640w, ' + w + 'maxresdefault.webp 1280w" sizes="(max-width: 940px) 100vw, 900px"' +
      ' src="' + w + 'maxresdefault.webp" onerror="this.onerror=null;this.removeAttribute(\'srcset\');this.src=\'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg\'">';
  };

  function show(i, play) {
    index = (i + list.length) % list.length;
    const v = list[index];
    const stage = box.querySelector('.vc-frame');
    stage.innerHTML = play
      ? '<iframe src="https://www.youtube.com/embed/' + encodeURIComponent(v.id) + '?autoplay=1&rel=0&playsinline=1&modestbranding=1" title="' + esc(v.title) +
        '" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>'
      : '<button class="vc-poster" aria-label="Reproducir: ' + esc(v.title) + '">' + poster(v) + '<span class="vid-play" aria-hidden="true">▶</span></button>';
    if (!play) stage.querySelector('.vc-poster').onclick = () => show(index, true);
    box.querySelector('.vc-title').textContent = v.title;
    box.querySelector('.vc-count').textContent = (index + 1) + ' / ' + list.length;
    box.querySelectorAll('.vc-thumb').forEach((t, n) => {
      t.classList.toggle('active', n === index);
      t.setAttribute('aria-current', n === index ? 'true' : 'false');
    });
    const active = box.querySelector('.vc-thumb.active');
    const strip = box.querySelector('.vc-thumbs');
    if (active && strip) strip.scrollTo({ left: active.offsetLeft - (strip.clientWidth - active.clientWidth) / 2, behavior: 'smooth' });
  }

  async function load() {
    const body = box.querySelector('.vid-body');
    try {
      const res = await fetch(WIZZ_SUPABASE_URL + '/functions/v1/wizzcards-youtube');
      const { videos = [] } = await res.json();
      list = videos.filter(v => !v.short).slice(0, 10);
      if (!list.length) throw new Error('sin videos');
      body.innerHTML =
        '<div class="vc">' +
          '<div class="vc-stage"><div class="vc-frame"></div>' +
            '<button class="vc-btn prev" aria-label="Video anterior">‹</button><button class="vc-btn next" aria-label="Video siguiente">›</button></div>' +
          '<div class="vc-info"><b class="vc-title"></b><span class="vc-count muted"></span></div>' +
          '<div class="vc-thumbs">' + list.map((v, n) =>
            '<button class="vc-thumb" data-n="' + n + '" aria-label="' + esc(v.title) + '"><img loading="lazy" decoding="async" alt="" src="https://i.ytimg.com/vi/' + encodeURIComponent(v.id) + '/mqdefault.jpg"></button>').join('') + '</div>' +
        '</div>';
      box.querySelector('.vc-btn.prev').onclick = () => show(index - 1, false);
      box.querySelector('.vc-btn.next').onclick = () => show(index + 1, false);
      box.querySelectorAll('.vc-thumb').forEach(t => t.onclick = () => show(Number(t.dataset.n), false));
      // Deslizar con el dedo en el celular (sobre la miniatura, no durante la reproducción).
      const stage = box.querySelector('.vc-stage');
      let x0 = null, y0 = 0;
      stage.addEventListener('pointerdown', e => { if (!stage.querySelector('iframe')) { x0 = e.clientX; y0 = e.clientY; } });
      stage.addEventListener('pointerup', e => {
        if (x0 === null) return;
        const dx = e.clientX - x0, dy = e.clientY - y0; x0 = null;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) { show(index + (dx < 0 ? 1 : -1), false); stage.dataset.swiped = '1'; setTimeout(() => delete stage.dataset.swiped, 300); }
      });
      stage.addEventListener('click', e => { if (stage.dataset.swiped) { e.preventDefault(); e.stopPropagation(); } }, true);
      show(0, false);
    } catch (e) {
      console.error('Videos:', e);
      body.innerHTML = '<p class="muted">Mira todos nuestros videos en <a href="' + CHANNEL + '" target="_blank" rel="noopener">YouTube</a>.</p>';
    }
  }

  // Carga la lista solo cuando el visitante se acerca a la sección.
  // Espera a que el catálogo esté dibujado: antes la página es corta y la sección parece cercana.
  function watch() {
    if (!('IntersectionObserver' in window)) return load();
    const io = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) { io.disconnect(); load(); } }, { rootMargin: '300px' });
    io.observe(box);
  }
  const grid = document.getElementById('grid');
  if (!grid || grid.children.length) watch();
  else { const mo = new MutationObserver(() => { if (grid.children.length) { mo.disconnect(); setTimeout(watch, 300); } }); mo.observe(grid, { childList: true }); }
})();
