import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.16";

// Avisos de favoritos: SOLO a clientes que marcaron "quiero recibir correos" y escribieron un favorito.
// POST (lo llama el cron): envía bienvenida y avisos de cartas nuevas. GET ?unsub=TOKEN: se desuscribe.
const SITE = "https://wizzcards.cl";
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const clp = (n: number) => new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 }).format(n || 0);
const html = (body: string, status = 200) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:18px Arial;background:#050914;color:#f4f7ff;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center"><div style="max-width:480px;padding:24px">${body}</div>`, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
const terms = (fav: string) => fav.split(/[,;\n]| y /i).map((t) => norm(t).trim()).filter((t) => t.length >= 3);

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEY")!;
  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  if (req.method === "GET") {
    const token = url.searchParams.get("unsub") || "";
    if (!/^[0-9a-f-]{36}$/i.test(token)) return html("<h2>Enlace no válido</h2>", 400);
    await db.from("wizz_profiles").update({ notify_email: false }).eq("unsub_token", token);
    return html("<h2>Listo 👍</h2><p>No te enviaremos más avisos de cartas. Puedes volver a activarlos cuando quieras desde <b>Mi cuenta</b> en wizzcards.cl.</p>");
  }
  if (req.method !== "POST") return html("Método no permitido", 405);

  const user = Deno.env.get("GMAIL_USER"), pass = Deno.env.get("GMAIL_APP_PASSWORD");
  if (!user || !pass) return new Response(JSON.stringify({ error: "Falta configuración de correo" }), { status: 500 });
  const transporter = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass: pass.replace(/\s/g, "") }, connectionTimeout: 12000, greetingTimeout: 12000, socketTimeout: 20000 });

  const { data: profs } = await db.from("wizz_profiles").select("user_id,email,first_name,favorites,welcome_sent,unsub_token").eq("confirmed", true).eq("notify_email", true).neq("favorites", "");
  const people = (profs || []).map((p) => ({ ...p, t: terms(p.favorites) })).filter((p) => p.t.length);

  const loadCards = async (ids?: string[]) => {
    let q = db.from("cards").select("id,player_name,team_name,variant,card_number,title,sale_price_clp,inventory(quantity_available)").eq("is_published", true);
    if (ids) q = q.in("id", ids);
    const { data } = await q.limit(1000);
    return (data || []).filter((c: any) => (Array.isArray(c.inventory) ? c.inventory[0]?.quantity_available : c.inventory?.quantity_available) > 0 && !/^Página \d+/.test(c.player_name || ""))
      .map((c: any) => ({ ...c, text: norm([c.player_name, c.team_name, c.title, c.variant].join(" ")) }));
  };
  const label = (c: any) => [c.player_name || c.title, c.team_name, c.variant, c.card_number ? "#" + c.card_number : ""].filter(Boolean).join(" · ");
  const send = async (p: any, cards: any[], intro: string, subject: string) => {
    const list = cards.slice(0, 12);
    const more = cards.length - list.length;
    const unsub = `${supabaseUrl}/functions/v1/wizzcards-fav-alerts?unsub=${p.unsub_token}`;
    const body = `<div style="font-family:Arial;max-width:560px"><h2>${esc(intro)}</h2><p>Hola ${esc(p.first_name || "")}, estas cartas coinciden con tus favoritos (<b>${esc(p.favorites)}</b>):</p><ul>${list.map((c) => `<li><a href="${SITE}/product.html?id=${c.id}">${esc(label(c))}</a> — <b>${clp(c.sale_price_clp)}</b></li>`).join("")}</ul>${more > 0 ? `<p>…y ${more} más en <a href="${SITE}">wizzcards.cl</a>.</p>` : ""}<p>¡Que las encuentres antes que otro coleccionista!<br><b>WizzCards · Hunt The Rare</b></p><hr><p style="font-size:12px;color:#666">Recibes este correo porque activaste los avisos en tu cuenta de WizzCards. <a href="${unsub}">Dejar de recibir avisos</a>.</p></div>`;
    await transporter.sendMail({
      from: { name: "WizzCards", address: user }, to: p.email, subject, html: body,
      text: intro + "\n\n" + list.map((c) => label(c) + " — " + clp(c.sale_price_clp) + " — " + SITE + "/product.html?id=" + c.id).join("\n") + "\n\nDejar de recibir avisos: " + unsub,
      headers: { "List-Unsubscribe": `<${unsub}>` },
    });
  };

  let sent = 0;
  // 1) Bienvenida: cartas disponibles hoy de sus favoritos
  const fresh = people.filter((p) => !p.welcome_sent);
  if (fresh.length) {
    const all = await loadCards();
    for (const p of fresh.slice(0, 40)) {
      const m = all.filter((c: any) => p.t.some((t: string) => c.text.includes(t)));
      if (m.length) { try { await send(p, m, "Cartas disponibles de tus favoritos", "Tenemos cartas de tus favoritos — WizzCards"); sent++; } catch (e) { console.error(e); continue; } }
      await db.from("wizz_profiles").update({ welcome_sent: true }).eq("user_id", p.user_id);
    }
  }
  // 2) Cartas nuevas (esperamos 10 min para que el dueño termine de subir fotos y precio)
  const cutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data: q } = await db.from("wizz_fav_queue").select("card_id").eq("processed", false).lt("created_at", cutoff).limit(200);
  if (q?.length) {
    const newCards = await loadCards(q.map((r) => r.card_id));
    const notified = people.filter((p) => p.welcome_sent);
    for (const p of notified.slice(0, 60)) {
      const m = newCards.filter((c: any) => p.t.some((t: string) => c.text.includes(t)));
      if (m.length) { try { await send(p, m, "Nuevas cartas de tus favoritos", "Llegó una carta de tus favoritos — WizzCards"); sent++; } catch (e) { console.error(e); } }
    }
    await db.from("wizz_fav_queue").update({ processed: true }).in("card_id", q.map((r) => r.card_id));
  }
  return new Response(JSON.stringify({ ok: true, sent }), { headers: { "Content-Type": "application/json" } });
});
