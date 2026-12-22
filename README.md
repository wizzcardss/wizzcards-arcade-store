# WizzCards Arcade Store

Tienda estática de WizzCards (https://wizzcards.cl): pantalla de bienvenida, catálogo con búsqueda y filtros, carrito, pedido por correo, ficha de cada carta y sección de videos de YouTube.

## Archivos
- `index.html`: tienda (bienvenida, catálogo, carrito y pedido).
- `menu.js` / `menu.css`: menú (con "Categorías" por deporte y marca), abanico de estrellas y leyendas de la portada, filtros, "ver más", botón de WhatsApp y estilos de videos.
- `videos.js`: carrusel de videos del canal de YouTube.
- `product.html`: ficha de una carta (`product.html?id=...`).
- `calificaciones.html`: calificaciones de clientes (1 a 5 estrellas y comentario; se escriben con la cuenta de cliente y el administrador puede ocultarlas).
- `admin.html`: subida de fotos de cartas (requiere iniciar sesión).
- `supabase-config.js`: conexión pública a Supabase (solo la llave publicable).
- `catalog.json`: catálogo de respaldo si Supabase no responde.
- `sitemap.php` (servido como `sitemap.xml`), `robots.txt`, `.htaccess`: SEO y reglas del servidor.
- `supabase/functions/`: copia del código de la función de pedidos (no se publica en la web).

## Datos
Las cartas, fotos y stock vienen de Supabase. Las imágenes de `assets/mil/` las usan las cartas de "Cartas a $1.000" desde la base de datos: no borrarlas.

## Publicar
Se sube a `main` en GitHub y se publica en Plesk (wizzcards.cl > Git > "Pull ahora").

## Probar localmente
`python3 -m http.server 8000` en esta carpeta y abre `http://localhost:8000`.

## Contacto y envíos
WhatsApp +56 9 4567 8616. Envíos por Starken y Bluexpress.
