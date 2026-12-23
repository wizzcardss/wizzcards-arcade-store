import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.16";

// Subastas de 24 horas: correos y pago con tarjeta del ganador.
//   POST {action:"run"}           -> envía los correos pendientes y revisa pagos cuyo plazo venció (lo llama la base de datos)
//   POST {action:"pay", auction}  -> con la sesión del ganador: crea el pago en Mercado Pago y devuelve { payment_url }
//   GET  ?return=1&order=…        -> el cliente vuelve de Mercado Pago: confirma el pago y lo lleva a la página de subastas
// El pago lo confirma wizzcards-mercadopago (mismo aviso y mismo correo que una compra normal).
const PAGES: Record<string, string> = {
  "https://wizzcards.cl": "https://wizzcards.cl/subastas.html",
  "https://www.wizzcards.cl": "https://wizzcards.cl/subastas.html",
  "https://wizzcardss.github.io": "https://wizzcardss.github.io/wizzcards-arcade-store/subastas.html?preview",
};
const PAGE = PAGES[Deno.env.get("AUCTIONS_SITE") || "https://wizzcards.cl"];
const STORE = "Wizzcardss@gmail.com";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const cors = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && PAGES[origin] ? origin : "https://wizzcards.cl",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
});
const json = (body: unknown, status = 200, origin: string | null = null) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(origin), "Content-Type": "application/json" } });
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const clp = (n: number) => new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 }).format(n || 0);
const when = (d: string) => new Date(d).toLocaleString("es-CL", { timeZone: "America/Santiago", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

type Mail = { subject: string; lines: string[]; button?: string };
// deno-lint-ignore no-explicit-any
function compose(m: any): Mail | null {
  const pay = `Puedes pagar por transferencia, sin recargo, o con tarjeta de débito o crédito en Mercado Pago, con el recargo habitual de la tienda. Las subastas no se pagan en efectivo.`;
  const contact = `Contacto: ${m.winner_email || "sin correo"} · ${m.winner_phone || "sin teléfono"}`;
  switch (m.kind) {
    case "outbid": return { subject: `Superaron tu oferta: ${m.title}`, lines: [`La oferta más alta por ${m.title} ahora es de ${clp(m.amount)}.`, `La subasta termina el ${when(m.ends_at)}. Todavía puedes recuperarla.`], button: "Volver a ofertar" };
    case "won": return { subject: `¡Ganaste la subasta! ${m.title}`, lines: [`Ganaste ${m.title} por ${clp(m.amount)}.`, `Tienes hasta el ${when(m.pay_due_at)} para pagar.`, pay, `Con el pago verificado coordinamos el envío, que se paga aparte. Si no pagas a tiempo recibes un strike; con 3 strikes ya no puedes participar en subastas.`], button: "Pagar ahora" };
    case "second": return { subject: `Puede ser tuya: ${m.title}`, lines: [`La persona que ganó la subasta no pagó, y tu oferta de ${clp(m.amount)} fue la siguiente.`, `Si quieres comprar, tienes hasta el ${when(m.pay_due_at)} para pagar. Si no, no tienes que hacer nada y no recibes ningún strike.`, pay], button: "Pagar ahora" };
    case "strike": return { subject: `Subasta sin pagar: strike ${m.strikes} de 3`, lines: [`No recibimos tu pago de ${clp(m.amount)} por ${m.title}, así que perdiste la compra y tienes un strike.`, m.strikes >= 3 ? "Con 3 strikes ya no puedes participar en las subastas de WizzCards." : `Llevas ${m.strikes} de 3. Al tercero ya no podrás participar en subastas.`, "Si crees que es un error, responde este correo."] };
    case "paid": return { subject: `¡Pago recibido! ${m.title}`, lines: [`Recibimos tu transferencia de ${clp(m.amount)} por ${m.title}.`, "Te contactaremos para coordinar el envío por Starken o Bluexpress, o la entrega."] };
    case "store_won": return { subject: `Subasta adjudicada: ${m.title}`, lines: [`${m.winner_name} ganó con ${clp(m.amount)}.`, contact, "Tiene 24 horas para pagar. Ya le enviamos el correo con el enlace."] };
    case "store_none": return { subject: `Subasta caducada: ${m.title}`, lines: ["Terminó sin ofertas. Lo que estaba en subasta volvió a la venta en el catálogo."] };
    case "store_transfer": return { subject: `Revisa una transferencia: ${m.title}`, lines: [`${m.winner_name} avisó que transfirió ${clp(m.amount)}.`, contact, "Revisa tu cuenta y confirma en la administración de subastas si llegó o no."] };
    case "store_second": return { subject: `Pasó a la segunda oferta: ${m.title}`, lines: [`El ganador no pagó y recibió un strike. Se ofreció a la segunda persona por ${clp(m.amount)}, con 24 horas para pagar.`] };
    case "store_unsold": return { subject: `Subasta sin vender: ${m.title}`, lines: ["Nadie pagó dentro del plazo. Lo que estaba en subasta volvió a la venta en el catálogo."] };
  }
  return null;
}

// deno-lint-ignore no-explicit-any
async function run(db: any, url: string) {
  // Antes de dar por impago un pedido con tarjeta, se le pregunta a Mercado Pago.
  const { data: late } = await db.from("wizz_auctions").select("order_id").eq("status", "awaiting_payment").not("order_id", "is", null).lte("pay_due_at", new Date().toISOString());
  for (const a of late || []) await fetch(url + "/functions/v1/wizzcards-mercadopago", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "status", order: a.order_id }) }).then((r) => r.text()).catch((e) => console.error("status", e));

  const user = Deno.env.get("GMAIL_USER"), pass = Deno.env.get("GMAIL_APP_PASSWORD");
  if (!user || !pass) return { error: "Falta configuración de correo" };
  const { data: mails, error } = await db.rpc("wizz_auction_claim_emails");
  if (error) { console.error("claim", error.message); return { error: "No se pudieron leer los correos" }; }
  if (!mails?.length) return { sent: 0 };
  const smtp = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, pool: true, maxConnections: 1, auth: { user, pass: pass.replace(/\s/g, "") }, connectionTimeout: 12000, greetingTimeout: 12000, socketTimeout: 20000 });
  let sent = 0;
  for (const m of mails) {
    const mail = compose(m), store = String(m.kind).startsWith("store_"), to = store ? STORE : m.email;
    try {
      if (mail && to) {
        const hello = store ? "" : `Hola ${m.first_name || ""}:`.replace(" :", ":");
        await smtp.sendMail({
          from: { name: "WizzCards", address: user }, to, replyTo: { name: "WizzCards", address: STORE }, subject: mail.subject.replace(/[\r\n]+/g, " "),
          text: [hello, ...mail.lines, mail.button ? `${mail.button}: ${PAGE}` : "", "WizzCards · Hunt The Rare"].filter(Boolean).join("\n\n"),
          html: `<div style="font-family:Arial;max-width:560px;font-size:16px;line-height:1.5"><h2>${esc(mail.subject)}</h2>${hello ? `<p>${esc(hello)}</p>` : ""}${mail.lines.map((l) => `<p>${esc(l)}</p>`).join("")}${mail.button ? `<p><a href="${esc(PAGE)}" style="display:inline-block;padding:12px 18px;background:#075bff;color:#fff;text-decoration:none;border-radius:4px;font-weight:bold">${esc(mail.button)}</a></p>` : ""}<p><b>WizzCards · Hunt The Rare</b></p></div>`,
        });
        sent++;
      }
      await db.from("wizz_auction_emails").update({ sent_at: new Date().toISOString() }).eq("id", m.id);
    } catch (e) { console.error("mail", m.id, e); } // queda pendiente y se reintenta
  }
  smtp.close();
  return { sent };
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  const url = Deno.env.get("SUPABASE_URL")!, service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEY")!;
  const db = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  const q = new URL(req.url).searchParams;

  if (req.method === "GET" && q.get("return") === "1") {
    const order = q.get("order") || "", page = q.get("site") === "gh" ? PAGES["https://wizzcardss.github.io"] : PAGES["https://wizzcards.cl"];
    if (UUID.test(order)) await fetch(url + "/functions/v1/wizzcards-mercadopago", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "status", order }) }).then((r) => r.text()).catch((e) => console.error("return", e));
    return new Response(null, { status: 303, headers: { Location: page } });
  }
  if (req.method !== "POST") return json({ error: "Método no permitido." }, 405, origin);
  if (origin && !PAGES[origin]) return json({ error: "Origen no autorizado." }, 403, origin);
  // deno-lint-ignore no-explicit-any
  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: "Solicitud inválida." }, 400, origin); }
  if (body.action === "run") return json(await run(db, url), 200, origin);
  if (body.action !== "pay" || !UUID.test(String(body.auction || ""))) return json({ error: "Acción inválida." }, 400, origin);

  const { data: auth } = await db.auth.getUser((req.headers.get("Authorization") || "").replace(/^Bearer /, ""));
  if (!auth?.user) return json({ error: "Ingresa a tu cuenta para pagar." }, 401, origin);
  const token = Deno.env.get("MP_ACCESS_TOKEN")?.trim().replace(/^["']|["']$/g, "");
  if (!token) return json({ error: "El pago con tarjeta no está disponible ahora. Puedes pagar por transferencia." }, 503, origin);
  const { data, error } = await db.rpc("wizz_auction_order", { p_auction: body.auction, p_user: auth.user.id });
  const o = data?.[0];
  if (error || !o) {
    if (error?.message?.includes("TRANSFERENCIA")) return json({ error: "Ya avisaste una transferencia y la estamos revisando." }, 409, origin);
    return json({ error: "Esta subasta no está esperando tu pago." }, 409, origin);
  }
  if (o.payment_url) return json({ payment_url: o.payment_url }, 200, origin);
  const back = `${url}/functions/v1/wizzcards-auctions?return=1&order=${o.order_id}` + (origin === "https://wizzcardss.github.io" ? "&site=gh" : "");
  const r = await fetch("https://api.mercadopago.com/checkout/preferences", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "X-Idempotency-Key": o.order_id },
    body: JSON.stringify({
      items: [{ id: String(o.order_number), title: "WizzCards - Subasta, pedido #" + o.order_number, quantity: 1, unit_price: Number(o.total), currency_id: "CLP" }],
      payer: { email: auth.user.email }, external_reference: o.order_id,
      back_urls: { success: back, failure: back, pending: back }, auto_return: "approved",
      notification_url: url + "/functions/v1/wizzcards-mercadopago?notify=1", statement_descriptor: "WIZZCARDS",
      expires: true, expiration_date_to: new Date(o.due).toISOString(),
      payment_methods: { installments: 1, excluded_payment_types: [{ id: "ticket" }, { id: "atm" }] }, // sin efectivo
    }),
  });
  const pref = await r.json().catch(() => null);
  if (!r.ok || !pref?.init_point) {
    console.error("MP preference failed", r.status, pref?.message);
    await db.rpc("wizz_cancel_payment_order", { p_order: o.order_id });
    return json({ error: "No pudimos iniciar el pago con Mercado Pago. Intenta de nuevo o paga por transferencia." }, 502, origin);
  }
  await db.from("orders").update({ payment_reference: String(pref.id || ""), payment_url: pref.init_point }).eq("id", o.order_id);
  return json({ payment_url: pref.init_point }, 200, origin);
});
