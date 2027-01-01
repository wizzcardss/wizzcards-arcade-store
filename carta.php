<?php
// Enlace para compartir una carta: carta.php?id=...
// WhatsApp, Facebook y similares leen aquí la foto, el nombre y el precio (no ejecutan JavaScript);
// las personas pasan directo a la ficha (product.html).
header('Content-Type: text/html; charset=utf-8');
$base = 'https://wizzcards.cl/';
$id = isset($_GET['id']) && is_string($_GET['id']) ? strtolower($_GET['id']) : '';
if (!preg_match('/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/', $id)) { header('Location: ' . $base); exit; }
header('Cache-Control: public, max-age=600');

$api = 'https://vvrfjlsfhbivpbnweujk.supabase.co';
$key = 'sb_publishable_yiZxbJsH2sOfctOYLlQo-w_C7JOAV_a';
$url = $api . '/rest/v1/cards?select=title,player_name,team_name,sale_price_clp,collections(name),card_images(storage_path,display_order),inventory(quantity_available)&is_published=eq.true&id=eq.' . $id;
$ctx = stream_context_create(['http' => ['header' => "apikey: $key\r\nAuthorization: Bearer $key\r\n", 'timeout' => 4]]);
$raw = @file_get_contents($url, false, $ctx);
$rows = $raw ? json_decode($raw, true) : null;
$c = is_array($rows) && isset($rows[0]) && is_array($rows[0]) ? $rows[0] : null;

$title = 'Carta coleccionable · WizzCards';
$desc = 'Fotos reales, envíos a todo Chile por Starken y Bluexpress.';
$image = $base . 'assets/compartir.jpg';
if ($c) {
  $inv = $c['inventory'] ?? null;
  if (isset($inv[0])) $inv = $inv[0];
  $price = '$' . number_format((float)($c['sale_price_clp'] ?? 0), 0, ',', '.');
  $title = ($c['player_name'] ?: $c['title'] ?: 'Carta coleccionable') . ' · ' . ((int)($inv['quantity_available'] ?? 0) > 0 ? $price : 'Vendida');
  $desc = implode(' · ', array_filter([$c['team_name'] ?? '', $c['collections']['name'] ?? '', 'Envíos a todo Chile']));
  // Misma foto que la ficha: el frente, y de preferencia la versión liviana (.webp).
  $photos = $c['card_images'] ?? [];
  $webp = function ($p) { return preg_match('/\.webp$/i', $p['storage_path']) ? 0 : 1; };
  usort($photos, function ($a, $b) use ($webp) { return [(int)$a['display_order'], $webp($a)] <=> [(int)$b['display_order'], $webp($b)]; });
  if ($photos) {
    $path = $photos[0]['storage_path'];
    $image = preg_match('#^https?://#i', $path) ? $path : $api . '/storage/v1/object/public/Card-photos/' . implode('/', array_map('rawurlencode', explode('/', $path)));
  }
}
$e = function ($t) { return htmlspecialchars($t, ENT_QUOTES, 'UTF-8'); };
$page = $base . 'product.html?id=' . $id;
?>
<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title><?= $e($title) ?></title>
<meta name="robots" content="noindex,follow"><meta name="description" content="<?= $e($desc) ?>">
<meta property="og:type" content="product"><meta property="og:site_name" content="WizzCards"><meta property="og:locale" content="es_CL">
<meta property="og:title" content="<?= $e($title) ?>"><meta property="og:description" content="<?= $e($desc) ?>">
<meta property="og:url" content="<?= $e($base . 'carta.php?id=' . $id) ?>"><meta property="og:image" content="<?= $e($image) ?>"><meta property="og:image:alt" content="<?= $e($title) ?>">
<meta name="twitter:card" content="summary_large_image">
<script>location.replace("product.html?id=<?= $id ?>")</script>
<style>body{background:#050914;color:#f4f7ff;font:18px Arial,sans-serif;text-align:center;padding:60px 20px}a{color:#25d9ff}</style></head>
<body><a href="<?= $e($page) ?>">Ver la carta en WizzCards</a></body></html>
