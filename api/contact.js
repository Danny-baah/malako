/**
 * Vercel Serverless Function: Formularversand via Resend
 *
 * Erwartet in Vercel -> Project Settings -> Environment Variables:
 *   RESEND_API_KEY   - API-Key aus https://resend.com/api-keys
 *   TO_EMAIL         - Zieladresse (Standard: info@ecvorschau.de)
 *   FROM_EMAIL       - Absender (Standard: onboarding@resend.dev im Test-Modus)
 */

import fs from "node:fs";
import path from "node:path";

export const config = { runtime: "nodejs20.x" };

const MAX_BODY_KB = 4000;

const SCOPE_LABELS = {
  elektro_type: "Elektroinstallation – Bauvorhaben",
  elektro_rooms: "Umfang der Räume",
  zaehler_schrank: "Bestehender Zählerschrank",
  zaehler_action: "Zähler & Hausanschluss – Maßnahme",
  wallbox_points: "Anzahl Ladepunkte",
  wallbox_location: "Wallbox – Montageort",
  smarthome_status: "Smart Home – Systemstatus",
  smarthome_focus: "Smart Home – Schwerpunkt",
  lighting_area: "Beleuchtung – Einsatzbereich",
  network_ports: "Netzwerk – Anschlüsse / Ports",
  pruefung_type: "Prüfung & Wartung – Art der Prüfung",
  stoerung_urgency: "Störung & Reparatur – Dringlichkeit",
  pv_roof: "Photovoltaik – Dacheindeckung & Gebäude",
  pv_storage: "Photovoltaik – Stromspeicher",
  wp_type: "Wärmepumpe – Bauart",
  wp_measure: "§ 14a EnWG & Messkonzept",
  general_scope: "Projektumfang",
};

function safe(v, maxLen = 2000) {
  return v == null ? "" : String(v).replace(/\r\n/g, "\n").slice(0, maxLen).trim();
}

