# Formular-Versand aktivieren (Vercel + Resend)

Die Website hat drei Formulare (Rückruf, Angebots-Konfigurator, Störung melden).
Alle schicken ihre Daten per POST an `/api/contact`. Damit die E-Mails ankommen,
muss **einmalig** folgendes eingerichtet werden:

## 1. Resend-Account anlegen

- https://resend.com registrieren (kostenlos, 3.000 Mails/Monat)
- Unter **API Keys** einen neuen Key erzeugen (z.B. „Malawko Website")
- Key kopieren (fängt mit `re_…` an)

## 2. Vercel Environment Variables setzen

Im Vercel-Dashboard: **Project → Settings → Environment Variables**

| Name              | Wert                                        |
|-------------------|---------------------------------------------|
| `RESEND_API_KEY`  | `re_…` (aus Schritt 1)                      |
| `TO_EMAIL`        | `info@ecvorschau.de` *(vorerst)* — später auf `kontakt@elektrotechnik-malawko.de` ändern |
| `FROM_EMAIL`      | `onboarding@resend.dev` *(Test-Modus)*       |

**Wichtig**: Nach dem Setzen der Env-Vars einmal **Redeploy** anstoßen, sonst werden sie nicht wirksam.

## 3. Test-Modus (ohne Domain-Verifizierung)

Solange `FROM_EMAIL=onboarding@resend.dev`, kann Resend **nur an die Adresse senden,
mit der du dich bei Resend registriert hast**. Für erste Tests:

- Resend-Account mit `info@ecvorschau.de` registrieren → dann können Mails dorthin verschickt werden

## 4. Produktion: eigene Absender-Domain

Wenn die Zustellung an beliebige Empfänger laufen soll (z.B. auch an
`kontakt@elektrotechnik-malawko.de`), muss die Absender-Domain bei Resend verifiziert sein:

- Im Resend-Dashboard **Domains** → `elektrotechnik-malawko.de` hinzufügen
- Die angezeigten DNS-Einträge (SPF + DKIM, meist 3–4 TXT/CNAME) beim Domain-Hoster eintragen
- Nach Verifizierung: `FROM_EMAIL=formular@elektrotechnik-malawko.de`

Dann können Mails an beliebige Empfänger (auch `info@ecvorschau.de` und `kontakt@elektrotechnik-malawko.de`) geschickt werden.

## 5. Testen

Formular ausfüllen → Browser DevTools (F12) → Network → `contact` suchen →
sollte `200 OK` zeigen. In der Inbox (info@ecvorschau.de) kommt die Mail an.

Bei Fehlern: **Vercel Logs** (im Project-Dashboard → Deployments → Function Logs) zeigen
Details.
