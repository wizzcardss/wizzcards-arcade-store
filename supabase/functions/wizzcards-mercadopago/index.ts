import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.16";

// Pago con Mercado Pago (Checkout Pro).
//   POST {action:"config"}            -> { enabled, feePct }
//   POST {action:"create", ...pedido}  -> crea el pedido (reserva stock por 24 horas) y la preferencia en Mercado Pago; devuelve { payment_url, order }
//   POST {action:"status", order}      -> { status, order_number } (busca el pago en Mercado Pago si sigue pendiente)
//   POST ?notify=1 (webhook de MP)     -> id de pago -> GET /v1/payments/{id} -> marca pagado o anula
//   GET ?return=1&order=… (el cliente vuelve de MP) -> revisa el pago y redirige a pago.html
const SITE = "https://wizzcards.cl";
const allowedOrigins = new Set(["https://wizzcards.cl", "https://www.wizzcards.cl", "https://wizzcardss.github.io"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const cors = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && allowedOrigins.has(origin) ? origin : "https://wizzcards.cl",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
});
const json = (body: unknown, status = 200, origin: string | null = null) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(origin), "Content-Type": "application/json" } });
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));
const validEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const money = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 });
const sha256 = async (v: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)))).map((b) => b.toString(16).padStart(2, "0")).join("");
const clean = (v?: string) => v?.trim().replace(/^["']|["']$/g, "");

const env = () => ({
  url: Deno.env.get("SUPABASE_URL"),
  service: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEY"),
  token: clean(Deno.env.get("MP_ACCESS_TOKEN")),
  gmailUser: Deno.env.get("GMAIL_USER"),
  gmailPass: Deno.env.get("GMAIL_APP_PASSWORD"),
});
type Env = ReturnType<typeof env>;
const ready = (e: Env) => !!(e.url && e.service && e.token);
const db = (e: Env) => createClient(e.url!, e.service!, { auth: { persistSession: false, autoRefreshToken: false } });
const MP = "https://api.mercadopago.com";

async function mp(e: Env, method: "GET" | "POST", path: string, body?: unknown, idem?: string) {
  const headers: Record<string, string> = { Authorization: "Bearer " + e.token };
  if (body) headers["Content-Type"] = "application/json";
  if (idem) headers["X-Idempotency-Key"] = idem;
  const r = await fetch(MP + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 300) }; }
  return { ok: r.ok, status: r.status, data };
}

// Aplica al pedido el estado real de un pago de Mercado Pago (siempre consultado a la API, nunca confiado del aviso).
async function applyPayment(e: Env, admin: any, p: any, expectedOrder?: string) {
  const orderId = String(p?.external_reference || "");
  if (!UUID.test(orderId) || (expectedOrder && orderId !== expectedOrder)) return null;
  const st = String(p.status || "");
  if (st === "approved" && String(p.currency_id || "CLP") === "CLP") {
    const amount = Math.round(Number(p.transaction_amount));
    const { data: res, error } = await admin.rpc("wizz_mark_order_paid", { p_order: orderId, p_provider: "mercadopago", p_reference: String(p.id), p_amount: amount });
    if (error) { console.error("mark paid failed", error.message); return null; }
    if (!res?.ok) { console.error("mark paid rejected", res); return null; }
    if (res.newly) await sendPaidEmails(e, admin, orderId, !!res.oversold).catch((err) => console.error("paid emails failed", err));
    return "paid";
  }
  return st === "rejected" || st === "cancelled" ? "rejected" : "awaiting_payment";
}
async function confirmPaymentId(e: Env, admin: any, paymentId: string, expectedOrder?: string) {
  if (!/^\d{1,20}$/.test(paymentId)) return null;
  const f = await mp(e, "GET", "/v1/payments/" + paymentId);
  if (!f.ok) { console.error("MP payment get failed", f.status, f.data?.message); return null; }
  return applyPayment(e, admin, f.data, expectedOrder);
}
// Busca los pagos del pedido; si alguno está aprobado lo marca pagado.
async function confirmOrder(e: Env, admin: any, orderId: string) {
  const f = await mp(e, "GET", "/v1/payments/search?sort=date_created&criteria=desc&external_reference=" + orderId);
  if (!f.ok) { console.error("MP search failed", f.status, f.data?.message); return null; }
  const list: any[] = f.data?.results || [];
  const approved = list.find((p) => p.status === "approved");
  if (approved) return applyPayment(e, admin, approved, orderId);
  return "awaiting_payment";
}

