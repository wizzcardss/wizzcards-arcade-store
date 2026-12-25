// WizzCards public storefront connection.
// This file contains only the Supabase project URL and publishable key.
// Never place a service_role or secret key in browser code.
const WIZZ_SUPABASE_URL = "https://vvrfjlsfhbivpbnweujk.supabase.co";
const WIZZ_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_yiZxbJsH2sOfctOYLlQo-w_C7JOAV_a";
const WIZZ_HEADERS = { apikey: WIZZ_SUPABASE_PUBLISHABLE_KEY, Authorization: "Bearer " + WIZZ_SUPABASE_PUBLISHABLE_KEY };

// Deporte de cada carta según su categoría en la base. Sin categoría se asume fútbol (todo el stock actual lo es).
const WIZZ_SPORTS = { "Fútbol": "Fútbol", "Baseball": "Béisbol", "Béisbol": "Béisbol", "Básquetbol": "Básquetbol" };

function wizzPublicCardImage(storagePath) {
  if (!storagePath) return null;
  if (/^https?:\/\//i.test(storagePath)) return storagePath;
  const safePath = storagePath.split("/").map(encodeURIComponent).join("/");
  return WIZZ_SUPABASE_URL + "/storage/v1/object/public/Card-photos/" + safePath;
}

// Con onlyId se pide solo esa carta (ficha de producto), sin descargar el catálogo entero.
async function loadWizzCatalog(onlyId) {
  try {
    const params = new URLSearchParams({
      select: "id,title,seller_name,seller_whatsapp,player_name,team_name,card_number,variant,serial_number,sale_price_clp,is_featured,description,categories(name),collections(name,brand),card_images(storage_path,alt_text,display_order),inventory(quantity_available)",
      is_published: "eq.true",
      order: "created_at.desc"
    });
    if (onlyId && /^[0-9a-f-]{36}$/i.test(onlyId)) params.set("id", "eq." + onlyId);
    const [response, auctions] = await Promise.all([
      fetch(WIZZ_SUPABASE_URL + "/rest/v1/cards?" + params.toString(), { headers: WIZZ_HEADERS }),
      loadWizzAuctioned()
    ]);
    if (!response.ok) {
      const detail = await response.text();
      throw new Error("Supabase respondió " + response.status + ": " + detail);
    }
    const rows = await response.json();
    if (Array.isArray(rows) && rows.length > 0) {
      return rows.map(card => {
        const inventoryRow = Array.isArray(card.inventory) ? card.inventory[0] : card.inventory;
        const photos = (card.card_images || [])
          .slice()
          .sort((a, b) => (a.display_order || 0) - (b.display_order || 0))
          // Si una cara tiene versión optimizada (.webp), se muestra solo esa.
          .filter((photo, _, all) => /\.webp$/i.test(photo.storage_path) || !all.some(other => other.display_order === photo.display_order && /\.webp$/i.test(other.storage_path)))
          .map(photo => wizzPublicCardImage(photo.storage_path))
          .filter(Boolean);
        return {
          id: card.id,
          name: card.player_name || card.title || "Carta sin nombre",
          team: card.team_name || "",
          collection: card.collections?.name || "",
          category: card.collections?.brand || card.categories?.name || "Otros",
          sport: card.categories ? (WIZZ_SPORTS[card.categories.name] || "") : "Fútbol",
          variant: card.variant || "Base",
          number: card.card_number || card.serial_number || "—",
          serial: card.serial_number || "",
          price: Number(card.sale_price_clp || 0),
          stock: inventoryRow ? Math.max(0, Number(inventoryRow.quantity_available ?? 0)) : 0,
          featured: Boolean(card.is_featured),
          description: card.description || "",
          auction: auctions[card.id] || null,
          imageFront: photos[0] || null,
          imageBack: photos[1] || null,
          seller: card.seller_name || "",
          sellerWhatsapp: card.seller_whatsapp || ""
        };
      });
    }
    return await loadBackupCatalog(new Error("No se pudo cargar el catálogo de respaldo"));
  } catch (error) {
    console.error("No se pudo consultar Supabase; se usa el catálogo de respaldo.", error);
    return await loadBackupCatalog(error);
  }
}

// Cartas que están en una subasta: { idCarta: idSubasta }. Se ven en el catálogo, pero solo se consiguen en la subasta.
async function loadWizzAuctioned() {
  try {
    const response = await fetch(WIZZ_SUPABASE_URL + "/rest/v1/rpc/wizz_auctioned_cards", { headers: WIZZ_HEADERS, cache: "no-store" });
    if (!response.ok) return {};
    return Object.fromEntries((await response.json()).map(row => [row.card_id, row.auction_id]));
  } catch (error) { return {}; }
}
const wizzCardUrl = p => p.auction ? "subastas.html#a-" + p.auction : "product.html?id=" + encodeURIComponent(p.id);

// Catálogo de respaldo (catalog.json) por si Supabase no responde o no hay cartas publicadas.
async function loadBackupCatalog(errorIfMissing) {
  const response = await fetch("catalog.json");
  if (!response.ok) throw errorIfMissing;
  return response.json();
}

// Always verify the live database stock before adding or submitting a cart.
// Missing inventory rows and cards outside the published database are treated as unavailable.
async function getWizzStockSnapshot(cardIds) {
  const ids = [...new Set((cardIds || []).map(String))];
  const result = Object.fromEntries(ids.map(id => [id, 0]));
  if (!ids.length) return result;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (ids.some(id => !uuid.test(id))) return result;
  const params = new URLSearchParams({
    select: "card_id,quantity_available,quantity_reserved,cards!inner(is_published)",
    card_id: "in.(" + ids.join(",") + ")",
    "cards.is_published": "eq.true"
  });
  const [response, auctions] = await Promise.all([
    fetch(WIZZ_SUPABASE_URL + "/rest/v1/inventory?" + params.toString(), { headers: WIZZ_HEADERS, cache: "no-store" }),
    loadWizzAuctioned()
  ]);
  if (!response.ok) throw new Error("No se pudo verificar el inventario (" + response.status + ")");
  const rows = await response.json();
  rows.forEach(row => {
    result[row.card_id] = auctions[row.card_id] ? 0 : Math.max(0, Number(row.quantity_available || 0));
  });
  return result;
}

// ---- Cartas a $1.000: elegir una carta dentro de la página y marcar las vendidas sobre la foto ----
(function () {
  const css = document.createElement("style");
  css.textContent = ".pk-wrap{position:relative;display:block;height:420px;aspect-ratio:3/4;max-width:100%}.pk-wrap img{width:100%!important;height:100%!important;object-fit:fill!important;padding:0!important;display:block}.pk-wrap.tile{height:auto;width:100%}" +
    ".pk-sold,.pk-res,.pk-box{position:absolute;box-sizing:border-box;border-radius:4px;container-type:inline-size}.pk-sold{background:#0000004d;display:grid;place-items:center;overflow:hidden;pointer-events:none}" +
    ".pk-sold svg{position:absolute;inset:0;width:100%;height:100%}.pk-sold line{stroke:#e8302a;stroke-width:5cqw;stroke-linecap:round;vector-effect:non-scaling-stroke}.pk-sold b,.pk-res b{position:relative;background:#e8302a;color:#fff;font:bold 15cqw Arial,sans-serif;padding:3cqw 5cqw;border-radius:4cqw;letter-spacing:.5px;text-align:center;line-height:1.1}" +
    ".pk-res{background:#0006;display:grid;place-items:center;pointer-events:none}.pk-res b{background:#c98a00;font-size:12cqw}.pk-auc{pointer-events:auto;cursor:pointer}.pk-auc b{background:#e8302a}.pk-box{pointer-events:none;border:0}.pk-box.sel{border:3px solid #25d9ff;background:#25d9ff33;box-shadow:0 0 14px #25d9ffcc}" +
    ".pk-pick{margin:14px 0}.pk-pick label{display:block;font-weight:bold;color:#ffd21c;margin-bottom:6px}.pk-pick select,.pk-tile select{width:100%;padding:11px;background:#0b1730;color:#f4f7ff;border:1px solid #25d9ff;font-size:16px}.pk-list{margin-top:8px;font-size:15px;color:#cfe3ff}.pk-list span{display:inline-block;margin:3px 6px 3px 0;padding:4px 8px;background:#075bff44;border:1px solid #25d9ff}.pk-list button{background:none;border:0;color:#ff8a8a;cursor:pointer;font-size:16px}" +
    ".pk-tile{margin-top:6px}@media(max-width:700px){.pk-wrap{height:320px}.pk-wrap.tile{height:auto}}";
  document.head.appendChild(css);
})();

let _wizzPackGeo = null;
async function wizzPackGeo() {
  if (!_wizzPackGeo) { try { _wizzPackGeo = await fetch("assets/mil/packs.json?v=2").then(r => r.json()); } catch (e) { _wizzPackGeo = {}; } }
  return _wizzPackGeo;
}
function wizzPackPage(name) { const m = String(name || "").match(/P[aá]gina\s+(\d+)/i); return m ? m[1].padStart(2, "0") : null; }
// Devuelve { idCarta: [ {id, position, name, status: available|reserved|auction|sold} ] }
// Una carta en subasta queda reservada hasta el año 9999, es decir, hasta que la subasta termine.
async function loadWizzPackItems(cardIds) {
  try {
    const params = new URLSearchParams({ select: "id,card_id,position,name,sold,reserved_until", order: "card_id,position", limit: "1000" });
    if (cardIds && cardIds.length) params.set("card_id", "in.(" + cardIds.join(",") + ")");
    const res = await fetch(WIZZ_SUPABASE_URL + "/rest/v1/wizz_pack_items?" + params, { headers: WIZZ_HEADERS });
    if (!res.ok) return {};
    const now = Date.now(), out = {};
    (await res.json()).forEach(r => { (out[r.card_id] = out[r.card_id] || []).push({ id: r.id, position: r.position, name: r.name, status: r.sold ? "sold" : (r.reserved_until && Date.parse(r.reserved_until) > now ? (r.reserved_until.startsWith("9999") ? "auction" : "reserved") : "available") }); });
    return out;
  } catch (e) { return {}; }
}
function wizzPackOverlay(items, geo, sel) {
  return items.map(it => {
    const b = geo && geo[it.position - 1]; if (!b) return "";
    const st = "left:" + b[0] * 100 + "%;top:" + b[1] * 100 + "%;width:" + b[2] * 100 + "%;height:" + b[3] * 100 + "%";
    if (it.status === "sold") return '<div class="pk-sold" style="' + st + '"><svg viewBox="0 0 100 100" preserveAspectRatio="none"><line x1="0" y1="0" x2="100" y2="100"/><line x1="100" y1="0" x2="0" y2="100"/></svg><b>VENDIDA</b></div>';
    if (it.status === "reserved") return '<div class="pk-res" style="' + st + '"><b>RESERVADA</b></div>';
    if (it.status === "auction") return '<div class="pk-res pk-auc" style="' + st + '"><b>EN SUBASTA</b></div>';
    return '<div class="pk-box' + (it.id === sel ? " sel" : "") + '" data-pk="' + it.id + '" style="' + st + '"></div>';
  }).join("");
}
// Una carta "en subasta" lleva a la página de subastas, aunque esté dentro de otro enlace o de la foto ampliable.
document.addEventListener("click", e => { if (e.target.closest(".pk-auc")) { e.preventDefault(); e.stopPropagation(); location.href = "subastas.html"; } }, true);
// Imagen ampliada con las cartas vendidas tachadas (si el navegador no deja dibujarla, se usa la foto normal).
async function wizzPackZoomSrc(url, items, geo) {
  try {
    const img = await new Promise((ok, no) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => ok(i); i.onerror = no; i.src = url; });
    const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight; const g = c.getContext("2d"); g.drawImage(img, 0, 0);
    items.filter(i => i.status !== "available").forEach(it => {
      const b = geo[it.position - 1]; if (!b) return; const x = b[0] * c.width, y = b[1] * c.height, w = b[2] * c.width, h = b[3] * c.height;
      g.fillStyle = "rgba(0,0,0,.3)"; g.fillRect(x, y, w, h);
      const red = it.status === "reserved" ? "#c98a00" : "#e8302a";
      if (it.status === "sold") { g.strokeStyle = red; g.lineWidth = w * .05; g.lineCap = "round"; g.beginPath(); g.moveTo(x + w * .06, y + h * .04); g.lineTo(x + w * .94, y + h * .96); g.moveTo(x + w * .94, y + h * .04); g.lineTo(x + w * .06, y + h * .96); g.stroke(); }
      const t = { sold: "VENDIDA", reserved: "RESERVADA", auction: "EN SUBASTA" }[it.status], fs = w * (it.status === "sold" ? .15 : .12);
      g.font = "bold " + fs + "px Arial"; const tw = g.measureText(t).width + fs * .9, th = fs * 1.4, rx = x + w / 2 - tw / 2, ry = y + h / 2 - th / 2, r = fs * .3;
      g.fillStyle = red; g.beginPath(); g.moveTo(rx + r, ry); g.arcTo(rx + tw, ry, rx + tw, ry + th, r); g.arcTo(rx + tw, ry + th, rx, ry + th, r); g.arcTo(rx, ry + th, rx, ry, r); g.arcTo(rx, ry, rx + tw, ry, r); g.fill();
      g.fillStyle = "#fff"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(t, x + w / 2, y + h / 2 + fs * .04);
    });
    return c.toDataURL("image/jpeg", .9);
  } catch (e) { return url; }
}
// Cartas elegidas por el cliente: { idPagina: [ {id, name} ] }; el carrito guarda la cantidad = cartas elegidas.
function wizzPicks() { try { return JSON.parse(localStorage.getItem("wizzpicks") || "{}"); } catch (e) { return {}; } }
function wizzSavePicks(p) { localStorage.setItem("wizzpicks", JSON.stringify(p)); }
function wizzPickOptions(items, picked) {
  return '<option value="">— Elige una carta —</option>' + items.map(it => '<option value="' + it.id + '"' + (it.status !== "available" || picked.some(p => p.id === it.id) ? " disabled" : "") + ">" + it.name.replace(/[<>&"]/g, "") + (it.status === "sold" ? " — vendida" : it.status === "reserved" ? " — reservada" : it.status === "auction" ? " — en subasta" : picked.some(p => p.id === it.id) ? " — en tu carrito" : "") + "</option>").join("");
}

// Cuenta de cliente: si hay sesión guardada, rellena los datos del pedido (sin cargar supabase-js).
async function wizzPrefillBuyer() {
  try {
    const s = await wizzSession(); if (!s) return;
    const r = await fetch(WIZZ_SUPABASE_URL + "/rest/v1/wizz_profiles?select=first_name,last_name,phone,email,city,address&limit=1", { headers: { apikey: WIZZ_SUPABASE_PUBLISHABLE_KEY, Authorization: "Bearer " + s.access_token } });
    if (!r.ok) return; const p = (await r.json())[0]; if (!p) return;
    const set = (id, v) => { const el = document.getElementById(id); if (el && !el.value && v) el.value = v; };
    set("buyer", p.first_name); set("surname", p.last_name); set("phone", p.phone); set("email", p.email); set("city", [p.address, p.city].filter(Boolean).join(", "));
    const a = document.getElementById("acct-link"); if (a) a.textContent = "Hola, " + (p.first_name || "mi cuenta");
  } catch (e) {}
}
document.addEventListener("DOMContentLoaded", wizzPrefillBuyer);

// Sesión del cliente sin supabase-js: lee la sesión guardada por cuenta.html y la renueva si venció.
const WIZZ_AUTH_KEY = "sb-vvrfjlsfhbivpbnweujk-auth-token";
let wizzSessionP = null;
function wizzSession() {
  if (wizzSessionP) return wizzSessionP;
  return wizzSessionP = (async () => {
    try {
      const raw = localStorage.getItem(WIZZ_AUTH_KEY); if (!raw) return null;
      const s = JSON.parse(raw); if (!s.access_token) return null;
      if (!s.expires_at || s.expires_at * 1000 > Date.now() + 60000) return s;
      if (!s.refresh_token) return null;
      const r = await fetch(WIZZ_SUPABASE_URL + "/auth/v1/token?grant_type=refresh_token", { method: "POST", headers: { apikey: WIZZ_SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: s.refresh_token }) });
      if (!r.ok) return null;
      const n = await r.json(); if (!n.access_token) return null;
      if (!n.expires_at) n.expires_at = Math.floor(Date.now() / 1000) + (n.expires_in || 3600);
      localStorage.setItem(WIZZ_AUTH_KEY, JSON.stringify(n)); return n;
    } catch (e) { return null; }
  })();
}

// Cartas favoritas del cliente: solo se guardan en su cuenta. No reservan ni descuentan stock.
// Varios clientes pueden tener la misma carta en favoritos.
(function () {
  const css = document.createElement("style");
  css.textContent = ".product{position:relative}.wz-fav{position:absolute;top:6px;right:6px;z-index:3;width:38px;height:38px;border-radius:50%;border:1px solid #25d9ff;background:#050914cc;color:#fff;font-size:20px;line-height:1;cursor:pointer;padding:0}" +
    ".wz-fav.on,.wz-fav-big.on{color:#ff4d6d;border-color:#ff4d6d}.wz-fav-big{margin-top:10px;width:100%;padding:13px;background:transparent;color:#fff;border:1px solid #25d9ff;font-size:16px;font-weight:bold;cursor:pointer}" +
    ".wz-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#101c32;color:#fff;border:1px solid #25d9ff;padding:12px 16px;z-index:9999;font:15px Arial;max-width:90vw;text-align:center}";
  document.head.appendChild(css);
  let favs = null;
  const toast = (m) => { const t = document.createElement("div"); t.className = "wz-toast"; t.innerHTML = m; document.body.appendChild(t); setTimeout(() => t.remove(), 4500); };
  const paint = () => document.querySelectorAll("[data-fav]").forEach((b) => {
    const on = !!(favs && favs.has(b.dataset.fav));
    const txt = b.classList.contains("wz-fav-big") ? (on ? "♥ EN TUS FAVORITOS" : "♡ AGREGAR A FAVORITOS") : (on ? "♥" : "♡");
    if (b.textContent !== txt) b.textContent = txt;
    if (b.classList.contains("on") !== on) b.classList.toggle("on", on);
    b.title = on ? "Quitar de favoritos" : "Agregar a favoritos";
  }) || (favs && favTab());
  // Pestaña "Mis favoritas" en el menú: solo aparece si el cliente inició sesión.
  function favTab() {
    let a = document.getElementById("fav-link");
    if (!a) {
      const acct = document.getElementById("acct-link"), cart = document.getElementById("cartlink");
      if (!acct && !cart) return;
      a = document.createElement("a"); a.id = "fav-link"; a.href = "cuenta.html#favoritos";
      if (acct) acct.after(a); else { a.className = "cart cat"; cart.before(a); }
    }
    const t = "♥ Mis favoritas (" + (favs ? favs.size : 0) + ")"; if (a.textContent !== t) a.textContent = t;
  }
  async function load() {
    const s = await wizzSession(); if (!s) return;
    try {
      const r = await fetch(WIZZ_SUPABASE_URL + "/rest/v1/wizz_favorites?select=card_id", { headers: { apikey: WIZZ_SUPABASE_PUBLISHABLE_KEY, Authorization: "Bearer " + s.access_token } });
      favs = r.ok ? new Set((await r.json()).map((x) => x.card_id)) : null;
    } catch (e) { favs = null; }
    paint();
  }
  document.addEventListener("click", async (e) => {
    const b = e.target.closest && e.target.closest("[data-fav]"); if (!b) return;
    e.preventDefault(); e.stopPropagation();
    const s = await wizzSession();
    if (!s) return toast('Para guardar favoritos <a href="cuenta.html#ingresar" style="color:#25d9ff">ingresa o crea tu cuenta</a>.');
    const id = b.dataset.fav, on = !(favs && favs.has(id));
    const h = { apikey: WIZZ_SUPABASE_PUBLISHABLE_KEY, Authorization: "Bearer " + s.access_token, "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=minimal" };
    const r = on ? await fetch(WIZZ_SUPABASE_URL + "/rest/v1/wizz_favorites", { method: "POST", headers: h, body: JSON.stringify({ user_id: s.user && s.user.id, card_id: id }) })
                 : await fetch(WIZZ_SUPABASE_URL + "/rest/v1/wizz_favorites?card_id=eq." + encodeURIComponent(id), { method: "DELETE", headers: h });
    if (!r.ok) return toast("No pudimos guardar el favorito. Intenta de nuevo.");
    favs = favs || new Set(); on ? favs.add(id) : favs.delete(id); paint();
    toast(on ? '♥ Guardada en tus favoritos (no se reserva). Verlos en <a href="cuenta.html" style="color:#25d9ff">Mi cuenta</a>.' : "Quitada de tus favoritos.");
  }, true);
  new MutationObserver(() => { if (favs) paint(); }).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", load);
})();