function safeLine(v, maxLen = 500) {
  return safe(v, maxLen).replace(/[\r\n]+/g, " ");
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatBytes(bytes) {
  const num = Number(bytes);
  if (!num || Number.isNaN(num)) return "";
  if (num < 1024) return `${num} B`;
  const kb = num / 1024;
  if (kb < 1024) return `${kb.toFixed(0)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function extractContact(payload) {
  const c = payload.customer && typeof payload.customer === "object" ? payload.customer : {};
  const fullNameFromParts = [
    c.firstName || c.vorname || payload.vorname,
    c.lastName || c.nachname || payload.nachname,
  ]
    .filter(Boolean)
    .join(" ");

  const name = safeLine(
    payload.name || payload.fullName || c.name || fullNameFromParts
  );
  const telefon = safeLine(
    payload.telefon || payload.phone || payload.tel || c.phone || c.telefon || c.tel
  );
  const email = safeLine(payload.email || payload.mail || c.email || c.mail);

  return { name, telefon, email, customerObj: c };
}

function buildSections(payload, contact, meta) {
  const sections = [];
  let formLabel = "Website-Anfrage";
  let refId = safeLine(payload.referenceId);

  // 1. Störungsmeldung
  if (payload.fault && typeof payload.fault === "object") {
    formLabel = "Störungsmeldung";
    const c = contact.customerObj;
    const f = payload.fault;
    const files = Array.isArray(f.attachments) ? f.attachments : [];

    sections.push({
      title: "1. Kundendaten & Einsatzort",
      rows: [
        ["Ticket-Nr.", refId || "–"],
        ["Name", contact.name || "–"],
        ["Firma / Gewerbe", safeLine(c.company) || "Privatkunde"],
        ["Kundennummer", safeLine(c.customerNumber) || "Nicht vorhanden"],
        ["Telefon", contact.telefon || "–"],
        ["E-Mail", contact.email || "–"],
        [
          "Schadenort",
          safeLine(c.address) ||
            [safeLine(c.street), [safeLine(c.zip), safeLine(c.city)].filter(Boolean).join(" ")]
              .filter(Boolean)
              .join(", ") ||
            "–",
        ],
      ],
    });

    const diagRows = [
      ["Art der Anlage", safeLine(f.category) || "–"],
      ["Betroffener Bereich", safeLine(f.area) || "–"],
      ["Erstmals aufgetreten", safeLine(f.timeOccurred) || "–"],
      ["Fehler-Verhalten", safeLine(f.behavior) || "–"],
      ["Sicherungen / FI geprüft", safeLine(f.breakersChecked) || "–"],
      ["Auffälligkeiten / Symptome", safeLine(f.symptoms) || "Keine Auffälligkeiten"],
      ["Fehlercode / Display", safeLine(f.errorCode) || "Keiner angegeben"],
    ];

    if (f.photovoltaik && typeof f.photovoltaik === "object") {
      diagRows.push(["PV – Wechselrichter", safeLine(f.photovoltaik.inverter) || "–"]);
      diagRows.push(["PV – Fehlercode", safeLine(f.photovoltaik.errorCode) || "Keiner"]);
      diagRows.push(["PV – Ausfallart", safeLine(f.photovoltaik.outputStatus) || "–"]);
    }

    sections.push({
      title: "2. Anlage & Diagnosedaten",
      rows: diagRows,
    });

    sections.push({
      title: "3. Beschreibung der Störung",
      rows: [["Störungsbeschreibung", safe(f.message, 4000) || "–"]],
    });

    sections.push({
      title: "4. Rückruf, Anhänge & Datenschutz",
      rows: [
        [
          "Rückruf gewünscht",
          f.callbackRequested === "Ja"
            ? `Ja (${safeLine(f.callbackTime) || "Schnellstmöglich"})`
            : "Nein (E-Mail bevorzugt)",
        ],
        [
          "Angehängte Fotos / Dateien",
          files.length
            ? files
                .map((file) => `${safeLine(file.name)} (${formatBytes(file.size)})`)
                .join(", ")
            : "Keine",
        ],
        ["Datenschutz-Einwilligung", payload.privacyConsent ? "Erteilt" : "–"],
      ],
    });
  }
  // 2. Projektanfrage / Angebot-Konfigurator
  else if (payload.project && typeof payload.project === "object") {
    formLabel = "Projektanfrage / Angebot";
    const c = contact.customerObj;
    const p = payload.project;
    const services = Array.isArray(p.services) ? p.services : [];
    const details = p.scopeDetails && typeof p.scopeDetails === "object" ? p.scopeDetails : {};
    const files = Array.isArray(payload.attachments) ? payload.attachments : [];

    sections.push({
      title: "1. Kundendaten",
      rows: [
        ["Referenz-Nr.", refId || "–"],
        ["Name", contact.name || "–"],
        ["E-Mail", contact.email || "–"],
        ["Telefon", contact.telefon || "–"],
        ["Bevorzugter Kontaktweg", safeLine(c.preferredContact) || "–"],
        ["Beste Erreichbarkeit", safeLine(c.contactTime) || "Jederzeit"],
      ],
    });

    const projectRows = [
      ["Immobilienart", safeLine(p.propertyType) || "–"],
      ["Gewünschte Leistungen", services.length ? services.join(", ") : "–"],
      ["Projektstatus / Phase", safeLine(p.phase) || "–"],
    ];
    for (const [k, v] of Object.entries(details)) {
      if (v != null && v !== "") {
        projectRows.push([SCOPE_LABELS[k] || k, safeLine(v)]);
      }
    }

    sections.push({
      title: "2. Projektumfang & Details",
      rows: projectRows,
    });

    sections.push({
      title: "3. Beschreibung & Anhänge",
      rows: [
        ["Projektbeschreibung", safe(p.message, 4000) || "Keine zusätzliche Nachricht"],
        [
          "Angehängte Dateien",
          files.length
            ? files
                .map((file) => `${safeLine(file.name)} (${formatBytes(file.size)})`)
                .join(", ")
            : "Keine",
        ],
      ],
    });
  }
  // 3. Rückrufanfrage
  else if (
    payload.formType === "Rückrufanfrage" ||
    payload.type === "Rückrufanfrage" ||
    payload.preferredTime !== undefined ||
    payload.time !== undefined ||
    payload.reason !== undefined
  ) {
    formLabel = "Rückrufanfrage";
    const rows = [
      ["Name", contact.name || "–"],
      ["Telefon", contact.telefon || "–"],
    ];
    if (contact.email) rows.push(["E-Mail", contact.email]);
    rows.push([
      "Bevorzugte Rückrufzeit",
      safeLine(payload.preferredTime || payload.time) || "Schnellstmöglich",
    ]);
    rows.push(["Grund / Anliegen", safe(payload.reason || payload.message, 2000) || "–"]);

    sections.push({
      title: "Rückrufanfrage",
      rows,
    });
  }
  // 4. Fallback für allgemeine Formulare
  else {
    const skip = new Set(["website", "honeypot", "_t", "timestamp", "recipient", "formType", "type"]);
    const rows = [];
    for (const [k, v] of Object.entries(payload)) {
      if (skip.has(k) || v == null || v === "") continue;
      rows.push([k, typeof v === "object" ? JSON.stringify(v) : safe(v)]);
    }
    sections.push({ title: "Formulardaten", rows });
  }

  sections.push({
    title: "Technische Metadaten",
    rows: [
      ["Eingegangen am", meta.timestampDe],
      ["IP-Adresse", meta.ip],
      ["Browser / User-Agent", meta.userAgent || "–"],
    ],
  });

  return { formLabel, refId, sections };
}

function renderPlainText(formLabel, refId, sections) {
  const headerTitle = `ELEKTROTECHNIK MALAWKO GMBH – ${formLabel.toUpperCase()}${refId ? ` (${refId})` : ""}`;
  const lines = [headerTitle, "=".repeat(60), ""];

  for (const sec of sections) {
    lines.push(sec.title.toUpperCase());
    lines.push("-".repeat(50));
    for (const [label, val] of sec.rows) {
      lines.push(`${label}: ${val}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

function renderHtmlEmail(formLabel, refId, sections) {
  const sectionHtml = sections
    .map((sec) => {
      const rowsHtml = sec.rows
        .map(
          ([label, val]) => `
          <tr>
            <td style="padding:10px 14px;border-bottom:1px solid #eef1f5;width:36%;color:#526071;font-weight:600;vertical-align:top;font-size:13px;">${escapeHtml(label)}</td>
            <td style="padding:10px 14px;border-bottom:1px solid #eef1f5;color:#111827;vertical-align:top;font-size:14px;white-space:pre-line;">${escapeHtml(val)}</td>
          </tr>`
        )
        .join("");

      return `
      <div style="margin-bottom:22px;border:1px solid #e5e9f0;border-radius:10px;overflow:hidden;background:#ffffff;">
        <div style="background:#f8fafc;padding:10px 14px;border-bottom:1px solid #e5e9f0;font-weight:700;color:#0b1220;font-size:13px;letter-spacing:0.4px;text-transform:uppercase;">
          ${escapeHtml(sec.title)}
        </div>
        <table style="width:100%;border-collapse:collapse;">
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="de">
<head><meta charset="utf-8"></head>
<body style="margin:0;padding:24px;background:#f3f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
  <div style="max-width:680px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 6px 24px rgba(11,18,32,0.08);border:1px solid #e5e9f0;">
    <div style="background:#0b1220;padding:22px 26px;border-bottom:4px solid #d9541e;">
      <div style="color:#d9541e;font-size:11px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;margin-bottom:6px;">
        ELEKTROTECHNIK MALAWKO GMBH &middot; WEBSITE-EINGANG
      </div>
      <h1 style="margin:0;color:#ffffff;font-size:20px;font-weight:700;">
        ${escapeHtml(formLabel)}${refId ? ` <span style="color:#d9541e;">${escapeHtml(refId)}</span>` : ""}
      </h1>
    </div>
    <div style="padding:24px 26px;">
      ${sectionHtml}
    </div>
  </div>
</body>
</html>`;
}

function extractEmailAttachments(payload) {
  const rawList = Array.isArray(payload.attachments)
    ? payload.attachments
    : payload.fault && Array.isArray(payload.fault.attachments)
    ? payload.fault.attachments
    : [];

  const result = [];
  let totalBytes = 0;
  for (const item of rawList) {
    if (!item || !item.name || !item.contentBase64) continue;
    const buf = Buffer.from(String(item.contentBase64), "base64");
    if (buf.length === 0 || totalBytes + buf.length > 3 * 1024 * 1024) continue;
    totalBytes += buf.length;
    result.push({
      filename: safeLine(item.name, 160),
      content: buf.toString("base64"),
    });
  }
  return result;
}

async function sendViaResend({ apiKey, from, to, replyTo, subject, text, html, attachments }) {
  const emailPayload = {
    from,
    to: [to],
    subject,
    text,
    html,
  };
  if (replyTo) emailPayload.reply_to = replyTo;
  if (attachments && attachments.length > 0) emailPayload.attachments = attachments;

  // Prefer official Resend SDK if installed, otherwise use Node 20+ native fetch
  try {
    const { Resend } = await import("resend");
    const resend = new Resend(apiKey);
    const sdkPayload = {
      from,
      to: [to],
      replyTo: replyTo || undefined,
      subject,
      text,
      html,
    };
    if (attachments && attachments.length > 0) {
      sdkPayload.attachments = attachments.map((a) => ({
        filename: a.filename,
        content: Buffer.from(a.content, "base64"),
      }));
    }
    const { data, error } = await resend.emails.send(sdkPayload);
    if (error) return { ok: false, error: error.message || String(error) };
    return { ok: true, id: data && data.id };
  } catch (importErr) {
    if (importErr && importErr.code !== "ERR_MODULE_NOT_FOUND") {
      throw importErr;
    }
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(emailPayload),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return { ok: false, error: data.message || data.error || `HTTP ${resp.status}` };
    }
    return { ok: true, id: data && data.id };
  }
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.status(204).end();
  }
  if (req.method !== "POST") {
    return res.status(405).json({ error: "method_not_allowed" });
  }

  const contentLength = parseInt(req.headers["content-length"] || "0", 10);
  if (contentLength > MAX_BODY_KB * 1024) {
    return res.status(413).json({ error: "payload_too_large" });
  }

  const payload = req.body && typeof req.body === "object" ? req.body : {};

  // Honeypot — Bots zu Erfolg leiten, aber nichts senden
  if (safeLine(payload.website) || safeLine(payload.honeypot)) {
    return res.status(200).json({ ok: true });
  }

  const contact = extractContact(payload);
  if (!contact.name && !contact.telefon && !contact.email) {
    return res.status(400).json({ error: "missing_contact" });
  }

  const KEY = process.env.RESEND_API_KEY;
  const TO = process.env.TO_EMAIL || "info@ecvorschau.de";
  const FROM = process.env.FROM_EMAIL || "onboarding@resend.dev";

  const meta = {
    timestampDe: new Date().toLocaleString("de-DE", { timeZone: "Europe/Berlin" }),
    ip: req.headers["x-forwarded-for"] || req.headers["x-real-ip"] || "127.0.0.1 (lokal)",
    userAgent: safeLine(req.headers["user-agent"]),
  };

  const { formLabel, refId, sections } = buildSections(payload, contact, meta);
  const absender = contact.name || contact.telefon || contact.email;
  const subject = refId
    ? `${formLabel} ${refId} · ${absender}`
    : `Website-Anfrage (${formLabel}) · ${absender}`;

  const text = renderPlainText(formLabel, refId, sections);
  const html = renderHtmlEmail(formLabel, refId, sections);
  const attachments = extractEmailAttachments(payload);

  // Local dev fallback when no RESEND_API_KEY is configured in .env.local
  if (!KEY) {
    if (process.env.MALAWKO_LOCAL_DEV === "1" && !process.env.VERCEL) {
      console.log("\n=================== [LOKALE E-MAIL VORSCHAU] ===================");
      console.log(`AN (TO):    ${TO}`);
      console.log(`VON (FROM): Malawko Website <${FROM}>`);
      console.log(`REPLY-TO:   ${contact.email || "–"}`);
      console.log(`BETREFF:    ${subject}`);
      console.log(`ANHÄNGE:    ${attachments.length} Datei(en)`);
      console.log("----------------------------------------------------------------");
      console.log(text);
      console.log("================================================================\n");

      try {
        const previewDir = path.join(process.cwd(), ".local-mail-preview");
        fs.mkdirSync(previewDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        fs.writeFileSync(path.join(previewDir, `mail-${stamp}.html`), html, "utf8");
      } catch {}

      return res.status(200).json({ ok: true, mode: "local_preview", to: TO });
    }

    console.error("[contact] RESEND_API_KEY fehlt in Environment Variables");
    return res.status(500).json({ error: "server_config_missing" });
  }

  try {
    const result = await sendViaResend({
      apiKey: KEY,
      from: `Malawko Website <${FROM}>`,
      to: TO,
      replyTo: contact.email || undefined,
      subject,
      text,
      html,
      attachments,
    });
    if (!result.ok) {
      console.error("[contact] Resend-Fehler:", result.error);
      return res.status(502).json({ error: "send_failed", detail: result.error });
    }
    return res.status(200).json({ ok: true, id: result.id, to: TO });
  } catch (err) {
    console.error("[contact] Exception:", err);
    return res.status(500).json({ error: "exception", detail: err.message });
  }
}
