// Producten en activiteiten uit de database (D1, tabellen producten/activiteiten/media), beheerd via /beheer.
// De Worker bouwt hiermee live:
//   /shop, /shop/<slug>, /activiteiten, /activiteiten/<slug> (met inschrijfformulier)
// en vult de delen in op statische pagina's die erop steunen (HTMLRewriter):
//   / (eerstvolgende, activiteiten, shop), /kalender (Rover & Co-activiteiten), /afrekenen (ophalen op activiteit), /sitemap.xml
// Ook de prijscontrole bij afrekenen en inschrijven (laadCatalogus) leest uit de database.
import { gidsAdressen } from "./gids.js";
import { linkinbioPagina } from "./linkinbio.js";
import { esc as e, pagina, kruimel, willekeurigeBanner } from "./sjabloon.js";
import { nieuwsteBerichten, nieuwLijst } from "./forum-nieuw.js";
import kalenderAnderen from "../../data/kalender.json";
import { slotBezetting } from "./opslag.js";
import { qrActiviteit } from "./qr-activiteit.js";
import { activiteitCijfers } from "./beheer-overzicht.js";

const DOMEIN = "https://roverandco.be";
const vandaag = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Brussels" });
export const eur = (n) => "€" + Number(n || 0).toFixed(2).replace(".", ",");
const PER = { persoon: "per persoon", wagen: "per wagen", stuk: "per stuk" };

/* ---------------- gegevens ---------------- */

const lees = (r) => { try { return JSON.parse(r.data); } catch { return null; } };

export async function producten(env, { ookVerborgen = false } = {}) {
  const r = (await env.SHOP_DB.prepare(`SELECT * FROM producten ${ookVerborgen ? "" : "WHERE zichtbaar = 1"} ORDER BY volgorde, naam`).all()).results || [];
  return r.map((x) => ({ ...lees(x), slug: x.slug, zichtbaar: !!x.zichtbaar, volgorde: x.volgorde })).filter((p) => p.naam);
}
export async function product(env, slug) {
  const x = await env.SHOP_DB.prepare("SELECT * FROM producten WHERE slug = ?").bind(slug).first();
  return x ? { ...lees(x), slug: x.slug, zichtbaar: !!x.zichtbaar, volgorde: x.volgorde } : null;
}
// Activiteiten op datum; "verborgen" = niet in lijsten (pagina blijft bereikbaar, noindex).
export async function activiteiten(env) {
  const r = (await env.SHOP_DB.prepare("SELECT * FROM activiteiten ORDER BY CASE WHEN datum = '' THEN 1 ELSE 0 END, datum, volgorde").all()).results || [];
  return r.map((x) => ({ ...lees(x), slug: x.slug, verborgen: !x.zichtbaar })).filter((a) => a.titel);
}
export async function activiteit(env, slug) {
  const x = await env.SHOP_DB.prepare("SELECT * FROM activiteiten WHERE slug = ?").bind(slug).first();
  return x ? { ...lees(x), slug: x.slug, verborgen: !x.zichtbaar } : null;
}
// Zichtbaar en nog niet voorbij (einde of datum >= vandaag; zonder datum = altijd).
export const komend = (a) => !a.verborgen && (!a.datum || (a.einde || a.datum) >= vandaag());

export const gratis = (a) => (a.inschrijving?.onderdelen || [{ prijs: 1 }]).every((o) => !o.prijs);
export const inschrijvingOpen = (a) => {
  const i = a.inschrijving;
  return !!(i && i.open && (!i.sluit || i.sluit >= vandaag()) && (i.onderdelen || []).length);
};

// Zelfde vorm als het vroegere src/catalogus.json: voor de prijscontrole in src/index.js.
export async function laadCatalogus(env) {
  const cat = {};
  // Ook verborgen producten: die zijn via hun link te koop (bv. een testproduct).
  for (const p of await producten(env, { ookVerborgen: true })) {
    cat[p.slug] = { naam: p.naam, prijs: Number(p.prijs) || 0, opties: (p.opties || []).map((o) => ({
      naam: o.naam, verplicht: !!o.verplicht, waarden: (o.waarden || []).filter((v) => !v.uit).map((v) => ({ waarde: v.waarde, meerprijs: Number(v.meerprijs) || 0 })),
    })) };
  }
  const acts = await activiteiten(env);
  cat.__activiteiten = acts.filter((a) => komend(a) && a.datum).map((a) => `${a.titel} (${a.datum_label})`);
  cat.__inschrijvingen = {};
  for (const a of acts) if (inschrijvingOpen(a)) cat.__inschrijvingen[a.slug] = {
    titel: a.titel, datum_label: a.datum_label, datum_lang: a.datum_lang || "", locatie: a.locatie || "", uren: a.uren || "", sluit: a.inschrijving.sluit || a.datum,
    onderdelen: a.inschrijving.onderdelen, tijdsloten: a.inschrijving.tijdsloten || null, wagen: !!a.inschrijving.wagen,
  };
  return cat;
}

/* ---------------- media ---------------- */