async function sendPaidEmails(e: Env, admin: any, orderId: string, oversold: boolean) {
  if (!e.gmailUser || !e.gmailPass) return;
  const { data: o } = await admin.from("orders").select("order_number,total_clp,subtotal_clp,payment_fee_clp,customer_name,customer_email,customer_phone,shipping_address,customer_notes,payment_reference,order_items(quantity,unit_price_clp,line_total_clp,cards(player_name,title,team_name,variant,card_number))").eq("id", orderId).single();
  if (!o) return;
  const lines = (o.order_items || []).map((it: any) => {
    const c = it.cards || {};
    const name = [c.player_name || c.title || "Carta", c.team_name, c.variant, c.card_number ? "#" + c.card_number : ""].filter(Boolean).join(" · ");
    return { name, q: it.quantity, total: it.line_total_clp ?? it.quantity * it.unit_price_clp };
  });
  const list = lines.map((l: any) => `<li>${l.q} × ${esc(l.name)} — ${money.format(l.total)}</li>`).join("");
  const text = lines.map((l: any) => l.q + " x " + l.name + " — " + money.format(l.total)).join("\n");
  const city = o.shipping_address?.city || "No indicada";
  const fee = Number(o.payment_fee_clp || 0);
  const pct = fee && o.subtotal_clp ? (Math.round(fee / (o.subtotal_clp + fee) * 1000) / 10).toString().replace(".", ",") + "%" : "";
  const feeText = fee ? "\nSubtotal cartas: " + money.format(o.subtotal_clp) + "\nRecargo pago con tarjeta (" + pct + "): " + money.format(fee) : "";
  const feeHtml = fee ? `<p>Subtotal cartas: ${money.format(o.subtotal_clp)}<br>Recargo pago con tarjeta (${pct}): ${money.format(fee)}</p>` : "";
  const t = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user: e.gmailUser, pass: e.gmailPass.replace(/\s/g, "") }, connectionTimeout: 12000, greetingTimeout: 12000, socketTimeout: 20000 });
  await t.sendMail({
    from: { name: "WizzCards", address: e.gmailUser }, to: "Wizzcardss@gmail.com",
    replyTo: { name: o.customer_name, address: o.customer_email },
    subject: (oversold ? "⚠️ REVISAR STOCK — " : "") + "PAGADO con Mercado Pago — Pedido #" + o.order_number + " — " + o.customer_name,
    text: "PEDIDO PAGADO CON MERCADO PAGO #" + o.order_number + "\nCliente: " + o.customer_name + "\nTeléfono: " + o.customer_phone + "\nCorreo: " + o.customer_email + "\nComuna: " + city + "\n\n" + text + feeText + "\n\nTOTAL PAGADO: " + money.format(o.total_clp) + "\nPago Mercado Pago (n°): " + o.payment_reference + "\nComentarios: " + (o.customer_notes || "") + (oversold ? "\n\nOJO: una carta ya no tenía stock suficiente al confirmarse el pago. Contacta al cliente." : ""),
    html: `<h2>✅ Pedido #${o.order_number} PAGADO con Mercado Pago</h2>
      ${oversold ? "<p style='color:#b00'><b>OJO:</b> una carta ya no tenía stock suficiente cuando se confirmó el pago. Revisa y contacta al cliente.</p>" : ""}
      <p><b>Cliente:</b> ${esc(o.customer_name)}<br><b>Teléfono:</b> ${esc(o.customer_phone)}<br><b>Correo:</b> ${esc(o.customer_email)}<br><b>Comuna / ciudad:</b> ${esc(city)}</p>
      <ul>${list}</ul>${feeHtml}<h3>Total pagado: ${money.format(o.total_clp)}</h3>
      <p><b>Comentarios:</b><br>${esc(o.customer_notes || "Sin comentarios").replace(/\n/g, "<br>")}</p>
      <p><small>Pago Mercado Pago (n°): ${esc(o.payment_reference)}. El stock ya se descontó en la tienda.</small></p>`,
  });
  await t.sendMail({
    from: { name: "WizzCards", address: e.gmailUser }, to: o.customer_email,
    replyTo: { name: "WizzCards", address: "Wizzcardss@gmail.com" },
    subject: "¡Pago recibido! Pedido #" + o.order_number + " — WizzCards",
    text: "Hola " + o.customer_name + ", recibimos tu pago con Mercado Pago.\n\n" + text + feeText + "\n\nTotal pagado: " + money.format(o.total_clp) + "\n\nTe contactaremos para coordinar el envío (Starken o Bluexpress) o la entrega.\n\nWizzCards — Hunt The Rare.",
    html: `<h2>¡Pago recibido! 🎉</h2><p>Hola ${esc(o.customer_name)}, recibimos tu pago del pedido <b>#${o.order_number}</b>.</p>
      <ul>${list}</ul>${feeHtml}<p><b>Total pagado: ${money.format(o.total_clp)}</b></p>
      <p>Te contactaremos para coordinar el envío (Starken o Bluexpress) o la entrega.</p><p>¡Gracias por comprar en WizzCards!<br><b>Hunt The Rare</b></p>`,
  });
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  const e = env();
  const reqUrl = new URL(req.url);
  const q = reqUrl.searchParams;

  // El cliente vuelve de Mercado Pago: se revisa el pago y se le manda a pago.html.
  if (q.get("return") === "1") {
    const orderId = q.get("order") || "";
    const paymentId = q.get("payment_id") || q.get("collection_id") || "";
    if (ready(e) && UUID.test(orderId) && paymentId) await confirmPaymentId(e, db(e), paymentId, orderId).catch((err) => console.error("return confirm", err));
    return new Response(null, { status: 303, headers: { Location: SITE + "/pago.html?via=mp" + (UUID.test(orderId) ? "&pedido=" + orderId : "") } });
  }

  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "Método no permitido." }, 405, origin);

  // Aviso de Mercado Pago (webhook o IPN). Solo trae el id: el estado se consulta a la API con nuestro token.
  if (q.get("notify") === "1") {
    try {
      if (!ready(e)) return new Response("not configured", { status: 503 });
      let b: any = {};
      try { b = await req.json(); } catch { /* IPN sin cuerpo */ }
      const topic = String(b.type || b.topic || q.get("type") || q.get("topic") || "");
      const id = String(b.data?.id || q.get("data.id") || q.get("id") || "");
      if (topic !== "payment" || !id) return new Response("ignored", { status: 200 });
      const status = await confirmPaymentId(e, db(e), id);
      return new Response(status ? "ok" : "error", { status: status ? 200 : 500 });
    } catch (err) {
      console.error("notify error", err);
      return new Response("error", { status: 500 });
    }
  }

  if (origin && !allowedOrigins.has(origin)) return json({ error: "Origen no autorizado." }, 403, origin);
  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: "Solicitud inválida." }, 400, origin); }
  const action = String(body.action || "");

  if (action === "config") {
    let feePct = 0;
    if (ready(e)) {
      const { data } = await db(e).from("wizz_payment_settings").select("fee_permille").eq("provider", "mercadopago").maybeSingle();
      feePct = Number(data?.fee_permille || 0) / 10;
    }
    return json({ enabled: ready(e), feePct }, 200, origin);
  }
  if (!ready(e)) return json({ error: "El pago con Mercado Pago todavía no está activado." }, 503, origin);
  const admin = db(e);

  if (action === "status") {
    const orderId = String(body.order || "");
    if (!UUID.test(orderId)) return json({ error: "Pedido inválido." }, 400, origin);
    const { data: o } = await admin.from("orders").select("status,order_number,total_clp,expires_at").eq("id", orderId).eq("payment_provider", "mercadopago").maybeSingle();
    if (!o) return json({ error: "Pedido no encontrado." }, 404, origin);
    let status = o.status;
    if (status === "awaiting_payment" || status === "cancelled") {
      const r = await confirmOrder(e, admin, orderId);
      if (r === "paid") status = "paid";
    }
    if (status === "awaiting_payment" && body.final && o.expires_at && new Date(o.expires_at).getTime() < Date.now()) status = "cancelled";
    return json({ status, order_number: o.order_number, total: o.total_clp }, 200, origin);
  }
  if (action !== "create") return json({ error: "Acción inválida." }, 400, origin);
  if (typeof body.website === "string" && body.website.trim()) return json({ error: "Solicitud inválida." }, 400, origin);
  const firstName = String(body.firstName || "").trim().slice(0, 80);
  const lastName = String(body.lastName || "").trim().slice(0, 80);
  const phone = String(body.phone || "").trim().slice(0, 40);
  const email = String(body.email || "").trim().toLowerCase().slice(0, 254);
  const city = String(body.city || "").trim().slice(0, 120);
  const notes = String(body.notes || "").trim().slice(0, 1500);
  const items = Array.isArray(body.items) ? body.items : [];
  if (!firstName || !lastName || !phone || !validEmail(email)) return json({ error: "Completa nombre, apellido, teléfono y un correo electrónico válido." }, 400, origin);
  if (!items.length || items.length > 30) return json({ error: "El carrito está vacío o contiene demasiadas cartas." }, 400, origin);
  for (const it of items) {
    if (!UUID.test(String(it.id || "")) || !Number.isInteger(Number(it.quantity)) || Number(it.quantity) < 1 || Number(it.quantity) > 50) return json({ error: "Hay una carta o cantidad inválida en el carrito." }, 400, origin);
  }

  const ip = req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const { data: allowed } = await admin.rpc("consume_wizz_order_email_rate_limit", { p_ip_hash: await sha256("mp:" + ip), p_limit: 8, p_window_minutes: 15 });
  if (allowed === false) return json({ error: "Has intentado varias veces. Espera 15 minutos e inténtalo nuevamente." }, 429, origin);

  const fullName = firstName + " " + lastName;
  const { data: created, error: createError } = await admin.rpc("wizz_create_payment_order", {
    p_provider: "mercadopago",
    p_items: items.map((it: any) => ({ id: String(it.id), quantity: Number(it.quantity), picks: Array.isArray(it.picks) ? it.picks.map((x: any) => String(x)).filter((x: string) => UUID.test(x)).slice(0, 50) : [] })),
    p_name: fullName, p_email: email, p_phone: phone, p_city: city, p_notes: notes,
  });
  if (createError) {
    const m = createError.message || "";
    const card = m.split(":").slice(1).join(":").trim();
    if (m.startsWith("SIN_STOCK")) return json({ error: (card || "Una carta") + " ya no está disponible (puede estar en otro pago en curso). Actualiza tu carrito." }, 409, origin);
    if (m.startsWith("CARTA_DE_VENDEDOR")) return json({ error: (card || "Una carta") + " es de un vendedor asociado: consúltala por WhatsApp o envía el pedido con el formulario." }, 409, origin);
    if (m.startsWith("ELECCION_NO_DISPONIBLE")) return json({ error: "Una de las cartas que elegiste en " + (card || "la página") + " acaba de ser tomada por otro cliente. Actualiza la página y elige otra." }, 409, origin);
    if (m.startsWith("ELECCION_INVALIDA")) return json({ error: "Elige la carta que quieres en " + (card || "la página") + " antes de pagar." }, 409, origin);
    if (m.startsWith("CARTA_NO_DISPONIBLE")) return json({ error: "Una de las cartas ya no está publicada. Actualiza el catálogo." }, 409, origin);
    console.error("create order failed", m);
    return json({ error: "No pudimos crear el pedido. Intenta nuevamente." }, 500, origin);
  }
  const order = Array.isArray(created) ? created[0] : created;
  const fn = e.url + "/functions/v1/wizzcards-mercadopago";
  const back = fn + "?return=1&order=" + order.order_id;
  const f = await mp(e, "POST", "/checkout/preferences", {
    items: [{ id: String(order.order_number), title: "WizzCards - Pedido #" + order.order_number, quantity: 1, unit_price: Number(order.total), currency_id: "CLP" }],
    payer: { name: firstName, surname: lastName, email },
    external_reference: order.order_id,
    back_urls: { success: back, failure: back, pending: back },
    auto_return: "approved",
    notification_url: fn + "?notify=1",
    statement_descriptor: "WIZZCARDS",
    expires: true,
    expiration_date_to: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    payment_methods: { installments: 1 },
    metadata: { pedido: order.order_number, telefono: phone },
  }, order.order_id);
  if (!f.ok || !f.data?.init_point) {
    console.error("MP preference failed", f.status, f.data?.message, f.data?.error);
    await admin.rpc("wizz_cancel_payment_order", { p_order: order.order_id });
    return json({ error: "No pudimos iniciar el pago con Mercado Pago. Puedes enviar tu pedido con el botón de solicitud y pagar por transferencia." }, 502, origin);
  }
  await admin.from("orders").update({ payment_reference: String(f.data.id || ""), payment_url: f.data.init_point }).eq("id", order.order_id);
  return json({ payment_url: f.data.init_point, order: order.order_id, order_number: order.order_number }, 200, origin);
});
