// Mails die Pieter zelf opstelt in /beheer/mails: opslag (tabel mails), doelgroep bepalen en de mail opmaken.
// Versturen loopt via de gewone wachtrij (mail_wachtrij, campagne "mail", sleutel "<mail-id>|<e-mail>"),
// zodat iedereen elke mail hoogstens één keer krijgt. Opens en kliks meten we zoals bij de maandmail.
import { htmlMail, alinea, kader, knop, kop2, esc } from "./mail.js";
import { afmeldLink } from "./leden.js";
import { metMeting, zorgKolom } from "./maandmail.js";

export const SITE = "https://roverandco.be";
export const TESTADRES = "pieter@susconsult.be";
const GROEN3 = "#3E7350", INKT = "#141815", GRIJS = "#5B625C";
const FONT = "Inter,'Helvetica Neue',Arial,sans-serif";

let tabelKlaar = false;
export async function zorgTabel(env) {
  if (tabelKlaar) return;
  await env.SHOP_DB.prepare(`CREATE TABLE IF NOT EXISTS mails (id INTEGER PRIMARY KEY, status TEXT NOT NULL DEFAULT 'concept', soort TEXT NOT NULL DEFAULT 'info',
    doel TEXT NOT NULL DEFAULT '', data TEXT NOT NULL DEFAULT '{}', gepland_op TEXT, aangemaakt TEXT NOT NULL, bijgewerkt TEXT, door TEXT, verstuurd_op TEXT)`).run();
  // Meting (opens/kliks) delen we met de maandmail.
  await env.SHOP_DB.prepare("CREATE TABLE IF NOT EXISTS mail_meting (id INTEGER PRIMARY KEY, wachtrij_id INTEGER NOT NULL, soort TEXT NOT NULL, link TEXT, op TEXT NOT NULL)").run();
  tabelKlaar = true;
}

export async function leesMail(env, id) {
  await zorgTabel(env);
  const r = await env.SHOP_DB.prepare("SELECT * FROM mails WHERE id = ?").bind(Number(id) || 0).first();
  if (!r) return null;
  let data = {};
  try { data = JSON.parse(r.data || "{}"); } catch {}
  return { ...r, data };
}

/* ---------- doelgroep ---------- */

const geldigMail = (e) => /^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i.test(e);
const verboden = (e) => /@kmoshops\./i.test(e); // nooit naar KMO Shops-adressen
export const voornaam = (n) => { const w = String(n || "").trim().split(/\s+/)[0] || ""; return w ? w[0].toUpperCase() + w.slice(1) : ""; };

// Alle ontvangers van een mail zoals de doelgroep er NU uitziet: [{ email, naam, lid_id }], elk adres één keer.
export async function ontvangers(env, mail) {
  const db = env.SHOP_DB, doel = String(mail.doel || "");
  let rijen = [];
  if (doel.startsWith("act:")) {
    rijen = (await db.prepare("SELECT naam, email, lid_id FROM registraties WHERE activiteit = ? AND test = 0 AND soort = 'inschrijving' AND status IN ('Betaald', 'Bevestigd (gratis)') ORDER BY aangemaakt")
      .bind(doel.slice(4)).all()).results || [];
  } else if (doel === "leden") {
    rijen = ((await db.prepare("SELECT id AS lid_id, COALESCE(NULLIF(naam, ''), gebruikersnaam) AS naam, email FROM leden WHERE verwijderd_op IS NULL ORDER BY id").all()).results) || [];
  } else if (doel === "adressen") {
    rijen = String(mail.data?.adressen || "").split(/[\s,;]+/).filter(Boolean).map((email) => ({ email, naam: "", lid_id: null }));
  }
  const gezien = new Set(), uit = [];
  for (const r of rijen) {
    const email = String(r.email || "").trim().toLowerCase();
    if (!geldigMail(email) || verboden(email) || gezien.has(email)) continue;
    gezien.add(email);
    uit.push({ email, naam: r.naam || "", lid_id: r.lid_id || null });
  }
  if (mail.soort !== "nieuws") return uit;
  // Nieuws: niet naar wie zich afmeldde (zelfde vlag als de maandmail).
  await zorgKolom(env);
  const af = new Set((((await db.prepare("SELECT lower(email) e FROM leden WHERE maandmail = 0").all()).results) || []).map((r) => r.e));
  return uit.filter((r) => !af.has(r.email));
}

export async function doelLabel(env, doel) {
  if (doel === "leden") return "Alle leden";
  if (doel === "adressen") return "Losse adressen";
  if (String(doel).startsWith("act:")) {
    const a = await env.SHOP_DB.prepare("SELECT json_extract(data, '$.titel') t FROM activiteiten WHERE slug = ?").bind(doel.slice(4)).first().catch(() => null);
    return `Ingeschrevenen: ${a?.t || doel.slice(4)}`;
  }
  return "Nog te kiezen";
}

/* ---------- opmaak ---------- */

