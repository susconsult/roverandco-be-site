// /beheer: bestellingen en inschrijvingen bekijken (status en interne notitie aanpassen).
// Login met een code per mail (via Resend): e-mail invullen -> code van 6 cijfers (10 min geldig, max 5 pogingen)
// -> sessie van 30 dagen in een cookie (HttpOnly, Secure, alleen voor /beheer).
// Wie mag: BEHEER_EMAILS (komma-lijst in Cloudflare-variabelen; standaard pieter@roverandco.be).
import { beheerMails } from "./beheer-mails.js";
import { verstuur, htmlMail, alinea } from "./mail.js";
import { eur, leveringTekst, artikelTekst, lijnTekst, adres } from "./opslag.js";
import { beheerAanbod } from "./beheer-aanbod.js";
import { beheerGids } from "./beheer-gids.js";
import { stickerRanking, IDEE_SOORTEN } from "./stickers.js";
import { beheerTestmail } from "./beheer-testmail.js";
import { beheerVersturen } from "./beheer-versturen.js";
import { beheerMaandmail } from "./maandmail.js";
import { zetOnderhoud } from "./onderhoud.js";
import { beheerLeden, hoofdTabs, thuis } from "./beheer-leden.js";
import { naarWolf, wolfInfo, zetWolf } from "./wolf.js";
import { beheerViva, vivaTabellen } from "./viva-pm.js";
import { huidigLid } from "./leden.js";

