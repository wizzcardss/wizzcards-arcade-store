<?php
// Sitemap dinámico: lista la portada y todas las cartas publicadas en Supabase.
header('Content-Type: application/xml; charset=utf-8');
header('Cache-Control: public, max-age=3600');
$base = 'https://wizzcards.cl/';
$url = 'https://vvrfjlsfhbivpbnweujk.supabase.co/rest/v1/cards?select=id,updated_at,created_at&is_published=eq.true&order=created_at.desc';
$key = 'sb_publishable_yiZxbJsH2sOfctOYLlQo-w_C7JOAV_a';
$ctx = stream_context_create(['http' => ['header' => "apikey: $key\r\nAuthorization: Bearer $key\r\n", 'timeout' => 8]]);
$raw = @file_get_contents($url, false, $ctx);
$cards = $raw ? json_decode($raw, true) : [];
if (!is_array($cards)) $cards = [];
echo '<?xml version="1.0" encoding="UTF-8"?>' . "\n";
echo '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' . "\n";
echo '  <url><loc>' . $base . '</loc><changefreq>daily</changefreq><priority>1.0</priority></url>' . "\n";
echo '  <url><loc>' . $base . 'calificaciones.html</loc><changefreq>weekly</changefreq><priority>0.5</priority></url>' . "\n";
echo '  <url><loc>' . $base . 'subastas.html</loc><changefreq>daily</changefreq><priority>0.7</priority></url>' . "\n";
foreach ($cards as $c) {
  if (empty($c['id']) || !preg_match('/^[0-9a-f-]{36}$/i', $c['id'])) continue;
  $d = substr($c['updated_at'] ?? $c['created_at'] ?? '', 0, 10);
  echo '  <url><loc>' . $base . 'product.html?id=' . $c['id'] . '</loc>' . ($d ? '<lastmod>' . $d . '</lastmod>' : '') . '<changefreq>weekly</changefreq><priority>0.8</priority></url>' . "\n";
}
echo '</urlset>' . "\n";