export async function mediaTonen(env, id) {
  const f = await env.SHOP_DB.prepare("SELECT type, data FROM media WHERE id = ?").bind(id).first();
  if (!f) return new Response("Niet gevonden", { status: 404 });
  const bytes = f.data instanceof ArrayBuffer ? f.data : new Uint8Array(f.data);
  return new Response(bytes, { headers: { "content-type": f.type, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" } });
}

/* ---------------- stukjes opmaak (zelfde als bouw/build.py) ---------------- */

// Foto: naam onder /assets/img/ (met -s.webp en .webp), of een eigen adres (/media/12, /assets/...).
const fotoKlein = (n) => (String(n).startsWith("/") ? n : `/assets/img/${n}-s.webp`);
const fotoGroot = (n) => (String(n).startsWith("/") ? n : `/assets/img/${n}.webp`);
function img(naam, alt, { cls = "", sizes = "100vw", prio = false, pos = null } = {}) {
  if (!naam) return "";
  const a = (cls ? `class="${cls}" ` : "") + (pos ? `style="object-position:${e(pos)}" ` : "");
  const load = prio ? ' fetchpriority="high"' : ' loading="lazy"';
  if (String(naam).startsWith("/")) return `<img ${a}src="${e(naam)}" alt="${e(alt)}"${load}>`;
  return `<img ${a}src="/assets/img/${e(naam)}-s.webp" srcset="/assets/img/${e(naam)}-s.webp 800w, /assets/img/${e(naam)}.webp 1600w" sizes="${sizes}" alt="${e(alt)}"${load}>`;
}
function banner(eyebrow, titel, intro = "", foto = null, alt = "", pos = null, groen = false, kruim = null, vast = false, blad = "") {
  if (!vast) { foto = willekeurigeBanner(); alt = ""; pos = null; }
  const kop = `<div class="eyebrow">${e(eyebrow)}</div><h1>${e(titel)}</h1>${intro ? `<p>${e(intro)}</p>` : ""}`;
  return `<section class="banner banner-foto">${foto ? img(foto, alt, { prio: true, pos }) : ""}<div class="wrap">${kruimel(kruim || [[eyebrow]])}${blad ? `<div class="ib-kop">${blad}<div>${kop}</div></div>` : kop}</div></section>`;
}
function galerij(items) {
  return '<div class="gallery">' + items.map(([n, a]) =>
    `<button type="button" data-full="${e(fotoGroot(n))}" aria-label="Foto groot bekijken: ${e(a)}"><img src="${e(fotoKlein(n))}" alt="${e(a)}" loading="lazy"></button>`).join("") + "</div>";
}
// Productfoto: {klein, groot}
const pf = (p, i = 0) => p.fotos?.[i] || { klein: "/assets/img/870-s.webp", groot: "/assets/img/870.webp" };

export function productKaart(p) {
  const lint = p.lint ? `<span class="tag">${e(p.lint)}</span>` : "";
  return `<a class="prod" href="/shop/${e(p.slug)}"><div class="prod-img"><img src="${e(pf(p).klein)}" alt="${e(p.naam)}" loading="lazy">${lint}</div>`
    + `<div class="prod-b"><span class="eyebrow">${e(p.categorie || "")}</span><h3>${e(p.naam)}</h3><span class="price">${eur(p.prijs)}</span></div></a>`;
}

export function evKaart(a, groot = false) {
  const href = a.extern_url || `/activiteiten/${a.slug}`;
  const ext = a.extern_url ? ' rel="noopener"' : "";
  const meta = (a.kenmerken || []).map((k) => `<span>${e(k)}</span>`).join("");
  const knop = inschrijvingOpen(a) || a.inschrijven_url ? "Inschrijven" : "Meer info";
  const extra = groot ? `<p>${e(a.kort || "")}</p><div class="ev-meta">${meta}</div><span class="btn btn-white">${knop}</span>` : `<div class="ev-meta" style="margin:6px 0 0">${meta}</div>`;
  return `<a href="${e(href)}" class="ev"${ext}>${img(a.foto, a.foto_alt || a.titel, { sizes: "(max-width:880px) 100vw, 50vw", pos: a.foto_pos })}`
    + `<div class="ev-body"><span class="ev-date">${e(a.datum_label || "")}</span><h3>${e(a.titel)}</h3>${extra}</div></a>`;
}

function aftellen(a) {
  const c = a.aftellen;
  if (!c?.start) return "";
  const vak = (k, l) => `<div class="ct-vak"><b data-ct="${k}">0</b><span>${l}</span></div>`;
  return `<section class="aftellen" data-start="${e(c.start)}" data-einde="${e(c.einde || c.start)}"><div class="wrap ct-in"><p class="ct-titel">Nog even geduld tot ${e(a.titel)}</p>`
    + `<div class="ct-vakken">${vak("d", "dagen")}${vak("u", "uren")}${vak("m", "minuten")}${vak("s", "seconden")}</div></div>`
    + `<script>(function(){var el=document.currentScript.parentNode,s=Date.parse(el.dataset.start),n=Date.parse(el.dataset.einde),t=el.querySelector(".ct-titel"),v=el.querySelector(".ct-vakken");function z(){var nu=Date.now(),r=s-nu;if(nu>=n){el.hidden=true;return}if(r<=0){t.textContent="Het is zover: we zijn bezig!";v.hidden=true;return}var d=Math.floor(r/864e5),u=Math.floor(r/36e5)%24,m=Math.floor(r/6e4)%60,c=Math.floor(r/1e3)%60;el.querySelector("[data-ct=d]").textContent=d;el.querySelector("[data-ct=u]").textContent=u;el.querySelector("[data-ct=m]").textContent=m;el.querySelector("[data-ct=s]").textContent=c;setTimeout(z,1000)}z()})();</script></section>`;
}
const affiche = (a) => a.affiche
  ? `<button type="button" class="affiche" data-full="${e(fotoGroot(a.affiche))}" aria-label="Affiche groot bekijken"><img src="${e(fotoKlein(a.affiche))}" alt="Affiche ${e(a.titel)}" loading="lazy"></button>` : "";
const fotoblok = (a) => (a.fotos || []).length
  ? `<section class="gallery-sec"><div class="wrap"><div class="sec-head"><div><div class="eyebrow">Foto's</div><h2>${e(a.fotos_titel || "Sfeerbeelden")}</h2></div><div class="sec-knoppen"><a href="https://www.facebook.com/roverandcobe/" class="btn btn-ghost-w" target="_blank" rel="noopener">Facebook</a><a href="https://www.instagram.com/roverandco.be/" class="btn btn-ghost-w" target="_blank" rel="noopener">Instagram</a></div></div>${galerij(a.fotos)}</div></section>` : "";

/* ---------------- pagina's ---------------- */

async function shopPagina(env, request) {
  const lijst = await producten(env);
  return pagina(env, request, {
    titel: "Shop", pad: "/shop", desc: "Merch van Rover & Co: T-shirts en emaille mok. Met elke aankoop steun je de vereniging.",
    inhoud: banner("Shop", "Draag het", "Met elke aankoop steun je onze vereniging.", "5577", "Defender 110 op een zandweg")
      + `<section class="shop-sec"><div class="wrap"><div class="products">${lijst.map(productKaart).join("") || "<p>Binnenkort nieuwe merch.</p>"}</div></div></section>`,
  });
}

async function productPagina(env, request, slug) {
  const p = await product(env, slug);
  if (!p) return null; // verborgen: niet in de shop, wel via de link (noindex)
  const opts = (p.opties || []).map((o) => {
    const waarden = (o.waarden || []).filter((v) => !v.uit);
    if (!waarden.length) return "";
    const chips = waarden.map((v) => {
      const m = Number(v.meerprijs) || 0;
      return `<label><input type="radio" name="${e(o.naam)}" value="${e(v.waarde)}" data-meer="${m}"${v.standaard ? " checked" : ""}><span>${e(v.waarde)}${m ? ` (+${eur(m)})` : ""}</span></label>`;
    }).join("");
    return `<fieldset class="opt" data-optie="${e(o.naam)}" data-verplicht="${o.verplicht ? "true" : "false"}"><legend>${e(o.naam)}</legend><div class="chips">${chips}</div><div class="err" aria-live="polite"></div></fieldset>`;
  }).join("");
  const fotos = p.fotos?.length ? p.fotos : [pf(p)];
  const thumbs = fotos.map((f, i) => `<button type="button" data-src="${e(f.groot)}" aria-label="Foto ${i + 1}" aria-current="${i === 0}"><img src="${e(f.klein)}" alt="" loading="lazy"></button>`).join("");
  const tekst = String(p.omschrijving || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return pagina(env, request, {
    titel: p.naam, pad: `/shop/${p.slug}`, desc: tekst.slice(0, 155), noindex: !p.zichtbaar,
    inhoud: banner("Shop", p.naam, [p.categorie, eur(p.prijs)].filter(Boolean).join(" · "), "5577", "", null, false, [["Shop", "/shop"], [p.naam]]) + `<section class="pdp-sec"><div class="wrap pdp"><div><div class="pdp-main"><img id="pdp-main" src="${e(fotos[0].groot)}" alt="${e(p.naam)}" fetchpriority="high"></div><div class="thumbs">${thumbs}</div></div>
  <div><div class="price" id="prijs">${eur(p.prijs)}</div>
    <form id="product-form" data-id="${e(p.slug)}" data-naam="${e(p.naam)}" data-prijs="${Number(p.prijs) || 0}" novalidate>${opts}
      <div class="opt"><label for="aantal">Aantal</label><input class="qty" id="aantal" type="number" min="1" value="1"></div>
      <button class="btn btn-solid" type="submit">In mandje</button></form>
    <div class="prose" style="margin-top:30px">${p.omschrijving || ""}</div></div></div></section>`,
  });
}

async function activiteitenPagina(env, request) {
  const acts = (await activiteiten(env)).filter(komend);
  return pagina(env, request, {
    titel: "Activiteiten", pad: "/activiteiten", desc: "Ritten, meetings en evenementen van Rover & Co.",
    inhoud: banner("Activiteiten", "Rij mee", "Elke activiteit is een belevenis op een bijzondere plek. Schrijf je in en rij mee.", "977", "Colonne Defenders in het bos")
      + `<section><div class="wrap"><div class="ev-list">${acts.map((a) => evKaart(a, true)).join("") || "<p>Binnenkort nieuwe activiteiten.</p>"}</div></div></section>`,
  });
}

// Compacte inschrijfkaart: kiezen, (gegevens), totaal en betalen in één kaart naast de tekst.
function inschrijfKaart(a, bezet = {}) {
  const i = a.inschrijving, ts = i.tijdsloten, g = gratis(a);
  const rijen = i.onderdelen.map((o) => `
      <div class="ins-rij" data-onderdeel="${e(o.id)}" data-prijs="${Number(o.prijs) || 0}">
        <div><b>${e(o.naam)}</b><small>${o.prijs ? `${eur(o.prijs)} ${PER[o.per] || ""}` : "Gratis"}${o.beperkt || o.capaciteit ? " · beperkte plaatsen" : ""}</small>${o.uitleg ? `<small class="uitleg">${e(o.uitleg)}</small>` : ""}</div>
        <div class="teller"><button type="button" data-min aria-label="Minder ${e(o.naam)}">−</button>
          <input type="number" name="aantal_${e(o.id)}" value="0" min="0" max="${o.max || 20}" inputmode="numeric" aria-label="Aantal ${e(o.naam)}">
          <button type="button" data-plus aria-label="Meer ${e(o.naam)}">+</button></div>
      </div>`).join("");
  const slot = ts?.onderdeel && ts.slots?.length ? `
      <fieldset class="ins-slots" data-slot-voor="${e(ts.onderdeel)}" hidden><legend>Kies je tijdslot</legend>
        <div class="chips">${ts.slots.map((x) => {
          const vrij = ts.max_per_slot > 0 ? Math.max(0, ts.max_per_slot - (bezet[x] || 0)) : null;
          if (vrij === 0) return `<label class="vol"><input type="radio" name="tijdslot" value="${e(x)}" disabled><span>${e(x)} <small>volzet</small></span></label>`;
          return `<label><input type="radio" name="tijdslot" value="${e(x)}"${vrij !== null ? ` data-vrij="${vrij}"` : ""}><span>${e(x)}${vrij !== null && vrij < ts.max_per_slot ? ` <small>nog ${vrij}</small>` : ""}</span></label>`;
        }).join("")}</div>
        <div class="err" data-voor="tijdslot"></div></fieldset>` : "";
  const wagen = i.wagen ? `<div class="veld ins-wagen"><label for="wagen">Met welke Land Rover kom je? <small>(optioneel)</small></label><input id="wagen" name="wagen" placeholder="Bv. Defender 110, 1998"></div>` : "";
  return `
<aside id="inschrijven" class="act-kaart"><form id="inschrijf-form" novalidate data-slug="${e(a.slug)}">
  <h2 class="act-kaart-titel">Inschrijven</h2>
  ${rijen}
  <div class="err" data-voor="aantal"></div>${slot}
  <div class="ins-gegevens" data-gegevens>
    <p class="ins-als" hidden>Ingeschreven als <b data-als></b> · <button type="button" class="linkknop" data-wijzig>wijzig</button></p>
    <div class="ins-velden">
      <div class="veld"><label for="naam">Voor- en achternaam</label><input id="naam" name="naam" autocomplete="name" required><div class="err" data-voor="naam"></div></div>
      <div class="veld"><label for="email">E-mailadres</label><input id="email" name="email" type="email" autocomplete="email" required><div class="err" data-voor="email"></div></div>
      <div class="veld"><label for="telefoon">Telefoon</label><input id="telefoon" name="telefoon" type="tel" autocomplete="tel" required><div class="err" data-voor="telefoon"></div></div>
    </div>
  </div>
  ${wagen}
  <details class="ins-opm"><summary>Opmerking toevoegen</summary><label for="opmerking" class="sr-only">Opmerking</label><textarea id="opmerking" name="opmerking" rows="3"></textarea></details>
  <div class="hp" aria-hidden="true"><label>Website <input name="website" tabindex="-1" autocomplete="off"></label></div>
  <div id="co-lijnen" hidden></div>
  <div class="ins-totaal"><span>Totaal</span><b id="co-totaal">€0,00</b></div>
  <label class="akkoord"><input type="checkbox" id="akkoord" name="akkoord"> <span>Ik ga akkoord met de <a href="/voorwaarden">voorwaarden</a> en de <a href="/privacy">privacyverklaring</a>, en ik ben minstens 16 jaar.</span></label>
  <div class="err" data-voor="akkoord"></div>
  <button class="btn btn-solid ins-knop" type="submit" id="co-knop">${g ? "Inschrijven" : "Verder naar betalen"}</button>
  <div class="err" id="co-fout" role="alert"></div>
  <p class="note">${g ? "Gratis. Je krijgt een bevestiging met ticket per mail." : "Je betaalt veilig via Viva en krijgt een bevestiging met ticket per mail."}</p>
</form></aside>
<div class="ins-balk" id="ins-balk" hidden><span><small>Totaal</small><b id="ins-balk-tot">€0,00</b></span><a class="btn" href="#inschrijven">Inschrijven</a></div>`;
}

/* ---------------- infoblok (sjabloon voor elk soort activiteit) ---------------- */

export const SOORTEN = { meeting: "Meeting", rit: "Rit", weekend: "Weekend", beurs: "Beurs / evenement" };
const DAG = ["zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"];
const MND = ["jan", "feb", "mrt", "apr", "mei", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
const dt = (s) => new Date(s + "T12:00:00Z");

// Kalenderblaadje: VRIJDAG / 18 / dec 2026, of 28–30 / mei / 2027 bij meerdaags.
function datumBlad(a) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.datum || "")) return "";
  const d = dt(a.datum), x = a.einde && a.einde > a.datum ? dt(a.einde) : null;
  let boven, groot, onder;
  if (!x) { boven = DAG[d.getUTCDay()]; groot = d.getUTCDate(); onder = `${MND[d.getUTCMonth()]} ${d.getUTCFullYear()}`; }
  else if (x.getUTCMonth() === d.getUTCMonth()) { boven = `${d.getUTCDate()}–${x.getUTCDate()}`; groot = MND[d.getUTCMonth()]; onder = d.getUTCFullYear(); }
  else { boven = `${d.getUTCDate()} ${MND[d.getUTCMonth()]} –`; groot = x.getUTCDate(); onder = `${MND[x.getUTCMonth()]} ${x.getUTCFullYear()}`; }
  return `<div class="ib-blad" aria-hidden="true"><b>${e(boven)}</b><span>${e(groot)}</span><small>${e(onder)}</small></div>`;
}

// Prijs uit de onderdelen: Gratis, €x of vanaf €x.
function prijsTekst(a) {
  // Prijzen pas tonen als het inschrijven open staat (zolang het dicht is, kunnen ze nog wijzigen).
  if (!inschrijvingOpen(a) && !a.inschrijven_url) return null;
  const o = a.inschrijving?.onderdelen || [];
  if (!o.length) return a.prijs_tekst ? { w: a.prijs_tekst, s: "" } : null;
  const p = o.map((x) => Number(x.prijs) || 0).filter((x) => x > 0);
  if (!p.length) return { w: "Gratis", s: "Wel inschrijven" };
  const min = Math.min(...p), pers = [...new Set(o.filter((x) => x.prijs).map((x) => x.per))];
  return { w: (p.length > 1 && Math.max(...p) > min ? "Vanaf " : "") + eur(min).replace(",00", ""), s: o.length > 1 ? "Per onderdeel" : (PER[pers[0]] || "") };
}

async function teller(env, a) {
  if (!inschrijvingOpen(a)) return null;
  try {
    const c = await activiteitCijfers(env, a);
    const vanaf = Number.isFinite(Number(a.teller_vanaf)) && a.teller_vanaf !== "" ? Number(a.teller_vanaf) : 5;
    const heeftWagen = (a.inschrijving.onderdelen || []).some((o) => o.per === "wagen");
    const maat = heeftWagen ? c.wagens : c.personen;
    if (!maat || maat < vanaf) return null;
    return { wagens: c.wagens, personen: c.personen, heeftWagen };
  } catch { return null; }
}

function infoBlok(a, tel, open) {
  const vak = (icoon, label, w, s) => w ? `<div class="ib-vak"><span class="ib-l">${icoon}${e(label)}</span><b>${e(w)}</b>${s ? `<small>${e(s)}</small>` : ""}</div>` : "";
  const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const IC = {
    klok: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/>'),
    pin: svg('<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>'),
    ticket: svg('<path d="M4 7h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4z"/><path d="M14 7v10"/>'),
    mensen: svg('<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0"/><path d="M16 5a3 3 0 0 1 0 6M21 20a6 6 0 0 0-4-5.6"/>'),
    bel: svg('<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 20a2 2 0 0 0 4 0"/>'),
    agenda: svg('<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4M12 13v5M9.5 15.5h5"/>'),
  };
  const pr = prijsTekst(a);
  let vierde = "";
  if (tel) {
    const w = tel.heeftWagen ? `${tel.wagens} ${tel.wagens === 1 ? "wagen" : "wagens"}` : `${tel.personen} ${tel.personen === 1 ? "persoon" : "personen"}`;
    const s = tel.heeftWagen && tel.personen ? `${tel.personen} personen` : "";
    vierde = vak(IC.mensen, "Ingeschreven", w, s);
  } else if (!open && !a.inschrijven_url && a.inschrijving?.onderdelen?.length && a.inschrijven_label) vierde = vak(IC.bel, "Inschrijven", "Opent binnenkort", "Prijzen volgen");
  const vakken = vak(IC.klok, "Wanneer", a.uren, a.uren_sub) + vak(IC.pin, "Waar", a.locatie, a.locatie_sub) + (pr ? vak(IC.ticket, "Prijs", pr.w, pr.s) : "") + vierde;
  const knopIns = open ? `<a class="ib-knop ib-hoofd" href="#inschrijven">Inschrijven</a>`
    : a.inschrijven_url ? `<a class="ib-knop ib-hoofd" href="${e(a.inschrijven_url)}" rel="noopener">${e(a.inschrijven_label || "Inschrijven")}</a>` : "";
  const agenda = a.datum ? `<a class="ib-knop" href="/activiteiten/${e(a.slug)}/agenda.ics" download>${IC.agenda}In mijn agenda</a>` : "";
  return `<section class="ib"><div class="wrap"><div class="ib-kaart">
  ${vakken ? `<div class="ib-vakken">${vakken}</div>` : ""}
  ${agenda || knopIns ? `<div class="ib-knoppen">${agenda}${knopIns}</div>` : ""}
</div></div></section>`;
}

// .ics voor iPhone, Google en Outlook. Uren uit "uren" (eerste = start, tweede = einde), anders hele dag.
function agendaIcs(a) {
  if (!a.datum) return null;
  const tijden = [...String(`${a.uren || ""} ${a.uren_sub || ""}`).matchAll(/(\d{1,2})[:.h](\d{2})/g)].map((m) => [Number(m[1]), Number(m[2])]).filter(([u, m]) => u < 24 && m < 60);
  const d8 = (s) => s.replaceAll("-", "");
  const volgende = (s) => { const x = dt(s); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
  const hm = ([u, m]) => `T${String(u).padStart(2, "0")}${String(m).padStart(2, "0")}00`;
  let start, einde;
  if (tijden.length) {
    const t2 = tijden.length > 1 ? tijden[tijden.length - 1] : [Math.min(23, tijden[0][0] + 3), tijden[0][1]];
    start = `DTSTART;TZID=Europe/Brussels:${d8(a.datum)}${hm(tijden[0])}`;
    einde = `DTEND;TZID=Europe/Brussels:${d8(a.einde || a.datum)}${hm(t2)}`;
  } else {
    start = `DTSTART;VALUE=DATE:${d8(a.datum)}`;
    einde = `DTEND;VALUE=DATE:${d8(volgende(a.einde || a.datum))}`;
  }
  const t = (s) => String(s || "").replace(/[\;,]/g, (c) => "\\" + c).replace(/\r?\n/g, "\\n");
  const nu = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const url = `${DOMEIN}/activiteiten/${a.slug}`;
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Rover & Co//Activiteiten//NL", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VTIMEZONE", "TZID:Europe/Brussels", "BEGIN:DAYLIGHT", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0200", "TZNAME:CEST", "DTSTART:19700329T020000", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU", "END:DAYLIGHT",
    "BEGIN:STANDARD", "TZOFFSETFROM:+0200", "TZOFFSETTO:+0100", "TZNAME:CET", "DTSTART:19701025T030000", "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU", "END:STANDARD", "END:VTIMEZONE",
    "BEGIN:VEVENT", `UID:${a.slug}@roverandco.be`, `DTSTAMP:${nu}`, start, einde, `SUMMARY:${t(a.titel)}`,
    `LOCATION:${t(a.locatie)}`, `DESCRIPTION:${t((a.kort ? a.kort + "\n\n" : "") + url)}`, `URL:${url}`,
    "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  return new Response(ics, { headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": `attachment; filename="${a.slug}.ics"`, "cache-control": "public, max-age=300" } });
}

