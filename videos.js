// Sección "Videos": muestra los videos del canal de YouTube de WizzCards.
// La lista viene de la función wizzcards-youtube (feed público del canal) y se actualiza sola.
// Los videos se reproducen con el reproductor oficial de YouTube, así que las vistas cuentan en el canal.
(() => {
  const box = document.getElementById('videos');
  if (!box) return;
  const CHANNEL = 'https://www.youtube.com/@Wizzcards';
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clean = t => t.replace(/\s*#shorts\b/gi, '').trim();
  let playing = null;

  const card = (v, kind) =>
    '<button class="vid ' + kind + '" data-id="' + esc(v.id) + '" data-title="' + esc(clean(v.title)) + '" aria-label="Reproducir: ' + esc(clean(v.title)) + '">' +
      '<span class="vid-frame"><img loading="lazy" decoding="async" alt="" src="https://i.ytimg.com/vi/' + esc(v.id) + '/' + (kind === 'short' ? 'oar2.jpg' : 'hqdefault.jpg') + '"' +
      (kind === 'short' ? ' onerror="this.onerror=null;this.src=\'https://i.ytimg.com/vi/' + esc(v.id) + '/hqdefault.jpg\'"' : '') + '>' +
      '<span class="vid-play" aria-hidden="true">▶</span></span>' +
      '<span class="vid-title">' + esc(clean(v.title)) + '</span></button>';

  function play(btn) {
    if (playing && playing !== btn) stop(playing);
    const frame = btn.querySelector('.vid-frame');
    btn.dataset.thumb = frame.innerHTML;
    frame.innerHTML = '<iframe src="https://www.youtube.com/embed/' + encodeURIComponent(btn.dataset.id) +
      '?autoplay=1&rel=0&playsinline=1&modestbranding=1" title="' + btn.dataset.title +
      '" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>';
    btn.classList.add('on');
    playing = btn;
  }
  function stop(btn) {
    btn.querySelector('.vid-frame').innerHTML = btn.dataset.thumb;
    btn.classList.remove('on');
  }

  async function load() {
    try {
      const res = await fetch(WIZZ_SUPABASE_URL + '/functions/v1/wizzcards-youtube');
      const { videos = [] } = await res.json();
      if (!videos.length) throw new Error('sin videos');
      const longs = videos.filter(v => !v.short).slice(0, 6);
      const shorts = videos.filter(v => v.short).slice(0, 10);
      box.querySelector('.vid-body').innerHTML =
        (longs.length ? '<h3>APERTURAS DE SOBRES Y CAJAS</h3><div class="vid-grid">' + longs.map(v => card(v, 'long')).join('') + '</div>' : '') +
        (shorts.length ? '<h3>SHORTS</h3><div class="vid-row">' + shorts.map(v => card(v, 'short')).join('') + '</div>' : '');
      box.querySelectorAll('.vid').forEach(b => b.addEventListener('click', () => { if (!b.classList.contains('on')) play(b); }));
    } catch (e) {
      console.error('Videos:', e);
      box.querySelector('.vid-body').innerHTML = '<p class="muted">Mira todos nuestros videos en <a href="' + CHANNEL + '" target="_blank" rel="noopener">YouTube</a>.</p>';
    }
  }

  // Carga la lista solo cuando el visitante se acerca a la sección.
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) { io.disconnect(); load(); } }, { rootMargin: '600px' });
    io.observe(box);
  } else load();
})();
