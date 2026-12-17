import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.16";

// Pago con Khipu (API v3).
//   POST {action:"config"}            -> { enabled }
//   POST {action:"create", ...pedido}  -> crea el pedido (reserva stock) y el cobro; devuelve { payment_url, order }
//   POST {action:"status", order}      -> { status, order_number } (consulta Khipu si sigue pendiente)
//   POST ?notify=1 (lo llama Khipu)    -> confirma el pago consultándolo a Khipu y lo marca pagado
const KHIPU_API = "https://payment-api.khipu.com/v3";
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

const env = () => ({
  url: Deno.env.get("SUPABASE_URL"),
  service: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEY"),
  khipuKey: Deno.env.get("KHIPU_API_KEY")?.trim().replace(/^["']|["']$/g, ""),
  gmailUser: Deno.env.get("GMAIL_USER"),
  gmailPass: Deno.env.get("GMAIL_APP_PASSWORD"),
});
const db = (e: ReturnType<typeof env>) => createClient(e.url!, e.service!, { auth: { persistSession: false, autoRefreshToken: false } });

async function khipu(e: ReturnType<typeof env>, path: string, body?: unknown) {
  const r = await fetch(KHIPU_API + path, {
    method: body ? "POST" : "GET",
    headers: { "x-api-key": e.khipuKey!, "Content-Type": "application/json", "Accept": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 300) }; }
  return { ok: r.ok, status: r.status, data };
}

// Confirma con Khipu (nunca confía solo en lo que llega) y marca el pedido pagado. Devuelve el estado del pedido.
async function confirm(e: ReturnType<typeof env>, admin: any, paymentId: string, expectedOrder?: string) {
  const k = await khipu(e, "/payments/" + encodeURIComponent(paymentId));
  if (!k.ok) { console.error("Khipu get payment failed", k.status, k.data); return null; }
  const p = k.data;
  const orderId = String(p.transaction_id || "");
  if (!UUID.test(orderId) || (expectedOrder && orderId !== expectedOrder)) return null;
  if (p.status !== "done" || String(p.currency) !== "CLP") return "awaiting_payment";
  const amount = Math.round(Number(p.amount));
  const { data: res, error } = await admin.rpc("wizz_mark_khipu_paid", { p_order: orderId, p_payment_id: paymentId, p_amount: amount });
  if (error) { console.error("mark paid failed", error.message); return null; }
  if (!res?.ok) { console.error("mark paid rejected", res); return null; }
  if (res.newly) await sendPaidEmails(e, admin, orderId, !!res.oversold).catch((err) => console.error("paid emails failed", err));
  return "paid";
}

async function sendPaidEmails(e: ReturnType<typeof env>, admin: any, orderId: string, oversold: boolean) {
  if (!e.gmailUser || !e.gmailPass) return;
  const { data: o } = await admin.from("orders").select("order_number,total_clp,customer_name,customer_email,customer_phone,shipping_address,customer_notes,payment_reference,order_items(quantity,unit_price_clp,line_total_clp,cards(player_name,title,team_name,variant,card_number))").eq("id", orderId).single();
  if (!o) return;
  const lines = (o.order_items || []).map((it: any) => {
    const c = it.cards || {};
    const name = [c.player_name || c.title || "Carta", c.team_name, c.variant, c.card_number ? "#" + c.card_number : ""].filter(Boolean).join(" · ");
    return { name, q: it.quantity, total: it.line_total_clp ?? it.quantity * it.unit_price_clp };
  });
  const list = lines.map((l: any) => `<li>${l.q} × ${esc(l.name)} — ${money.format(l.total)}</li>`).join("");
  const text = lines.map((l: any) => l.q + " x " + l.name + " — " + money.format(l.total)).join("\n");
  const city = o.shipping_address?.city || "No indicada";
  const t = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user: e.gmailUser, pass: e.gmailPass.replace(/\s/g, "") }, connectionTimeout: 12000, greetingTimeout: 12000, socketTimeout: 20000 });
  await t.sendMail({
    from: { name: "WizzCards", address: e.gmailUser }, to: "Wizzcardss@gmail.com",
    replyTo: { name: o.customer_name, address: o.customer_email },
    subject: (oversold ? "⚠️ REVISAR STOCK — " : "") + "PAGADO con Khipu — Pedido #" + o.order_number + " — " + o.customer_name,
    text: "PEDIDO PAGADO CON KHIPU #" + o.order_number + "\nCliente: " + o.customer_name + "\nTeléfono: " + o.customer_phone + "\nCorreo: " + o.customer_email + "\nComuna: " + city + "\n\n" + text + "\n\nTOTAL PAGADO: " + money.format(o.total_clp) + "\nPago Khipu: " + o.payment_reference + "\nComentarios: " + (o.customer_notes || "") + (oversold ? "\n\nOJO: una carta ya no tenía stock suficiente al confirmarse el pago. Contacta al cliente." : ""),
    html: `<h2>✅ Pedido #${o.order_number} PAGADO con Khipu</h2>
      ${oversold ? "<p style='color:#b00'><b>OJO:</b> una carta ya no tenía stock suficiente cuando se confirmó el pago. Revisa y contacta al cliente.</p>" : ""}
      <p><b>Cliente:</b> ${esc(o.customer_name)}<br><b>Teléfono:</b> ${esc(o.customer_phone)}<br><b>Correo:</b> ${esc(o.customer_email)}<br><b>Comuna / ciudad:</b> ${esc(city)}</p>
      <ul>${list}</ul><h3>Total pagado: ${money.format(o.total_clp)}</h3>
      <p><b>Comentarios:</b><br>${esc(o.customer_notes || "Sin comentarios").replace(/\n/g, "<br>")}</p>
      <p><small>Pago Khipu: ${esc(o.payment_reference)}. El stock ya se descontó en la tienda.</small></p>`,
  });
  await t.sendMail({
    from: { name: "WizzCards", address: e.gmailUser }, to: o.customer_email,
    replyTo: { name: "WizzCards", address: "Wizzcardss@gmail.com" },
    subject: "¡Pago recibido! Pedido #" + o.order_number + " — WizzCards",
    text: "Hola " + o.customer_name + ", recibimos tu pago con Khipu.\n\n" + text + "\n\nTotal pagado: " + money.format(o.total_clp) + "\n\nTe contactaremos para coordinar el envío (Starken o Bluexpress) o la entrega.\n\nWizzCards — Hunt The Rare.",
    html: `<h2>¡Pago recibido! 🎉</h2><p>Hola ${esc(o.customer_name)}, recibimos tu pago del pedido <b>#${o.order_number}</b>.</p>
      <ul>${list}</ul><p><b>Total pagado: ${money.format(o.total_clp)}</b></p>
      <p>Te contactaremos para coordinar el envío (Starken o Bluexpress) o la entrega.</p><p>¡Gracias por comprar en WizzCards!<br><b>Hunt The Rare</b></p>`,
  });
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "Método no permitido." }, 405, origin);
  const e = env();
  const reqUrl = new URL(req.url);

  // Aviso de Khipu: se confirma consultando el pago a Khipu con nuestra API key.
  if (reqUrl.searchParams.get("notify") === "1") {
    try {
      if (!e.url || !e.service || !e.khipuKey) return new Response("not configured", { status: 503 });
      const raw = await req.text();
      let paymentId = "";
      try { paymentId = String(JSON.parse(raw).payment_id || ""); } catch { paymentId = new URLSearchParams(raw).get("payment_id") || ""; }
      if (!/^[A-Za-z0-9]{6,40}$/.test(paymentId)) return new Response("bad request", { status: 400 });
      const status = await confirm(e, db(e), paymentId);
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

  if (action === "diag" && e.khipuKey) {
    // Diagnóstico sin revelar la clave: solo forma de la clave y respuesta de Khipu.
    const k = e.khipuKey;
    const r1 = await fetch(KHIPU_API + "/banks", { headers: { "x-api-key": k } });
    const r2 = await fetch("https://khipu.com/api/3.0/banks", { headers: { "x-api-key": k }, redirect: "manual" });
    return json({ v3: r1.status, alt: r2.status, len: k.length, uuidLike: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k), hasSpace: /\s/.test(k), hasColon: k.includes(":"), digitsOnly: /^\d+$/.test(k), hasDash: k.includes("-"), hasLetters: /[a-z]/i.test(k), hasSymbols: /[^a-z0-9-]/i.test(k) }, 200, origin);
  }
  if (action === "config") return json({ enabled: !!(e.url && e.service && e.khipuKey) }, 200, origin);
  if (!e.url || !e.service || !e.khipuKey) return json({ error: "El pago con Khipu todavía no está activado." }, 503, origin);
  const admin = db(e);

  if (action === "status") {
    const orderId = String(body.order || "");
    if (!UUID.test(orderId)) return json({ error: "Pedido inválido." }, 400, origin);
    const { data: o } = await admin.from("orders").select("status,order_number,total_clp,payment_reference").eq("id", orderId).eq("payment_provider", "khipu").maybeSingle();
    if (!o) return json({ error: "Pedido no encontrado." }, 404, origin);
    let status = o.status;
    if (status !== "paid" && o.payment_reference) status = (await confirm(e, admin, o.payment_reference, orderId)) === "paid" ? "paid" : status;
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
  const { data: allowed } = await admin.rpc("consume_wizz_order_email_rate_limit", { p_ip_hash: await sha256("khipu:" + ip), p_limit: 8, p_window_minutes: 15 });
  if (allowed === false) return json({ error: "Has intentado varias veces. Espera 15 minutos e inténtalo nuevamente." }, 429, origin);

  const fullName = firstName + " " + lastName;
  const { data: created, error: createError } = await admin.rpc("wizz_create_khipu_order", {
    p_items: items.map((it: any) => ({ id: String(it.id), quantity: Number(it.quantity) })),
    p_name: fullName, p_email: email, p_phone: phone, p_city: city, p_notes: notes,
  });
  if (createError) {
    const m = createError.message || "";
    const card = m.split(":").slice(1).join(":").trim();
    if (m.startsWith("SIN_STOCK")) return json({ error: (card || "Una carta") + " ya no está disponible (puede estar en otro pago en curso). Actualiza tu carrito." }, 409, origin);
    if (m.startsWith("CARTA_DE_VENDEDOR")) return json({ error: (card || "Una carta") + " es de un vendedor asociado: consúltala por WhatsApp o envía el pedido con el formulario." }, 409, origin);
    if (m.startsWith("CARTA_NO_DISPONIBLE")) return json({ error: "Una de las cartas ya no está publicada. Actualiza el catálogo." }, 409, origin);
    console.error("create order failed", m);
    return json({ error: "No pudimos crear el pedido. Intenta nuevamente." }, 500, origin);
  }
  const order = Array.isArray(created) ? created[0] : created;
  const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const back = SITE + "/pago.html?pedido=" + order.order_id;
  const k = await khipu(e, "/payments", {
    subject: "WizzCards — Pedido #" + order.order_number,
    amount: order.total,
    currency: "CLP",
    transaction_id: order.order_id,
    return_url: back,
    cancel_url: back + "&cancelado=1",
    notify_url: e.url + "/functions/v1/wizzcards-khipu?notify=1",
    notify_api_version: "3.0",
    expires_date: expires,
    payer_email: email,
    payer_name: fullName,
    send_email: false,
  });
  if (!k.ok || !k.data?.payment_url) {
    console.error("Khipu create failed", k.status, k.data);
    await admin.rpc("wizz_cancel_khipu_order", { p_order: order.order_id });
    return json({ error: "No pudimos iniciar el pago con Khipu. Puedes enviar tu pedido con el botón de solicitud y pagar por transferencia." }, 502, origin);
  }
  await admin.from("orders").update({ payment_reference: String(k.data.payment_id), payment_url: k.data.payment_url }).eq("id", order.order_id);
  return json({ payment_url: k.data.payment_url, order: order.order_id, order_number: order.order_number }, 200, origin);
});