async function activiteitPagina(env, request, slug) {
  const a = await activiteit(env, slug);
  if (!a) return null;
  if (a.extern_url) return Response.redirect(a.extern_url, 302);
  const open = inschrijvingOpen(a);
  const kop = banner(datumBlad(a) ? (SOORTEN[a.soort] || "Activiteit") : (a.datum_lang || ""), a.titel, a.kort || "", a.banner_foto || a.foto, a.foto_alt || a.titel, a.banner_pos || a.foto_pos, !!a.banner_groen, [["Activiteiten", "/activiteiten"], [a.titel]], true, datumBlad(a)) + infoBlok(a, await teller(env, a), open) + aftellen(a);
  if (open) {
    // Eerste alinea als intro (op gsm boven de inschrijfkaart), de rest eronder.
    const html = a.omschrijving_html || "", k = html.indexOf("</p>");
    const intro = k > 0 ? html.slice(0, k + 4) : html, rest = k > 0 ? html.slice(k + 4) : "";
    let body = kop + `
<section class="act-sec"><div class="wrap act-grid">
  <div class="act-intro"><div class="prose">${intro}</div></div>
  ${inschrijfKaart(a, a.inschrijving?.tijdsloten?.max_per_slot ? await slotBezetting(env, a.slug) : {})}
  <div class="act-meer"><div class="prose">${rest}</div>${a.affiche ? `<div class="act-affiche">${affiche(a)}<span>Affiche, klik om te vergroten</span></div>` : ""}</div>
</div></section>` + fotoblok(a);
    if (a.foto_credit) body += `<section style="padding-top:0"><div class="wrap"><p class="fotocredit">Foto bovenaan: ${e(a.foto_credit)}</p></div></section>`;
    return pagina(env, request, { titel: a.titel, pad: `/activiteiten/${a.slug}`, desc: `${a.titel}: ${a.kort || ""}`, inhoud: body, noindex: a.verborgen });
  }
  let body = kop + `
<section><div class="wrap detail">
  <div class="prose">${a.omschrijving_html || ""}</div>
  <div class="ev-side">${affiche(a)}</div>
</div></section>` + fotoblok(a);
  if (a.foto_credit) body += `<section style="padding-top:0"><div class="wrap"><p class="fotocredit">Foto bovenaan: ${e(a.foto_credit)}</p></div></section>`;
  return pagina(env, request, { titel: a.titel, pad: `/activiteiten/${a.slug}`, desc: `${a.titel}: ${a.kort || ""}`, inhoud: body, noindex: a.verborgen });
}