const html = (body, status = 200, extra = {}) => new Response(body, {
  status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", ...extra },
});
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const datum = (iso) => iso ? new Date(iso).toLocaleString("nl-BE", { timeZone: "Europe/Brussels", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

/* ---------------- login met code per mail ---------------- */

const COOKIE = "rc_beheer";
const SESSIE_DAGEN = 30;
const toegelaten = (env) => (env.BEHEER_EMAILS || "pieter@roverandco.be").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
// Rol van een adres: "admin" (BEHEER_EMAILS) of een rol uit beheer_rollen (financien / bestuur, zie viva-pm.js). Anders null.
async function rolVan(env, email) {
  if (!email) return null;
  if (toegelaten(env).includes(email)) return "admin";
  await vivaTabellen(env).catch(() => {});
  const r = await env.SHOP_DB.prepare("SELECT rol FROM beheer_rollen WHERE email = ?").bind(email).first().catch(() => null);
  return r?.rol || null;
}
async function hash(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function cookie(request, naam) {
  const m = (request.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${naam}=([^;]+)`));
  return m ? m[1] : null;
}

async function wie(request, env) {
  // Beheerder kijkt via "Bekijk als dit lid" mee als een lid met een rol: toon het beheer zoals dat lid het ziet (alleen kijken).
  const meekijk = await huidigLid(request, env).catch(() => null);
  if (meekijk?.bekijkAls) {
    const email = String(meekijk.email).toLowerCase();
    const rol = await rolVan(env, email);
    return rol ? { email, rol, alsLid: true } : null;
  }
  const token = cookie(request, COOKIE);
  const r = token && /^[a-f0-9]{64}$/.test(token)
    ? await env.SHOP_DB.prepare("SELECT email, verloopt FROM beheer_sessies WHERE token_hash = ?").bind(await hash(token)).first() : null;
  if (!r || r.verloopt < Date.now()) {
    // Eén login: wie op de site ingelogd is met een bevestigd account en een rol heeft, komt ook in het beheer.
    const lid = await huidigLid(request, env).catch(() => null);
    if (!lid || lid.bekijkAls || !lid.bevestigd_op) return null;
    const email = String(lid.email).toLowerCase();
    const rol = await rolVan(env, email);
    return rol ? { email, rol } : null;
  }
  const rol = await rolVan(env, r.email);
  if (!rol) return null;
  return { email: r.email, rol };
}

async function stuurCode(env, email, code) {
  const html = htmlMail({ eyebrow: "Beheer", titel: "Je code om in te loggen", inhoud:
    `<div style="text-align:center;margin:6px 0 18px"><span style="display:inline-block;font-family:Inter,Arial,sans-serif;font-size:34px;letter-spacing:8px;font-weight:700;color:#1F3B2A;background:#F6F3EA;border-radius:10px;padding:14px 22px">${code}</span></div>` +
    alinea("De code is 10 minuten geldig. Heb je dit niet gevraagd? Dan mag je deze mail negeren.", "color:#5B625C;text-align:center") });
  const r = await verstuur(env, { aan: email, onderwerp: `Je code voor het beheer: ${code}`, html,
    tekst: `Je code om in te loggen op het beheer van Rover & Co: ${code}\n\nDe code is 10 minuten geldig. Heb je dit niet gevraagd? Dan mag je deze mail negeren.` });
  return r.ok;
}

const loginPagina = (stap, { email = "", melding = "" } = {}) => html(`<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<meta name="robots" content="noindex,nofollow"><title>Inloggen – Beheer Rover &amp; Co</title><link rel="icon" href="/favicon.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><style>${STIJL}
.login{max-width:380px;margin:60px auto}.login input{width:100%;margin:6px 0 12px}.login button{width:100%}</style></head><body>
<header><a href="/beheer">Rover &amp; Co beheer</a></header><main><form class="kaart login" method="post" action="/beheer/login">
<h2>Inloggen</h2>${melding ? `<p>${esc(melding)}</p>` : ""}
${stap === "code"
    ? `<input type="hidden" name="email" value="${esc(email)}"><label>Code uit je mail<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus></label><button>Inloggen</button>
       <p><a href="/beheer/login">Andere e-mail of nieuwe code</a></p>`
    : `<label>E-mailadres<input type="email" name="email" autocomplete="email" required autofocus></label><button>Stuur me een code</button>`}
</form></main></body></html>`);

async function login(request, env, url) {
  if (request.method !== "POST") return loginPagina("email");
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return html("Geweigerd.", 403);
  const f = await request.formData();
  const email = String(f.get("email") || "").trim().toLowerCase().slice(0, 160);
  const code = String(f.get("code") || "").trim();
  const nu = Date.now();

  if (!code) {
    // Stap 1: code sturen. Altijd hetzelfde antwoord, zodat niemand kan afleiden wie toegang heeft.
    if (await rolVan(env, email)) {
      if (!env.RESEND_API_KEY) return loginPagina("email", { melding: "Mails versturen is nog niet ingesteld (RESEND_API_KEY ontbreekt)." });
      const recent = await env.SHOP_DB.prepare("SELECT COUNT(*) n FROM beheer_codes WHERE email = ? AND aangemaakt > ?").bind(email, nu - 15 * 60_000).first();
      if ((recent?.n || 0) < 3) {
        const nieuw = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
        await env.SHOP_DB.prepare("DELETE FROM beheer_codes WHERE verloopt < ?").bind(nu).run();
        await env.SHOP_DB.prepare("INSERT INTO beheer_codes (email, code_hash, aangemaakt, verloopt) VALUES (?, ?, ?, ?)")
          .bind(email, await hash(email + ":" + nieuw), nu, nu + 10 * 60_000).run();
        await stuurCode(env, email, nieuw);
      }
    }
    return loginPagina("code", { email, melding: "Als dit adres toegang heeft, staat er nu een code in je mailbox." });
  }

  // Stap 2: code controleren.
  const rij = await env.SHOP_DB.prepare("SELECT rowid id, code_hash, pogingen FROM beheer_codes WHERE email = ? AND verloopt > ? ORDER BY aangemaakt DESC LIMIT 1").bind(email, nu).first();
  if (!rij || rij.pogingen >= 5) return loginPagina("email", { melding: "De code is verlopen of te vaak fout ingegeven. Vraag een nieuwe code." });
  if (rij.code_hash !== await hash(email + ":" + code)) {
    await env.SHOP_DB.prepare("UPDATE beheer_codes SET pogingen = pogingen + 1 WHERE rowid = ?").bind(rij.id).run();
    return loginPagina("code", { email, melding: "Die code klopt niet." });
  }
  await env.SHOP_DB.prepare("DELETE FROM beheer_codes WHERE email = ?").bind(email).run();
  const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.SHOP_DB.prepare("DELETE FROM beheer_sessies WHERE verloopt < ?").bind(nu).run();
  await env.SHOP_DB.prepare("INSERT INTO beheer_sessies (token_hash, email, verloopt) VALUES (?, ?, ?)").bind(await hash(token), email, nu + SESSIE_DAGEN * 86400_000).run();
  return new Response(null, { status: 303, headers: {
    location: "/beheer", "cache-control": "no-store",
    "set-cookie": `${COOKIE}=${token}; Path=/beheer; Max-Age=${SESSIE_DAGEN * 86400}; HttpOnly; Secure; SameSite=Lax`,
  } });
}

async function uitloggen(request, env) {
  const token = cookie(request, COOKIE);
  if (token) await env.SHOP_DB.prepare("DELETE FROM beheer_sessies WHERE token_hash = ?").bind(await hash(token)).run();
  return new Response(null, { status: 303, headers: { location: "/beheer/login", "set-cookie": `${COOKIE}=; Path=/beheer; Max-Age=0; HttpOnly; Secure; SameSite=Lax` } });
}

/* ---------------- opmaak ---------------- */

const STIJL = `
:root{--g:#1F3B2A;--z:#ECE6D6;--i:#141815;--m:#5B625C}
@font-face{font-family:"Inter";font-weight:400;src:url(/assets/fonts/inter-latin-400-normal.woff2) format("woff2")}@font-face{font-family:"Inter";font-weight:700;src:url(/assets/fonts/inter-latin-700-normal.woff2) format("woff2")}*{box-sizing:border-box}body{margin:0;font:15px/1.5 Inter,system-ui,sans-serif;color:var(--i);background:#f6f4ee}
header{background:var(--g);color:#fff;padding:14px 20px}
header a{color:#fff;text-decoration:none;font-weight:700}
main{max-width:1160px;margin:0 auto;padding:28px 28px 60px}
body.met-zb main{margin-left:240px;max-width:none}
.pag-titel{font-size:26px;margin:0 0 18px;letter-spacing:-.01em}
.zb{position:fixed;inset:0 auto 0 0;width:240px;background:var(--g);color:#fff;display:flex;flex-direction:column;padding:18px 12px;overflow-y:auto;z-index:5}
.zb-logo{display:flex;align-items:center;gap:10px;color:#fff;text-decoration:none;font-weight:700;font-size:17px;padding:0 8px 18px}
.zb nav{display:flex;flex-direction:column;gap:2px}
.zb nav a{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:9px;color:rgba(255,255,255,.85);text-decoration:none;font-weight:500}
.zb nav a:hover{background:rgba(255,255,255,.08);color:#fff}.zb nav a.aan{background:rgba(255,255,255,.16);color:#fff;font-weight:700}
.zb nav svg{width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;flex:none}
.zb nav span{flex:1}
.teller{background:#c9a227;color:#1b1b1b;border-radius:99px;padding:1px 8px;font-size:12px}.teller.rood{background:#e24b4a;color:#fff}
.zb-groep{font-size:11px;letter-spacing:.12em;text-transform:uppercase;opacity:.55;padding:16px 10px 6px}
.zb-voet{margin-top:auto;padding:16px 10px 0;display:grid;gap:4px;font-size:13px}.zb-voet a{color:rgba(255,255,255,.85)}.zb-voet small{opacity:.6;overflow:hidden;text-overflow:ellipsis}
.zb-menu{display:none}
nav.tabs{display:inline-flex;gap:4px;margin-bottom:16px;flex-wrap:wrap;background:#fff;padding:4px;border-radius:10px;border:1px solid #e6e1d4}
nav.tabs a{padding:7px 13px;border-radius:7px;color:var(--m);text-decoration:none;font-size:14px;font-weight:500}
nav.tabs a:hover{color:var(--i)}nav.tabs a.aan{background:var(--g);color:#fff}
.tegels{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;margin-bottom:22px}
.tegel{background:#fff;border-radius:14px;padding:18px;text-decoration:none;color:var(--i);border:1px solid #e9e4d7;transition:transform .15s,box-shadow .15s;display:grid;gap:2px}
a.tegel:hover{transform:translateY(-2px);box-shadow:0 8px 20px rgba(0,0,0,.06)}
.tegel small{color:var(--m);font-size:13px}.tegel b{font-size:34px;line-height:1.1}.tegel span{color:var(--g);font-weight:600;font-size:13px}
.tegel.let b{color:#a32d2d}.tegel.ok b{color:var(--g)}
.twee{display:grid;grid-template-columns:1.3fr 1fr;gap:16px}
@media(max-width:900px){body.met-zb main{margin-left:0;padding:18px}.zb{position:sticky;top:0;width:auto;height:auto;flex-direction:row;flex-wrap:wrap;align-items:center;padding:10px 14px}.zb-logo{padding:0;flex:1}.zb-menu{display:block;background:rgba(255,255,255,.12);border:0;color:#fff}
.zb nav,.zb-voet{display:none;width:100%}.zb.open nav,.zb.open .zb-voet{display:flex}.zb.open .zb-voet{display:grid}.zb nav{padding-top:10px}.twee{grid-template-columns:1fr}.tegels{grid-template-columns:1fr 1fr;gap:10px}.tegel{padding:14px}.tegel b{font-size:28px}.pag-titel{font-size:22px}}
form.filter{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}
input,select,textarea,button{font:inherit;padding:8px 10px;border:1px solid #ccc;border-radius:8px;background:#fff}
button,.knop{background:var(--g);color:#fff;border-color:var(--g);cursor:pointer;text-decoration:none;display:inline-block;padding:8px 14px;border-radius:8px}
.knop.licht{background:#fff;color:var(--g)}
table{width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden}
th,td{text-align:left;padding:10px;border-bottom:1px solid #eee;vertical-align:top}th{background:var(--z);font-size:13px}
tr:hover td{background:#fafaf6}td a{color:var(--g);font-weight:600}
.badge{display:inline-block;padding:2px 8px;border-radius:99px;font-size:12px;font-weight:600;background:#eee}
.b-betaald{background:#dcefe2;color:#1F3B2A}.b-wacht{background:#fbefd5;color:#7a5200}.b-test{background:#e6e6f6;color:#3c3489}.b-fout{background:#f7dede;color:#791f1f}
.kaart{background:#fff;border-radius:10px;padding:18px;margin-bottom:16px}
.art-fotos{display:flex;flex-wrap:wrap;gap:12px;margin:4px 0 10px}.art-fotos figure{margin:0;width:120px}.art-fotos img{width:120px;height:120px;object-fit:cover;border-radius:8px;display:block;background:#eee}.art-fotos figcaption{font-size:12px;line-height:1.3;margin-top:4px}
.wat-fotos{display:inline-flex;gap:3px;vertical-align:middle;margin-right:6px}.wat-fotos img{width:30px;height:30px;border-radius:5px;object-fit:cover}
.kaart h2{margin:0 0 10px;font-size:18px}dl{display:grid;grid-template-columns:160px 1fr;gap:6px 12px;margin:0}dt{color:var(--m)}
pre{white-space:pre-wrap;font:inherit;margin:0}
.som{display:flex;gap:16px;flex-wrap:wrap;margin-bottom:16px}.som div{background:#fff;border-radius:10px;padding:12px 16px}.som b{display:block;font-size:20px}
.leeg{padding:30px;text-align:center;color:var(--m)}
@media(max-width:700px){dl{grid-template-columns:1fr}th.mob,td.mob{display:none}}
@media(max-width:900px){input,select,textarea{font-size:16px!important}}
html{touch-action:pan-x pan-y}`;

const MENU = [
  ["", [["home", "Overzicht", "/beheer", "home"]]],
  ["Verkoop", [["bestelling", "Bestellingen", "/beheer?soort=bestelling", "zak", "bestellingen"], ["inschrijving", "Inschrijvingen", "/beheer?soort=inschrijving", "ticket", "inschrijvingen"], ["scan", "Scan (tickets)", "/scan", "ticket"]]],
  ["Community", [["leden", "Leden", "/beheer/leden", "leden", "leden"], ["meldingen", "Meldingen", "/beheer/meldingen", "vlag", "meldingen"], ["log", "Log", "/beheer/log", "lijst"], ["mails", "Mails", "/beheer/mails", "mail"], ["maandmail", "Maandmail", "/beheer/maandmail", "mail"]]],
  ["Aanbod", [["p", "Producten", "/beheer/producten", "shirt"], ["a", "Activiteiten", "/beheer/activiteiten", "kalender"], ["g", "Gids", "/beheer/gids", "pin", "gids"], ["stickers", "Stickerstem", "/beheer/stickers", "lijst"]]],
  ["Financiën", [["viva", "Viva → Penningmeester", "/beheer/viva", "euro"]]],
];
const I = {
  euro: '<path d="M17 6.5A7 7 0 1 0 17 17.5"/><path d="M4 10h9M4 14h9"/>',
  pin: '<path d="M12 21s-6-5.4-6-11a6 6 0 0 1 12 0c0 5.6-6 11-6 11Z"/><circle cx="12" cy="10" r="2.2"/>',
  home: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>',
  zak: '<path d="M5 8h14l-1 12H6L5 8Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>',
  ticket: '<path d="M4 7h16v4a2 2 0 0 0 0 4v4H4v-4a2 2 0 0 0 0-4Z"/><path d="M14 7v12" stroke-dasharray="2 2"/>',
  leden: '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.2c2.8.4 5 2.8 5 5.8"/>',
  vlag: '<path d="M5 21V4"/><path d="M5 4h12l-2 4 2 4H5"/>',
  lijst: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  shirt: '<path d="M8 4l-5 3 2 4 3-1v10h8V10l3 1 2-4-5-3c0 2-2 3-4 3S8 6 8 4Z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  kalender: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
};
export const icoon = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${I[n] || ""}</svg>`;

export const pagina = (titel, inhoud, email, rol = "admin") => {
  const aan = (inhoud.match(/<!--aan:([a-z]+)-->/) || [])[1] || "";
  // Wie geen beheerder is (rol financien/bestuur), ziet alleen de groep Financiën.
  const zicht = rol === "admin" ? MENU
    : rol === "verkoop" ? [["", MENU.find(([g]) => g === "Verkoop")[1].filter(([k]) => k === "bestelling" || k === "inschrijving")]]
    : MENU.filter(([g]) => g === "Financiën");
  const menu = zicht.map(([groep, items]) => `${groep ? `<div class="zb-groep">${groep}</div>` : ""}${items.map(([k, label, href, ic, teller]) =>
    `<a href="${href}" class="${k === aan ? "aan" : ""}">${icoon(ic)}<span>${label}</span>${teller ? `<b class="teller" data-teller="${teller}" hidden></b>` : ""}</a>`).join("")}`).join("");
  return html(`<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<meta name="robots" content="noindex,nofollow"><title>${esc(titel)} – Beheer Rover &amp; Co</title><link rel="icon" href="/favicon.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><style>${STIJL}</style></head><body${email ? ' class="met-zb"' : ""}>
${email ? `<aside class="zb"><a class="zb-logo" href="/beheer"><img src="/assets/img/logo-licht.webp" alt="" width="34" height="34">Beheer</a>
<button class="zb-menu" type="button" aria-expanded="false" onclick="this.parentNode.classList.toggle('open');this.setAttribute('aria-expanded',this.parentNode.classList.contains('open'))">Menu</button>
<nav>${menu}</nav>
<div class="zb-voet"><a href="/" target="_blank" rel="noopener">Naar de site</a><small>${esc(email)}</small><a href="/beheer/uitloggen">Uitloggen</a></div></aside>`
  : `<header><a href="/beheer">Rover &amp; Co beheer</a></header>`}
<main><h1 class="pag-titel">${esc(titel)}</h1>${inhoud}</main>
${email && rol === "admin" ? `<script>fetch("/beheer/api/tellers",{credentials:"same-origin"}).then(function(r){return r.json()}).then(function(t){document.querySelectorAll("[data-teller]").forEach(function(b){var n=t[b.dataset.teller];if(n){b.textContent=n>99?"99+":n;b.hidden=false;if(b.dataset.teller==="meldingen")b.classList.add("rood")}})}).catch(function(){})</script>` : ""}
</body></html>`);
};

function badge(status) {
  const s = String(status);
  const k = s === "Betaald" ? "b-betaald" : s.startsWith("Wacht") ? "b-wacht" : s.startsWith("Test") ? "b-test" : s.startsWith("Bedrag") || s.startsWith("Geannuleerd") ? "b-fout" : s.startsWith("Bevestigd") ? "b-betaald" : "";
  return `<span class="badge ${k}">${esc(s)}</span>`;
}

/* ---------------- lijst ---------------- */

const FILTERS = {
  echt: "status IN ('Betaald') OR status LIKE 'Bevestigd%'",
  wacht: "status = 'Wacht op betaling'",
  test: "test = 1",
  alle: "1=1",
};

async function lijst(url, env, email, rol = "admin") {
  const soort = url.searchParams.get("soort") === "inschrijving" ? "inschrijving" : "bestelling";
  const filter = FILTERS[url.searchParams.get("filter")] ? url.searchParams.get("filter") : "echt";
  const zoek = (url.searchParams.get("q") || "").trim().slice(0, 80);
  const act = (url.searchParams.get("activiteit") || "").slice(0, 80);

  let sql = `SELECT nummer, aangemaakt, status, naam, email, totaal, activiteit, test, gescand_op, data FROM registraties WHERE soort = ? AND (${FILTERS[filter]})`;
  const p = [soort];
  if (zoek) { sql += " AND (naam LIKE ? OR email LIKE ? OR nummer LIKE ? OR telefoon LIKE ?)"; p.push(...Array(4).fill(`%${zoek}%`)); }
  if (act) { sql += " AND activiteit = ?"; p.push(act); }
  sql += " ORDER BY aangemaakt DESC LIMIT 500";
  const { results: rijen = [] } = await env.SHOP_DB.prepare(sql).bind(...p).all();
  const { results: acts = [] } = await env.SHOP_DB.prepare("SELECT DISTINCT activiteit FROM registraties WHERE soort = ? AND activiteit IS NOT NULL ORDER BY activiteit").bind(soort).all();

  const totaal = rijen.reduce((s, r) => s + Number(r.totaal || 0), 0);
  const q = (extra) => "/beheer?" + new URLSearchParams({ soort, filter, ...(zoek ? { q: zoek } : {}), ...(act ? { activiteit: act } : {}), ...extra });

  const lijnen = rijen.map((r) => {
    let d = {}; try { d = JSON.parse(r.data); } catch {}
    const wat = soort === "bestelling"
      ? watFotos(d) + esc((d.artikels || []).map((a) => `${a.aantal}× ${a.naam}`).join(", ")) + `<br><small>${esc(leveringTekst(d.levering || {}))}${d.levering?.activiteit ? " – " + esc(d.levering.activiteit) : ""}</small>`
      : esc((d.lijnen || []).map((l) => `${l.aantal}× ${l.naam}`).join(", ")) + (d.tijdslot ? `<br><small>Tijdslot ${esc(d.tijdslot)}</small>` : "");
    return `<tr><td>${datum(r.aangemaakt)}</td><td><a href="/beheer/r/${esc(r.nummer)}">${esc(r.nummer)}</a></td>
      <td>${esc(r.naam)}<br><small class="mob">${esc(r.email)}</small></td>${soort === "inschrijving" ? `<td class="mob">${esc(d.activiteit_titel || r.activiteit)}</td>` : ""}
      <td class="mob">${wat}</td><td>${eur(r.totaal)}</td><td>${badge(r.status)}${r.gescand_op ? ` <span class="badge b-betaald">binnen ${new Date(r.gescand_op).toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Brussels" })}</span>` : ""}</td></tr>`;
  }).join("");

  const tab = (s, label) => `<a class="${soort === s ? "aan" : ""}" href="/beheer?soort=${s}">${label}</a>`;
  const ftab = (f, label) => `<a class="${filter === f ? "aan" : ""}" href="${esc(q({ filter: f }))}">${label}</a>`;
  return pagina(soort === "inschrijving" ? "Inschrijvingen" : "Bestellingen", `
${hoofdTabs(soort)}
<nav class="tabs">${ftab("echt", "Betaald en bevestigd")}${ftab("wacht", "Wacht op betaling")}${ftab("test", "Test")}${ftab("alle", "Alles")}</nav>
<form class="filter" method="get" action="/beheer"><input type="hidden" name="soort" value="${soort}"><input type="hidden" name="filter" value="${filter}">
<input name="q" placeholder="Zoek naam, e-mail, nummer" value="${esc(zoek)}">
<select name="activiteit"><option value="">Alle activiteiten</option>${acts.map((a) => `<option ${a.activiteit === act ? "selected" : ""}>${esc(a.activiteit)}</option>`).join("")}</select>
<button>Zoeken</button>${rol !== "admin" ? "" : `<a class="knop licht" href="${esc("/beheer/export.csv?" + new URLSearchParams({ soort, filter, ...(zoek ? { q: zoek } : {}), ...(act ? { activiteit: act } : {}) }))}">Excel (CSV)</a>`}</form>
<div class="som"><div>Aantal<b>${rijen.length}</b></div><div>Totaal<b>${eur(totaal)}</b></div></div>
${rijen.length ? `<table><thead><tr><th>Datum</th><th>Nummer</th><th>Klant</th>${soort === "inschrijving" ? '<th class="mob">Activiteit</th>' : ""}<th class="mob">Wat</th><th>Totaal</th><th>Status</th></tr></thead><tbody>${lijnen}</tbody></table>`
  : '<div class="kaart leeg">Nog niets hier.</div>'}`, email, rol);
}

/* ---------------- detail ---------------- */

const STATUSSEN = ["Betaald", "Wacht op betaling", "Bevestigd (gratis)", "Geannuleerd", "Terugbetaald"];

// Productfoto's bij bestellingen (ook de oude Ecwid-orders): foto's uit de Ecwid-backup van 20 nov 2026,
// opgeslagen in /assets/img/ecwid/<naam-als-slug>.webp. Koppeling op productnaam.
const EC_FOTOS = new Set(["built-for-the-wild-t-shirt", "church-of-rover-22-11-2026", "driving-sheep-t-shirt", "for-the-ones-built-different-t-shirt", "get-lost-in-nature-t-shirt",
  "happy-camper-t-shirt", "life-is-better-in-low-range-t-shirt", "overland-adventure-t-shirt", "rover-co-emaille-mok", "rover-co-hoodie", "rover-co-petje", "rover-co-t-shirt",
  "series-wolves-wool-t-shirt", "wanderer-t-shirt", "wool-wheels-hoodie", "wool-wheels-stel-je-eigen-weekend-samen", "wool-wheels-t-shirt"]);
const EC_ALIAS = { "rover-co-tshirt": "rover-co-t-shirt", "church-of-rover-22-november-2026": "church-of-rover-22-11-2026" };
function productFoto(naam) {
  let k = String(naam || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  k = EC_ALIAS[k] || k;
  return EC_FOTOS.has(k) ? `/assets/img/ecwid/${k}.webp` : null;
}
const regels = (d) => d.artikels || d.lijnen || [];
function artikelFotos(d) {
  const met = regels(d).filter((a) => productFoto(a.naam));
  return met.length ? `<div class="art-fotos">${met.map((a) => `<figure><img src="${productFoto(a.naam)}" alt="" loading="lazy"><figcaption>${a.aantal}× ${esc(a.naam)}</figcaption></figure>`).join("")}</div>` : "";
}
const watFotos = (d) => { const f = [...new Set(regels(d).map((a) => productFoto(a.naam)).filter(Boolean))].slice(0, 4); return f.length ? `<span class="wat-fotos">${f.map((u) => `<img src="${u}" alt="" loading="lazy">`).join("")}</span>` : ""; };

async function detail(nummer, env, email, melding = "", rol = "admin") {
  const r = await env.SHOP_DB.prepare("SELECT * FROM registraties WHERE nummer = ?").bind(nummer).first();
  if (!r) return pagina("Niet gevonden", '<div class="kaart leeg">Niet gevonden. <a href="/beheer">Terug</a></div>', email);
  let d = {}; try { d = JSON.parse(r.data); } catch {}
  const lev = d.levering || {};
  const inhoud = r.soort === "bestelling"
    ? `<dt>Levering</dt><dd>${esc(leveringTekst(lev))}${lev.activiteit ? " – " + esc(lev.activiteit) : ""}${lev.type === "verzenden" ? "<br>" + esc(adres(lev)) : ""}</dd>
       <dt>Artikels</dt><dd>${artikelFotos(d)}<pre>${esc(artikelTekst(d))}</pre></dd><dt>Subtotaal</dt><dd>${eur(d.subtotaal)}</dd><dt>Verzending</dt><dd>${eur(d.verzending)}</dd><dt>Steun</dt><dd>${eur(d.donatie)}</dd>`
    : `<dt>Activiteit</dt><dd>${esc(d.activiteit_titel)}</dd><dt>Onderdelen</dt><dd>${artikelFotos(d)}<pre>${esc(lijnTekst(d))}</pre></dd>
       ${d.tijdslot ? `<dt>Tijdslot</dt><dd>${esc(d.tijdslot)}</dd>` : ""}${d.wagen ? `<dt>Land Rover</dt><dd>${esc(d.wagen)}</dd>` : ""}`;
  return pagina(r.nummer, `<!--aan:${r.soort}-->
<p><a href="/beheer?soort=${r.soort}">← Terug naar ${r.soort === "bestelling" ? "bestellingen" : "inschrijvingen"}</a></p>
${melding ? `<div class="kaart">${esc(melding)}</div>` : ""}
<div class="kaart"><h2>${esc(r.nummer)} ${badge(r.status)}${r.test ? ' <span class="badge b-test">test</span>' : ""}</h2>
<dl><dt>Aangemaakt</dt><dd>${datum(r.aangemaakt)}</dd><dt>Klant</dt><dd>${esc(r.naam)}<br><a href="mailto:${esc(r.email)}">${esc(r.email)}</a><br><a href="tel:${esc(r.telefoon)}">${esc(r.telefoon)}</a></dd>
${inhoud}<dt>Totaal</dt><dd><b>${eur(r.totaal)}</b></dd>${d.opmerking ? `<dt>Opmerking klant</dt><dd><pre>${esc(d.opmerking)}</pre></dd>` : ""}
<dt>Viva ordercode</dt><dd>${esc(r.viva_ordercode || "–")}</dd><dt>Transactie</dt><dd>${esc(r.transactie || "–")}</dd><dt>Betaald op</dt><dd>${datum(r.betaald_op) || "–"}</dd>
<dt>Mail klant</dt><dd>${esc(r.mail_klant || "–")}</dd>${r.soort === "inschrijving" ? `<dt>Ticket</dt><dd>${r.gescand_op ? `gescand op ${esc(new Date(r.gescand_op).toLocaleString("nl-BE", { timeZone: "Europe/Brussels" }))}` : r.ticket ? "nog niet gescand" : "nog geen ticket"}</dd>` : ""}</dl></div>
${r.soort === "bestelling" ? await wolfBlok(env, r, rol) : ""}
${rol !== "admin" ? "" : `<form class="kaart" method="post" action="/beheer/r/${esc(r.nummer)}"><h2>Status en notitie</h2>
<p><label>Status<br><select name="status">${[...new Set([r.status, ...STATUSSEN])].map((s) => `<option ${s === r.status ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></label></p>
<p><label>Interne notitie<br><textarea name="notitie" rows="3" style="width:100%">${esc(r.notitie || "")}</textarea></label></p>
<button>Opslaan</button></form>`}`, email, rol);
}

// Stand bij Wolf Workwear (zie wolf.js) + knop om een bestelling (nog eens) door te sturen.
async function wolfBlok(env, r, rol = "admin") {
  const o = await wolfInfo(env, r.nummer).catch(() => null);
  const dagen = o ? Math.floor((Date.now() - new Date(o.gestuurd_op).getTime()) / 86400_000) : 0;
  const stand = !o ? (r.afgehandeld ? "Niet via Wolf (afgehandeld)." : "Nog niet naar Wolf gestuurd.")
    : o.status === "verzonden" ? `Verzonden met ${esc(o.vervoerder)} · track &amp; trace <b>${esc(o.tt)}</b> · ${datum(o.klaar_op)}`
    : o.status === "klaar" ? `Ligt klaar in Ham · ${datum(o.klaar_op)}`
    : `<b style="color:${dagen >= 14 ? "#a32d2d" : "inherit"}">Open bij Wolf sinds ${dagen} ${dagen === 1 ? "dag" : "dagen"}</b> · ${o.herinneringen} herinnering(en)`;
  const knop = rol === "admin" && !o && r.status === "Betaald" && !r.test && !r.afgehandeld
    ? `<form method="post" action="/beheer/r/${esc(r.nummer)}" style="margin-top:10px"><input type="hidden" name="actie" value="wolf"><button>Naar Wolf sturen</button></form>` : "";
  return `<div class="kaart"><h2>Wolf Workwear</h2><p style="margin:0">${stand}</p>${knop}</div>`;
}

async function bewaar(request, nummer, env, email) {
  const f = await request.formData();
  if (f.get("actie") === "wolf") {
    const res = await naarWolf(env, nummer, { handmatig: true });
    return detail(nummer, env, email, res.ok ? (res.al ? "Stond al bij Wolf." : "Naar Wolf gestuurd.") : `Niet gelukt: ${res.fout}`);
  }
  const status = String(f.get("status") || "").slice(0, 60);
  const huidig = await env.SHOP_DB.prepare("SELECT status FROM registraties WHERE nummer = ?").bind(nummer).first();
  if (!huidig) return detail(nummer, env, email);
  const toegestaan = new Set([huidig.status, ...STATUSSEN]);
  await env.SHOP_DB.prepare("UPDATE registraties SET status = ?, notitie = ?, bijgewerkt = ? WHERE nummer = ?")
    .bind(toegestaan.has(status) ? status : huidig.status, String(f.get("notitie") || "").slice(0, 2000), new Date().toISOString(), nummer).run();
  return detail(nummer, env, email, "Opgeslagen.");
}

/* ---------------- export ---------------- */

async function exporteer(url, env) {
  const soort = url.searchParams.get("soort") === "inschrijving" ? "inschrijving" : "bestelling";
  const filter = FILTERS[url.searchParams.get("filter")] ? url.searchParams.get("filter") : "echt";
  const zoek = (url.searchParams.get("q") || "").trim().slice(0, 80);
  const act = (url.searchParams.get("activiteit") || "").slice(0, 80);
  let sql = `SELECT * FROM registraties WHERE soort = ? AND (${FILTERS[filter]})`;
  const p = [soort];
  if (zoek) { sql += " AND (naam LIKE ? OR email LIKE ? OR nummer LIKE ? OR telefoon LIKE ?)"; p.push(...Array(4).fill(`%${zoek}%`)); }
  if (act) { sql += " AND activiteit = ?"; p.push(act); }
  sql += " ORDER BY aangemaakt";
  const { results = [] } = await env.SHOP_DB.prepare(sql).bind(...p).all();
  const kolommen = soort === "bestelling"
    ? ["Aangemaakt", "Nummer", "Status", "Naam", "E-mail", "Telefoon", "Levering", "Activiteit", "Adres", "Artikels", "Subtotaal", "Verzending", "Steun", "Totaal", "Opmerking", "Notitie"]
    : ["Aangemaakt", "Nummer", "Status", "Naam", "E-mail", "Telefoon", "Activiteit", "Onderdelen", "Tijdslot", "Land Rover", "Totaal", "Opmerking", "Notitie"];
  const cel = (v) => { const s = String(v ?? ""); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const getal = (n) => Number(n || 0).toFixed(2).replace(".", ",");
  const rijen = results.map((r) => {
    let d = {}; try { d = JSON.parse(r.data); } catch {}
    const basis = [datum(r.aangemaakt), r.nummer, r.status, r.naam, r.email, r.telefoon];
    const rest = soort === "bestelling"
      ? [leveringTekst(d.levering || {}), d.levering?.activiteit || "", d.levering?.type === "verzenden" ? adres(d.levering) : "", artikelTekst(d), getal(d.subtotaal), getal(d.verzending), getal(d.donatie), getal(r.totaal), d.opmerking || "", r.notitie || ""]
      : [d.activiteit_titel || r.activiteit, lijnTekst(d), d.tijdslot || "", d.wagen || "", getal(r.totaal), d.opmerking || "", r.notitie || ""];
    return [...basis, ...rest].map(cel).join(";");
  });
  const csv = "﻿" + [kolommen.join(";"), ...rijen].join("\r\n");
  return new Response(csv, { headers: {
    "content-type": "text/csv; charset=utf-8", "cache-control": "no-store",
    "content-disposition": `attachment; filename="rover-co-${soort === "bestelling" ? "bestellingen" : "inschrijvingen"}-${new Date().toISOString().slice(0, 10)}.csv"`,
  } });
}

/* ---------------- router ---------------- */

export async function beheer(request, env, url) {
  const p = url.pathname;
  if (p !== "/beheer" && !p.startsWith("/beheer/")) return null;
  if (!env.SHOP_DB) return html("Database ontbreekt.", 500);
  if (p === "/beheer/login") return login(request, env, url);
  if (p === "/beheer/uitloggen") return uitloggen(request, env);
  const echt = await wie(request, env);
  if (!echt) return new Response(null, { status: 303, headers: { location: "/beheer/login", "cache-control": "no-store" } });

  // "Bekijk als": een beheerder ziet het beheer zoals een andere rol het ziet (cookie, 1 uur, alleen kijken).
  if (p === "/beheer/bekijk-als" && echt.rol === "admin" && ALS_ROLLEN[url.searchParams.get("rol")])
    return new Response(null, { status: 303, headers: { location: "/beheer", "cache-control": "no-store", "set-cookie": `${ALS}=${url.searchParams.get("rol")}; Path=/beheer; Max-Age=3600; HttpOnly; Secure; SameSite=Lax` } });
  if (p === "/beheer/bekijk-stop")
    return new Response(null, { status: 303, headers: { location: "/beheer/leden", "cache-control": "no-store", "set-cookie": `${ALS}=; Path=/beheer; Max-Age=0; HttpOnly; Secure; SameSite=Lax` } });
  if (echt.alsLid) {
    // De rode balk komt al uit src/worker.ts (Bekijk als lid).
    if (request.method !== "GET") return html("Je bekijkt het beheer als een lid: alleen kijken.", 403);
    return beheerRoute(request, env, url, echt);
  }
  const als = echt.rol === "admin" ? cookie(request, ALS) : null;
  if (als && ALS_ROLLEN[als]) {
    if (request.method !== "GET") return metAlsBalk(html("Je bekijkt het beheer als een andere rol: alleen kijken.", 403), als);
    return metAlsBalk(await beheerRoute(request, env, url, { ...echt, rol: als }), als);
  }
  return beheerRoute(request, env, url, echt);
}

const ALS = "rc_beheer_als";
const ALS_ROLLEN = { verkoop: "Verkoop", bestuur: "Bestuur", financien: "Financiën" };
async function metAlsBalk(res, als, stop = "/beheer/bekijk-stop") {
  if (!res || !(res.headers.get("content-type") || "").includes("text/html")) return res;
  const balk = `<div style="position:sticky;top:0;z-index:100;background:#a32d2d;color:#fff;padding:10px 16px;font:600 14px/1.4 system-ui,sans-serif;display:flex;gap:12px;align-items:center;flex-wrap:wrap">Je bekijkt het beheer als <b>${ALS_ROLLEN[als] || "admin"}</b> (alleen kijken)<a href="${stop}" style="color:#fff;margin-left:auto;text-decoration:underline">Stoppen</a></div>`;
  const t = await res.text();
  const h = new Headers(res.headers); h.delete("content-length");
  return new Response(t.includes("<main>") ? t.replace("<main>", balk + "<main>") : balk + t, { status: res.status, headers: h });
}

async function beheerRoute(request, env, url, w) {
  const p = url.pathname;

  if (request.method === "POST") {
    // Alleen formulieren van het beheer zelf.
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) return html("Geweigerd.", 403);
  }
  // Rol verkoop: alleen bestellingen en inschrijvingen bekijken (geen scan, geen beheer, niets aanpassen).
  if (w.rol === "verkoop") {
    if (request.method !== "GET") return html("Je mag alleen kijken.", 403);
    if ((p === "/beheer" || p === "/beheer/") && !url.searchParams.get("soort")) return new Response(null, { status: 303, headers: { location: "/beheer?soort=bestelling", "cache-control": "no-store" } });
    if (p === "/beheer" || p === "/beheer/") return lijst(url, env, w.email, "verkoop");
    const mv = p.match(/^\/beheer\/r\/([A-Z]{2}-[A-Z0-9]{4,12}(?:-[A-Z0-9]{1,6})?)$/);
    if (mv) return detail(mv[1], env, w.email, "", "verkoop");
    return html("Je hebt hier geen toegang.", 403);
  }
  // Geen beheerder (rol financien/bestuur): alleen Viva → Penningmeester.
  if (w.rol !== "admin") {
    if (p === "/beheer" || p === "/beheer/") return new Response(null, { status: 303, headers: { location: "/beheer/viva", "cache-control": "no-store" } });
    const vv = await beheerViva(request, env, url, w);
    return vv || html("Je hebt hier geen toegang.", 403);
  }
  const vv = await beheerViva(request, env, url, w);
  if (vv) return vv;
  if (p === "/beheer/onderhoud" && request.method === "POST") {
    const f = await request.formData();
    const aan = f.get("aan") === "aan";
    await zetOnderhoud(env, aan);
    await env.SHOP_DB.prepare("INSERT INTO lid_log (lid_id, soort, tekst, link, aangemaakt) VALUES (0, 'beheer', ?, '/beheer', ?)")
      .bind(`Onderhoudsmodus ${aan ? "aangezet" : "uitgezet"} door ${w.email}`, new Date().toISOString()).run().catch(() => {});
    return new Response(null, { status: 303, headers: { location: "/beheer", "cache-control": "no-store" } });
  }
  if (p === "/beheer/wolf" && request.method === "POST") {
    const f = await request.formData();
    const aan = f.get("aan") === "aan";
    await zetWolf(env, aan);
    await env.SHOP_DB.prepare("INSERT INTO lid_log (lid_id, soort, tekst, link, aangemaakt) VALUES (0, 'beheer', ?, '/beheer', ?)")
      .bind(`Bestellingen naar Wolf ${aan ? "aangezet" : "uitgezet"} door ${w.email}`, new Date().toISOString()).run().catch(() => {});
    return new Response(null, { status: 303, headers: { location: "/beheer#instellingen", "cache-control": "no-store" } });
  }
  if ((p === "/beheer" || p === "/beheer/") && !url.searchParams.get("soort")) return thuis(env, w.email);
  if (p === "/beheer" || p === "/beheer/") return lijst(url, env, w.email);
  const ld = await beheerLeden(request, env, url, w.email);
  if (ld) return ld;
  const ab = await beheerAanbod(request, env, url, w.email);
  if (ab) return ab;
  const gd = await beheerGids(request, env, url, w.email);
  if (gd) return gd;
  if (p === "/beheer/stickers") return stickersBeheer(env, w.email);
  const tm = await beheerTestmail(request, env, url, w.email);
  if (tm) return tm;
  const ml = await beheerMails(request, env, url, w.email);
  if (ml) return ml;
  const vs = await beheerVersturen(request, env, url, w.email);
  if (vs) return vs;
  const mm = await beheerMaandmail(request, env, url, w.email);
  if (mm) return mm;
  if (p === "/beheer/export.csv") return exporteer(url, env);
  const m = p.match(/^\/beheer\/r\/([A-Z]{2}-[A-Z0-9]{4,12}(?:-[A-Z0-9]{1,6})?)$/);
  if (m) return request.method === "POST" ? bewaar(request, m[1], env, w.email) : detail(m[1], env, w.email);
  return html("Niet gevonden.", 404);
}

// Stickerstem: ranking van de geheime swipepagina /stickerstem (top 10 wordt de stickerset).
async function stickersBeheer(env, email) {
  const { lijst, stemmers, ideeen } = await stickerRanking(env);
  return pagina("Stickerstem", `<!--aan:stickers-->
  <p class="rij"><a class="knop klein" href="/stickerstem" target="_blank" rel="noopener">Stempagina openen ↗</a> <small>${stemmers} stemmer(s) · ${lijst.length} stickers · volgorde: meeste Ja, dan Misschien</small></p>
  <table class="lijst"><thead><tr><th>#</th><th>Sticker</th><th>Ja</th><th>Misschien</th><th>Nee</th></tr></thead><tbody>
  ${lijst.map((s, i) => `<tr${i < 10 ? ' style="background:#eef5ef"' : ""}><td>${i + 1}${i < 10 ? " ★" : ""}</td>
    <td><img src="${esc(s.src)}" alt="" style="width:72px;height:72px;object-fit:contain;vertical-align:middle;background:#fff;border-radius:6px;margin-right:10px">${esc(s.naam || s.id)}</td>
    <td><b>${s.ja}</b></td><td>${s.misschien}</td><td>${s.nee}</td></tr>`).join("")}
  </tbody></table>
  <h2 style="margin-top:28px">Ideeën van leden (${ideeen.length})</h2>
  <table class="lijst"><thead><tr><th>Wanneer</th><th>Wie</th><th>Soort</th><th>Idee</th></tr></thead><tbody>
  ${ideeen.map((i) => `<tr><td><small>${esc(new Date(i.aangemaakt).toLocaleString("nl-BE", { timeZone: "Europe/Brussels", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}</small></td>
    <td>${esc(i.gebruikersnaam || i.email || "–")}</td><td>${esc(IDEE_SOORTEN[i.soort] || i.soort)}</td><td style="white-space:pre-wrap">${esc(i.tekst)}</td></tr>`).join("") || '<tr><td colspan="4">Nog geen ideeën.</td></tr>'}
  </tbody></table>`, email);
}
