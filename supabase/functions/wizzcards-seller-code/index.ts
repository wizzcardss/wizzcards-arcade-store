// Envía un código de acceso a un vendedor de WizzCards para activar su cuenta o recuperar su contraseña.
// Solo actúa con correos que están en la tabla wizz_sellers (los agrega el administrador).
// El código llega al propio correo del vendedor; la respuesta es siempre la misma para no revelar quién es vendedor.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.16";

const allowedOrigins = new Set(["https://wizzcards.cl", "https://www.wizzcards.cl", "https://wizzcardss.github.io"]);
const cors = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && allowedOrigins.has(origin) ? origin : "https://wizzcards.cl",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
});
const json = (body: unknown, status: number, origin: string | null) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(origin), "Content-Type": "application/json" } });
const GENERIC = { ok: true, message: "Si ese correo está registrado como vendedor de WizzCards, te enviamos un código. Revisa tu bandeja de entrada y la carpeta de spam." };
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "Método no permitido." }, 405, origin);
  if (origin && !allowedOrigins.has(origin)) return json({ error: "Origen no autorizado." }, 403, origin);

  let email = "";
  try { email = String((await req.json()).email || "").trim().toLowerCase().slice(0, 254); } catch { /* cuerpo inválido */ }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Escribe un correo válido." }, 400, origin);

  const url = Deno.env.get("SUPABASE_URL")!;
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEY");
  const gmailUser = Deno.env.get("GMAIL_USER"), gmailPass = Deno.env.get("GMAIL_APP_PASSWORD");
  if (!key || !gmailUser || !gmailPass) {
    const missing = [!key && "SUPABASE_SERVICE_ROLE_KEY", !gmailUser && "GMAIL_USER", !gmailPass && "GMAIL_APP_PASSWORD"].filter(Boolean).join(", ");
    console.error("seller-code missing config:", missing);
    return json({ error: "Falta configuración del servidor: " + missing }, 503, origin);
  }
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  try {
    // Límite: 3 códigos por hora por vendedor. Devuelve false si el correo no es vendedor activo.
    const { data: allowed, error: rateError } = await admin.rpc("consume_wizz_seller_code", { p_email: email });
    if (rateError) throw new Error("rate: " + rateError.message);
    if (!allowed) return json(GENERIC, 200, origin);

    const { data: seller } = await admin.from("wizz_sellers").select("display_name").eq("email", email).maybeSingle();

    // Crea la cuenta la primera vez (correo ya verificado: lo invitó el administrador).
    const created = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (created.error && !/already|registered|exists/i.test(created.error.message)) throw new Error("create: " + created.error.message);

    const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (linkError || !link?.properties?.email_otp) throw new Error("otp: " + (linkError?.message || "sin código"));
    const code = link.properties.email_otp;
    const name = seller?.display_name || "vendedor";

    const transporter = nodemailer.createTransport({
      host: "smtp.gmail.com", port: 465, secure: true,
      auth: { user: gmailUser, pass: gmailPass.replace(/\s/g, "") },
      connectionTimeout: 12000, greetingTimeout: 12000, socketTimeout: 20000,
    });
    await transporter.sendMail({
      from: { name: "WizzCards", address: gmailUser },
      to: email,
      subject: "Tu código de acceso a WizzCards: " + code,
      text: `Hola ${name},\n\nTu código de acceso como vendedor de WizzCards es: ${code}\n\nEntra a https://wizzcards.cl/vendedor.html, elige "Activar cuenta / Olvidé mi contraseña", escribe tu correo y este código, y crea tu contraseña.\n\nEl código vence en 1 hora. Si no lo pediste, ignora este correo.\n\nWizzCards · Hunt The Rare`,
      html: `<h2>Hola ${esc(name)} 👋</h2><p>Tu código de acceso como vendedor de <b>WizzCards</b> es:</p>
        <p style="font-size:32px;font-weight:bold;letter-spacing:6px;margin:16px 0">${esc(code)}</p>
        <p>Entra a <a href="https://wizzcards.cl/vendedor.html">wizzcards.cl/vendedor.html</a>, elige <b>"Activar cuenta / Olvidé mi contraseña"</b>, escribe tu correo y este código, y crea tu contraseña.</p>
        <p style="color:#666">El código vence en 1 hora. Si no lo pediste, ignora este correo.</p><p><b>WizzCards · Hunt The Rare</b></p>`,
    });
    return json(GENERIC, 200, origin);
  } catch (error) {
    console.error("seller-code failed", String(error));
    return json({ error: "No pudimos enviar el código. Intenta de nuevo en unos minutos." }, 500, origin);
  }
});