/* ---------------- delen van statische pagina's invullen ---------------- */

const vervang = (html) => ({ element(el) { el.setInnerContent(html, { html: true }); } });

const slugTitel = (s) => String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
// Land Rovers van leden met foto (home en /landys).
export const WAGEN_BASIS = `SELECT w.id, w.naam, w.type, w.bouwjaar, w.foto_id, l.gebruikersnaam naam_lid FROM lid_wagens w JOIN leden l ON l.id = w.lid_id
      WHERE w.foto_id IS NOT NULL AND l.gebruikersnaam IS NOT NULL AND COALESCE(l.geblokkeerd, 0) = 0 AND l.verwijderd_op IS NULL`;
// Eén kaart: foto groot openen (lightbox) + hartje.
export function wagenKaart(w) {
  const titel = w.naam || w.type;
  const info = [w.naam ? w.type : "", w.bouwjaar || ""].filter(Boolean).join(" · ");
  return `<div class="garage-kaart"><button type="button" class="gk-open" data-full="/forum/foto/${w.foto_id}" data-onderschrift="${e(titel)} van ${e(w.naam_lid)}" data-link="/forum/lid/${encodeURIComponent(w.naam_lid)}#wagen-${w.id}" aria-label="${e(titel)} van ${e(w.naam_lid)} groot bekijken"><img src="/forum/foto/${w.foto_id}" alt="${e(titel)} van ${e(w.naam_lid)}" loading="lazy"><span><b>${e(titel)}</b>${info ? `<small>${e(info)}</small>` : ""}<em>van ${e(w.naam_lid)}</em></span></button><button type="button" class="f-like wagen-like" data-like="wagen-${w.id}" aria-pressed="false" title="Geef een hartje"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z"/></svg> <span></span></button></div>`;
}
// /landys: alle Land Rovers van leden met foto, nieuwste eerst (geen filters, niet in het menu).
async function landysPagina(env, request) {
  let wagens = [];
  try { wagens = (await env.SHOP_DB.prepare(`${WAGEN_BASIS} ORDER BY w.aangemaakt DESC`).all()).results || []; } catch {}
  return pagina(env, request, {
    titel: "Landy's van leden", pad: "/landys", desc: "Alle Land Rovers van de leden van Rover & Co.",
    inhoud: banner("Land Rovers van leden", "Landy's van leden", "De Land Rovers van onze leden. Geef een hartje aan je favoriet.", "977", "Colonne Defenders in het bos")
      + `<section class="garage-sec"><div class="wrap"><div class="landys-raster">${wagens.length ? wagens.map(wagenKaart).join("") : '<a class="garage-leeg" href="/account/garage">Nog niemand. Zet als eerste je Land Rover erbij.</a>'}</div>
<p style="text-align:center;margin-top:28px"><a href="/account/garage" class="btn btn-solid">Zet je Land Rover erbij</a></p></div></section>`,
  });
}

