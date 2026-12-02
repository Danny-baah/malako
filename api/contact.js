/**
 * Vercel Serverless Function: Formularversand via Resend
 *
 * Erwartet in Vercel → Project Settings → Environment Variables:
 *   RESEND_API_KEY   — API-Key aus https://resend.com/api-keys
 *   TO_EMAIL         — Zieladresse (z.B. kontakt@elektrotechnik-malawko.de)
 *   FROM_EMAIL       — Absender (z.B. formular@elektrotechnik-malawko.de — Domain muss bei Resend verifiziert sein)
 *
 * Zum Testen ohne verifizierte Domain:
 *   FROM_EMAIL=onboarding@resend.dev
 *   TO_EMAIL=die-email-mit-der-du-dich-bei-resend-registriert-hast
 */

import { Resend } from "resend";

export const config = { runtime: "nodejs20.x" };

const MAX_BODY_KB = 50;

function safe(v) {
  return v == null ? "" : String(v).replace(/[\r\n]+/g, " ").slice(0, 2000).trim();
}

function formatValue(v) {
  if (Array.isArray(v)) return v.map(formatValue).join(", ");
  if (v && typeof v === "object") return JSON.stringify(v, null, 2);
  return String(v);
}

function buildBody(payload) {
  const skip = new Set(["website", "honeypot", "_t", "timestamp"]);
  const lines = [];
  for (const [k, v] of Object.entries(payload)) {
    if (skip.has(k)) continue;
    if (v == null || v === "") continue;
    lines.push(`${k}: ${formatValue(v)}`);
  }
  return lines.join("\n");
}

export default async function handler(req, res) {
  // CORS für gleiche Domain reicht aus, aber falls getestet wird:
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.status(204).end();
  }
  if (req.method !== "POST") {
    return res.status(405).json({ error: "method_not_allowed" });
  }

  // Grober Größenschutz
  const contentLength = parseInt(req.headers["content-length"] || "0", 10);
  if (contentLength > MAX_BODY_KB * 1024) {
    return res.status(413).json({ error: "payload_too_large" });
  }

  const payload = req.body && typeof req.body === "object" ? req.body : {};

  // Honeypot — Bots zu "Erfolg" leiten, aber nichts senden
  if (safe(payload.website) || safe(payload.honeypot)) {
    return res.status(200).json({ ok: true });
  }

  // Minimum: entweder Name oder Telefon oder E-Mail müssen gesetzt sein
  const name    = safe(payload.name || payload.fullName || payload.vorname);
  const telefon = safe(payload.telefon || payload.phone || payload.tel);
  const email   = safe(payload.email || payload.mail);
  if (!name && !telefon && !email) {
    return res.status(400).json({ error: "missing_contact" });
  }

  const KEY  = process.env.RESEND_API_KEY;
  const TO   = process.env.TO_EMAIL   || "info@ecvorschau.de";
  const FROM = process.env.FROM_EMAIL || "onboarding@resend.dev";

  if (!KEY) {
    console.error("[contact] RESEND_API_KEY fehlt in Vercel-Env");
    return res.status(500).json({ error: "server_config_missing" });
  }

  const typ = safe(payload.type || payload.formType || "Anfrage");
  const absender = name || telefon || email;
  const subject = `Website-Anfrage (${typ}) · ${absender}`;

  const text = [
    "Neue Anfrage über die Website:",
    "",
    buildBody(payload),
    "",
    "---",
    `Zeitpunkt: ${new Date().toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}`,
    `IP: ${req.headers["x-forwarded-for"] || req.headers["x-real-ip"] || "–"}`,
    `User-Agent: ${safe(req.headers["user-agent"])}`,
  ].join("\n");

  const resend = new Resend(KEY);

  try {
    const { data, error } = await resend.emails.send({
      from: `Malawko Website <${FROM}>`,
      to: [TO],
      replyTo: email || undefined,
      subject,
      text,
    });
    if (error) {
      console.error("[contact] Resend-Fehler:", error);
      return res.status(502).json({ error: "send_failed", detail: error.message || String(error) });
    }
    return res.status(200).json({ ok: true, id: data && data.id });
  } catch (err) {
    console.error("[contact] Exception:", err);
    return res.status(500).json({ error: "exception", detail: err.message });
  }
}
