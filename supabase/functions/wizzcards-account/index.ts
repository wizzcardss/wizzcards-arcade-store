import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.16";

// Cuentas de clientes: crea la cuenta y envía el código de confirmación (o de nueva contraseña) desde el Gmail de WizzCards.
const allowed = new Set(["https://wizzcards.cl", "https://www.wizzcards.cl", "https://wizzcardss.github.io"]);
const cors = (o: string | null) => ({ "Access-Control-Allow-Origin": o && allowed.has(o) ? o : "https://wizzcards.cl", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin" });
const validEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const s = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  const json = (b: unknown, st = 200) => new Response(JSON.stringify(b), { status: st, headers: { ...cors(origin), "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "Método no permitido." }, 405);
  if (origin && !allowed.has(origin)) return json({ error: "Origen no autorizado." }, 403);
  try {
    const b = await req.json();
    if (typeof b.website === "string" && b.website) return json({ ok: true });
    const action = String(b.action || "");
    const email = s(b.email, 254).toLowerCase();
    if (!validEmail(email)) return json({ error: "Escribe un correo válido." }, 400);
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEY")!, { auth: { persistSession: false } });
    const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "?";
    const { data: ok } = await db.rpc("wizz_account_code_allow", { p_email: email, p_ip: ip });
    if (!ok) return json({ error: "Demasiados intentos. Espera un rato y vuelve a intentarlo." }, 429);

    const { data: prof } = await db.from("wizz_profiles").select("user_id,confirmed").eq("email", email).maybeSingle();
    let type: "magiclink" | "recovery" = "magiclink", subject = "", intro = "";
    if (action === "signup") {
      const first = s(b.first_name, 80), last = s(b.last_name, 80), phone = s(b.phone, 40), address = s(b.address, 250), city = s(b.city, 120), favorites = s(b.favorites, 500);
      const password = String(b.password || "");
      if (!first || !last || !phone || !address || !city) return json({ error: "Completa nombre, apellido, teléfono, dirección y comuna." }, 400);
      if (password.length < 8 || password.length > 72) return json({ error: "La contraseña debe tener al menos 8 caracteres." }, 400);
      if (prof?.confirmed) return json({ error: "Ese correo ya tiene una cuenta. Usa \"Ya tengo cuenta\"." }, 409);
      const meta = { first_name: first, last_name: last, phone, address, city, favorites, notify_email: b.notify_email === true && favorites.length > 0 };
      if (!prof) {
        const { error } = await db.auth.admin.createUser({ email, password, email_confirm: false, user_metadata: meta });
        if (error && !/registered|exists/i.test(error.message)) throw error;
        if (error) return json({ error: "Ese correo ya tiene una cuenta. Usa \"Ya tengo cuenta\"." }, 409);
      } else {
        await db.auth.admin.updateUserById(prof.user_id, { password, user_metadata: meta });
        await db.from("wizz_profiles").update({ first_name: first, last_name: last, phone, address, city, favorites, notify_email: meta.notify_email }).eq("user_id", prof.user_id);
      }
      subject = "Tu código para activar tu cuenta — WizzCards"; intro = "Gracias por crear tu cuenta en WizzCards. Para activarla, escribe este código en la página:";
    } else if (action === "resend") {
      if (!prof || prof.confirmed) return json({ ok: true });
      subject = "Tu código para activar tu cuenta — WizzCards"; intro = "Para activar tu cuenta de WizzCards, escribe este código en la página:";
    } else if (action === "recover") {
      if (!prof) return json({ ok: true });
      type = "recovery"; subject = "Código para crear tu nueva contraseña — WizzCards"; intro = "Pediste crear una contraseña nueva en WizzCards. Escribe este código en la página:";
    } else return json({ error: "Acción no válida." }, 400);

    const { data: link, error: le } = await db.auth.admin.generateLink({ type, email });
    if (le || !link?.properties?.email_otp) throw new Error("otp: " + (le?.message || "sin código"));
    const code = link.properties.email_otp;
    const user = Deno.env.get("GMAIL_USER")!, pass = Deno.env.get("GMAIL_APP_PASSWORD")!;
    const t = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass: pass.replace(/\s/g, "") }, connectionTimeout: 12000, greetingTimeout: 12000, socketTimeout: 20000 });
    await t.sendMail({ from: { name: "WizzCards", address: user }, to: email, subject,
      text: intro + "\n\n" + code + "\n\nEl código vence en 1 hora. Si no fuiste tú, ignora este correo.\n\nWizzCards · Hunt The Rare",
      html: `<div style="font-family:Arial;max-width:480px"><h2>WizzCards</h2><p>${intro}</p><p style="font-size:32px;font-weight:bold;letter-spacing:6px">${code}</p><p>El código vence en 1 hora. Si no fuiste tú, ignora este correo.</p><p><b>WizzCards · Hunt The Rare</b></p></div>` });
    return json({ ok: true });
  } catch (e) { console.error(e); return json({ error: "No pudimos completar la solicitud. Intenta de nuevo en unos minutos." }, 500); }
});