// Startpagina, "Wagens van leden" (wens Pieter 20 nov 2026): 2 rijen van 5. Bovenaan de 5 nieuwste,
// onderaan 5 willekeurige andere (bij elke refresh andere; de pagina wordt niet gecachet).
async function recenteWagens(env) {
  const basis = WAGEN_BASIS;
  try {
    const nieuw = (await env.SHOP_DB.prepare(`${basis} ORDER BY w.aangemaakt DESC LIMIT 5`).all()).results || [];
    const ids = nieuw.map((w) => w.id);
    const rest = (await env.SHOP_DB.prepare(`${basis}${ids.length ? ` AND w.id NOT IN (${ids.map(() => "?").join(",")})` : ""} ORDER BY RANDOM() LIMIT 5`).bind(...ids).all()).results || [];
    return [...nieuw, ...rest];
  } catch { return []; }
}
async function home(env, request) {
  const [acts, prods, r, topics, wagens] = await Promise.all([activiteiten(env), producten(env), env.ASSETS.fetch(request), nieuwsteBerichten(env, 4), recenteWagens(env)]);
  const lijst = acts.filter(komend);
  const eerst = lijst[0];
  const titels = lijst.map((a) => `<span>${e(a.titel)}</span>·`).join("");
  return new HTMLRewriter()
    .on('[data-dyn="volgende"]', {
      element(el) {
        if (!eerst) { el.remove(); return; }
        el.setAttribute("href", eerst.extern_url || `/activiteiten/${eerst.slug}`);
        el.setInnerContent(`<small>Eerstvolgende</small><strong>${e(eerst.titel)}</strong><span>${e(eerst.datum_label || "")}${eerst.locatie ? " · " + e(eerst.locatie) : ""}</span>`, { html: true });
      },
    })
    .on('[data-dyn="strip"]', vervang(`${titels.repeat(2)}<span>Series · Defender · Discovery · Range Rover</span>·${titels}<span>Series · Defender · Discovery · Range Rover</span>·`))
    .on('[data-dyn="events"]', vervang(lijst.length ? `${evKaart(lijst[0], true)}<div class="ev-stack">${lijst.slice(1, 3).map((a) => evKaart(a)).join("")}</div>` : "<p>Binnenkort nieuwe activiteiten.</p>"))
    .on('[data-dyn="producten"]', vervang(prods.map(productKaart).join("")))
    .on('[data-dyn="forum"]', topics.length ? vervang(nieuwLijst(topics, 4)) : { element() {} })
    .on('[data-dyn="garage"]', wagens.length ? vervang(wagens.map(wagenKaart).join("")) : { element() {} })
    .transform(new Response(r.body, { status: r.status, headers: { ...Object.fromEntries(r.headers), "cache-control": "no-store" } }));
}