// De tekst uit de editor krijgt inline stijlen, zodat hij in elk mailprogramma goed staat.
function stijl(html) {
  return String(html || "")
    .replace(/<p>/g, `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:${INKT}">`)
    .replace(/<h[23]>/g, `<h3 style="margin:18px 0 8px;font-size:17px;line-height:1.3;color:${INKT}">`).replace(/<\/h2>/g, "</h3>")
    .replace(/<ul>/g, `<ul style="margin:0 0 14px;padding-left:20px;font-size:15px;line-height:1.6;color:${INKT}">`)
    .replace(/<ol>/g, `<ol style="margin:0 0 14px;padding-left:20px;font-size:15px;line-height:1.6;color:${INKT}">`)
    .replace(/<li>/g, `<li style="margin:0 0 4px">`)
    .replace(/<blockquote>/g, `<blockquote style="margin:0 0 14px;padding:4px 0 4px 14px;border-left:3px solid ${GROEN3};color:${GRIJS}">`)
    .replace(/<a href="\//g, `<a href="${SITE}/`)
    .replace(/<a href=/g, `<a style="color:${GROEN3}" href=`);
}
const tekstVan = (html) => String(html || "").replace(/<li>/g, "\n- ").replace(/<br>/g, "\n").replace(/<\/(p|h[23]|ul|ol|blockquote)>/g, "\n\n")
  .replace(/<a [^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/g, "$2 ($1)").replace(/<[^>]+>/g, "")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
const infoRegels = (s) => String(s || "").split("\n").map((r) => r.trim()).filter(Boolean)
  .map((r) => { const i = r.indexOf(":"); return i > 0 ? [r.slice(0, i).trim(), r.slice(i + 1).trim()] : ["", r]; });
const vul = (s, vn) => String(s || "").replace(/ ?\{voornaam\}/g, vn ? ` ${vn}` : "");

// Mail voor één ontvanger (of een voorbeeld). Geeft { onderwerp, tekst, html, bijlagen, headers }.
export function maakMail(mail, { naam = "", afmeld = "", test = false } = {}) {
  const d = mail.data || {}, vn = voornaam(naam);
  const knopUrl = /^\//.test(d.knop_url || "") ? SITE + d.knop_url : d.knop_url || "";
  const regels = infoRegels(d.info_regels);
  const html = htmlMail({
    eyebrow: d.eyebrow || "",
    titel: vul(d.titel || "", vn),
    inhoud: stijl(vul(d.tekst, vn)) +
      (regels.length ? (d.info_titel ? kop2(d.info_titel) : "") + kader(regels) : "") +
      stijl(vul(d.tekst_onder, vn)) +
      (d.knop_tekst && /^https?:\/\//.test(knopUrl) ? `<div style="text-align:center;margin:4px 0 18px">${knop(d.knop_tekst, knopUrl)}</div>` : ""),
    voet: `Vragen? Antwoord op deze mail of mail naar <a href="mailto:info@roverandco.be" style="color:#ffffff">info@roverandco.be</a>.` +
      (afmeld ? `<br><a href="${esc(afmeld)}" style="color:#ffffff">Geen nieuws meer van ons? Afmelden</a>` : ""),
  });
  const tekst = [
    vul(d.titel, vn), tekstVan(vul(d.tekst, vn)),
    regels.length ? [d.info_titel, ...regels.map(([l, w]) => `- ${l ? l + ": " : ""}${w}`)].filter(Boolean).join("\n") : "",
    tekstVan(vul(d.tekst_onder, vn)),
    d.knop_tekst && knopUrl ? `${d.knop_tekst}: ${knopUrl}` : "",
    "Vragen? Antwoord op deze mail of mail naar info@roverandco.be.", "Rover & Co VZW",
    afmeld ? `Geen nieuws meer van ons? Afmelden: ${afmeld}` : "",
  ].filter(Boolean).join("\n\n");
  return {
    onderwerp: `${test ? "[TEST] " : ""}${vul(d.onderwerp || "(geen onderwerp)", vn)}`,
    tekst, html, bijlagen: [],
    headers: afmeld ? { "List-Unsubscribe": `<${afmeld}&klik=1>, <mailto:info@roverandco.be?subject=Afmelden>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : undefined,
  };
}

// Voor de wachtrij (beheer-versturen.js → bouw): sleutel "<mail-id>|<e-mail>".
export async function mailVoorWachtrij(env, rij) {
  const id = Number(String(rij.sleutel).split("|")[0]);
  const mail = await leesMail(env, id);
  if (!mail) throw new Error("mail niet gevonden");
  const afmeld = mail.soort === "nieuws" && rij.lid_id ? await afmeldLink(env, SITE, rij.lid_id) : "";
  return metMeting(env, maakMail(mail, { naam: rij.naam, afmeld }), rij.id, afmeld);
}

/* ---------- tijd (Brussel) ---------- */
function offsetMin(datum) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Brussels", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(datum).map((x) => [x.type, x.value]));
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(datum.getTime() / 60000) * 60000) / 60000;
}
// "2026-12-10T09:00" (Brusselse tijd) → ISO in UTC.
export function brusselNaarIso(s) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s || "")) return "";
  const als = new Date(s + ":00Z");
  return new Date(als.getTime() - offsetMin(als) * 60000).toISOString();
}
export function isoNaarBrussel(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() + offsetMin(d) * 60000).toISOString().slice(0, 16);
}
export const toonTijd = (iso) => iso ? new Date(iso).toLocaleString("nl-BE", { timeZone: "Europe/Brussels", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
