import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.16";

// Avisa al dueño por correo cuando un cliente nuevo se registra (con sus preferencias).
// Lo llama un trigger de la base de datos. Es idempotente: cada cliente se avisa una sola vez.
const OWNER = "Wizzcardss@gmail.com";
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("ok");
  try {
    const { user_id } = await req.json();
    if (!/^[0-9a-f-]{36}$/i.test(String(user_id))) return new Response("bad", { status: 400 });
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEY")!, { auth: { persistSession: false } });
    const { data: p } = await db.from("wizz_profiles").update({ owner_notified: true }).eq("user_id", user_id).eq("owner_notified", false)
      .select("email,first_name,last_name,phone,address,city,favorites,notify_email").maybeSingle();
    if (!p) return new Response("ok");
    const user = Deno.env.get("GMAIL_USER")!, pass = Deno.env.get("GMAIL_APP_PASSWORD")!;
    const t = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass: pass.replace(/\s/g, "") }, connectionTimeout: 12000, greetingTimeout: 12000, socketTimeout: 20000 });
    const name = (p.first_name + " " + p.last_name).trim();
    await t.sendMail({
      from: { name: "WizzCards", address: user }, to: OWNER,
      replyTo: { name, address: p.email },
      subject: "Nuevo cliente registrado — " + (name || p.email),
      html: `<h2>Nuevo cliente en WizzCards</h2><p><b>Nombre:</b> ${esc(name)}<br><b>Correo:</b> ${esc(p.email)}<br><b>Teléfono:</b> ${esc(p.phone)}<br><b>Dirección:</b> ${esc(p.address || "—")}<br><b>Comuna / ciudad:</b> ${esc(p.city || "—")}</p><h3>Preferencias</h3><p><b>Favoritos:</b> ${esc(p.favorites || "No indicó")}<br><b>Acepta correos de cartas:</b> ${p.notify_email ? "Sí" : "No"}</p><p>Mira todos tus clientes en <a href="https://wizzcards.cl/clientes.html">wizzcards.cl/clientes.html</a>.</p>`,
      text: `Nuevo cliente en WizzCards\n${name}\n${p.email}\nTel: ${p.phone}\nDirección: ${p.address} ${p.city}\nFavoritos: ${p.favorites || "No indicó"}\nAcepta correos de cartas: ${p.notify_email ? "Sí" : "No"}`,
    });
  } catch (e) { console.error(e); }
  return new Response("ok");
});