// Komende items van de kalender (Rover & Co + andere clubs), voor de Community-pagina.
export async function komendeKalender(env, dagen = 92) {
  const acts = await activiteiten(env);
  const tot = new Date(Date.now() + dagen * 86400000).toISOString().slice(0, 10), nu = vandaag();
  const ons = acts.filter((a) => komend(a) && a.datum).map((a) => ({ ons: true, titel: a.titel, datum: a.datum, einde: a.einde || "", plaats: a.locatie || "", link: a.extern_url || `/activiteiten/${a.slug}`, slug: a.slug }));
  const rest = kalenderAnderen.filter((k) => (k.einde || k.datum) >= nu).map((k) => ({ ...k, ons: false }));
  return [...ons, ...rest].filter((k) => k.datum <= tot).sort((x, y) => (x.datum < y.datum ? -1 : 1));
}

async function kalender(env, request) {
  const [acts, r] = await Promise.all([activiteiten(env), env.ASSETS.fetch(request)]);
  const ons = acts.filter((a) => komend(a) && a.datum).map((a) => ({
    club: "Rover & Co", ons: true, titel: a.titel, datum: a.datum, einde: a.einde || "", label: a.datum_label,
    plaats: (a.locatie || "") + (a.uren ? " · " + a.uren : ""), link: a.extern_url || `/activiteiten/${a.slug}`, org: "Rover & Co VZW", soort: a.kalender_soort || "club", info: a.kort || "",
  }));
  const alle = [...ons, ...kalenderAnderen.map((k) => ({ ...k, ons: false }))].sort((x, y) => (x.datum < y.datum ? -1 : 1));
  return new HTMLRewriter().on("script#kal-data", vervang(JSON.stringify(alle).replace(/</g, "\\u003c")))
    .transform(new Response(r.body, { status: r.status, headers: { ...Object.fromEntries(r.headers), "cache-control": "no-store" } }));
}

async function afrekenen(env, request) {
  const [cat, r] = await Promise.all([laadCatalogus(env), env.ASSETS.fetch(request)]);
  const opts = cat.__activiteiten.map((x) => `<option value="${e(x)}">${e(x)}</option>`).join("") || '<option value="">Geen activiteit gepland</option>';
  return new HTMLRewriter().on("select#activiteit", vervang(opts))
    .transform(new Response(r.body, { status: r.status, headers: { ...Object.fromEntries(r.headers), "cache-control": "no-store" } }));
}

async function sitemap(env, request) {
  const [acts, prods, r, gd] = await Promise.all([activiteiten(env), producten(env), env.ASSETS.fetch(request), gidsAdressen(env)]);
  let xml = (await r.text()).replace(/<url><loc>[^<]*\/(shop|activiteiten|gids)(\/[^<]*)?<\/loc><\/url>\s*/g, "");
  const extra = ["/landys", ...gd, ...prods.map((p) => `/shop/${p.slug}`), ...acts.filter((a) => !a.verborgen && !a.extern_url).map((a) => `/activiteiten/${a.slug}`)]
    .map((p) => `<url><loc>${DOMEIN}${p}</loc></url>`).join("\n");
  xml = xml.replace("</urlset>", extra + "\n</urlset>");
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600" } });
}

/* ---------------- router ---------------- */

export async function aanbod(request, env, url) {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const p = url.pathname.replace(/\.html$/, "").replace(/\/$/, "") || "/";
  if (!env.SHOP_DB) return null;
  let m;
  if ((m = p.match(/^\/media\/(\d{1,10})$/))) return mediaTonen(env, m[1]);
  if (p === "/") return home(env, request);
  if (p === "/kalender") return kalender(env, request);
  if (p === "/afrekenen") return afrekenen(env, request);
  if (p === "/sitemap.xml") return sitemap(env, request);
  if (p === "/shop") return shopPagina(env, request);
  if (p === "/landys") return landysPagina(env, request);
  if (p === "/linkinbio") return linkinbioPagina(env, request);
  if ((m = p.match(/^\/shop\/([a-z0-9-]{1,80})$/))) return productPagina(env, request, m[1]);
  if (p === "/activiteiten") return activiteitenPagina(env, request);
  if ((m = p.match(/^\/activiteiten\/([a-z0-9-]{1,80})\/inschrijven$/))) return Response.redirect(new URL(`/activiteiten/${m[1]}#inschrijven`, url), 301);
  if ((m = p.match(/^\/activiteiten\/([a-z0-9-]{1,80})\/qr(?:\.(svg|eps))?$/))) {
    const a = await activiteit(env, m[1]);
    return a ? qrActiviteit(a, m[2] || "pagina") : null;
  }
  if ((m = p.match(/^\/activiteiten\/([a-z0-9-]{1,80})\/agenda\.ics$/))) {
    const a = await activiteit(env, m[1]);
    return a && !a.extern_url ? agendaIcs(a) : null;
  }
  if ((m = p.match(/^\/activiteiten\/([a-z0-9-]{1,80})$/))) return activiteitPagina(env, request, m[1]);
  return null;
}
