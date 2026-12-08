// Viva Wallet → Penningmeester (boekhouding Rover & Co VZW).
//
// Werking
// - Elke melding van Viva (webhook /api/viva/webhook) wordt EERST bewaard in viva_mutaties (één rij per
//   geldbeweging, dubbele meldingen worden genegeerd). Pas daarna antwoordt de site 200 aan Viva.
// - Boeken in Penningmeester gebeurt apart: automatisch via de Cron Trigger (modus "automatisch") of met een
//   knop in /beheer/viva (modus "voorstel"). Modus "uit" = alleen bewaren.
// - Per soort:
//     1796 betaling      → verkoop (sales.json) + betaling op de Viva-rekening (financial_transactions.json)
//     1799 Viva-kosten   → aankoop bij Viva (purchases.json) + betaling vanaf de Viva-rekening
//     769  naar de bank  → interne overboeking Viva → KBC (transfers.json), nooit als inkomst
//     1797 terugbetaling → altijd "te controleren" (manueel, creditnota hoort bij de oorspronkelijke verkoop)
//     768 / 2054         → alleen ter info (geen boeking)
// - Elke stap wordt meteen bewaard (pm-JSON), zodat een half gelukte boeking nooit dubbel gebeurt.
//   Geen antwoord van Penningmeester (time-out) = "te controleren", nooit blind opnieuw.
// - Privacy: alleen bedragen, datums, Viva-nummers en ons bestelnummer. Geen namen, mails of kaartgegevens.
// - Sleutel: PENNINGMEESTER_TOKEN als Secret in Cloudflare. Nooit loggen (staat in de URL van Penningmeester).
//
// Rollen (zie beheer.js): admin (BEHEER_EMAILS) alles; "financien" ziet en boekt; "bestuur" ziet alleen.

import { pagina, esc } from "./beheer.js";

const PM = "https://app.penningmeester.be/api/v2/";
const nu = () => new Date().toISOString();
const eur = (c) => "€ " + (Number(c || 0) / 100).toLocaleString("nl-BE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const bedragTekst = (c) => (Math.abs(Number(c || 0)) / 100).toFixed(2); // "12.34" voor Penningmeester
const cent = (x) => Math.round(Number(x || 0) * 100);
const dagBrussel = (iso) => new Date(iso || Date.now()).toLocaleDateString("sv-SE", { timeZone: "Europe/Brussels" }); // YYYY-MM-DD
const toon = (iso) => iso ? new Date(iso).toLocaleString("nl-BE", { timeZone: "Europe/Brussels", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
const html = (body, status = 200, extra = {}) => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", ...extra } });
const naar = (loc) => new Response(null, { status: 303, headers: { location: loc, "cache-control": "no-store" } });

export const SOORTEN = {
  betaling: "Betaling", kost: "Viva-kosten", overschrijving: "Naar KBC", terugbetaling: "Terugbetaling", info: "Info",
};
const STATUS = {
  nieuw: ["Te boeken", "b-wacht"], geboekt: ["Geboekt", "b-betaald"], controle: ["Te controleren", "b-fout"],
  fout: ["Fout", "b-fout"], info: ["Info", ""], overgeslagen: ["Overgeslagen", "b-test"], wacht: ["Wacht op betaling", "b-wacht"],
};

/* ---------------- tabellen ---------------- */

let klaar = false;
export async function vivaTabellen(env) {
  if (klaar) return;
  await env.SHOP_DB.batch([
    env.SHOP_DB.prepare(`CREATE TABLE IF NOT EXISTS viva_mutaties (id TEXT PRIMARY KEY, event INTEGER NOT NULL, soort TEXT NOT NULL,
      transactie TEXT, ordercode TEXT, bron TEXT, terminal TEXT, datum TEXT NOT NULL, bedrag_cent INTEGER NOT NULL DEFAULT 0,
      omschrijving TEXT, nummer TEXT, iban TEXT, status TEXT NOT NULL DEFAULT 'nieuw', pm TEXT, fout TEXT,
      ontvangen TEXT NOT NULL, bijgewerkt TEXT NOT NULL, pogingen INTEGER NOT NULL DEFAULT 0)`),
    env.SHOP_DB.prepare("CREATE INDEX IF NOT EXISTS idx_viva_status ON viva_mutaties(status, datum)"),
    env.SHOP_DB.prepare("CREATE INDEX IF NOT EXISTS idx_viva_datum ON viva_mutaties(datum)"),
    env.SHOP_DB.prepare("CREATE TABLE IF NOT EXISTS viva_log (id INTEGER PRIMARY KEY AUTOINCREMENT, mutatie TEXT, tijd TEXT NOT NULL, wie TEXT, tekst TEXT NOT NULL)"),
    env.SHOP_DB.prepare("CREATE INDEX IF NOT EXISTS idx_viva_log ON viva_log(mutatie, id)"),
    env.SHOP_DB.prepare("CREATE TABLE IF NOT EXISTS beheer_rollen (email TEXT PRIMARY KEY, rol TEXT NOT NULL, door TEXT, aangemaakt TEXT NOT NULL)"),
  ]);
  klaar = true;
}

const log = (env, mutatie, wie, tekst) => env.SHOP_DB.prepare("INSERT INTO viva_log (mutatie, tijd, wie, tekst) VALUES (?, ?, ?, ?)")
  .bind(mutatie, nu(), wie || "systeem", String(tekst).slice(0, 1000)).run().catch(() => {});

/* ---------------- instellingen ---------------- */

const STANDAARD = {
  modus: "voorstel", // uit | voorstel | automatisch
  viva_id: "", kbc_id: "", kbc_iban: "",
  cat_webshop: "", cat_inschrijving: "", cat_terminal: "", cat_gift: "33675", kost_cat: "",
  klant_naam: "Viva Payments", leverancier_naam: "Viva Payments", leverancier_type: "0", btw: "0",
};
export async function vivaConfig(env) {
  const r = await env.SHOP_DB.prepare("SELECT waarde FROM instellingen WHERE sleutel = 'viva_pm'").first().catch(() => null);
  let c = {}; try { c = JSON.parse(r?.waarde || "{}"); } catch {}
  return { ...STANDAARD, ...c };
}
const bewaarConfig = (env, c) => env.SHOP_DB.prepare("INSERT INTO instellingen (sleutel, waarde) VALUES ('viva_pm', ?) ON CONFLICT(sleutel) DO UPDATE SET waarde = excluded.waarde").bind(JSON.stringify(c)).run();

// Wat ontbreekt er nog om te kunnen boeken?
function ontbreekt(env, c) {
  const m = [];
  if (!env.PENNINGMEESTER_TOKEN) m.push("PENNINGMEESTER_TOKEN (Secret in Cloudflare)");
  if (!c.viva_id) m.push("Viva-rekening in Penningmeester");
  if (!c.kbc_id) m.push("KBC-rekening in Penningmeester");
  if (!c.kbc_iban) m.push("IBAN van KBC (controle bij overschrijvingen)");
  if (!c.kost_cat) m.push("kostencategorie voor Viva-kosten");
  return m;
}

/* ---------------- ontvangen (webhook) ---------------- */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Zet een Viva-melding om naar één rij. Alleen een kleine lijst velden, nooit namen of kaartgegevens.
function normaliseer(d) {
  const e = d?.EventData || {};
  const ev = Number(d?.EventTypeId);
  const datum = d?.Created || nu();
  const tx = UUID.test(e.TransactionId || "") ? e.TransactionId : null;
  const munt = String(e.CurrencyCode ?? "978");
  const basis = { event: ev, transactie: tx, ordercode: e.OrderCode != null ? String(e.OrderCode) : null, bron: e.SourceCode != null ? String(e.SourceCode).slice(0, 40) : null,
    terminal: e.TerminalId != null ? String(e.TerminalId).slice(0, 40) : null, datum, munt };
  if (ev === 1796 && tx) {
    return { ...basis, id: "b:" + tx, soort: "betaling", bedrag_cent: cent(e.Amount), omschrijving: String(e.MerchantTrns || "").slice(0, 80), status_viva: e.StatusId };
  }
  if (ev === 1797 && tx) return { ...basis, id: "r:" + tx, soort: "terugbetaling", bedrag_cent: -Math.abs(cent(e.Amount)), omschrijving: String(e.MerchantTrns || "").slice(0, 80) };
  if (ev === 1799 && tx) return { ...basis, id: "k:" + tx, soort: "kost", bedrag_cent: -Math.abs(cent(e.TotalCommission)), omschrijving: "Viva-commissie" };
  if ((ev === 769 || ev === 768) && e.CommandId) {
    return { ...basis, id: (ev === 769 ? "o:" : "oc:") + String(e.CommandId).slice(0, 60), soort: ev === 769 ? "overschrijving" : "info",
      bedrag_cent: -Math.abs(cent(e.Amount)), omschrijving: ev === 769 ? "Overschrijving naar bank" : "Overschrijving aangevraagd",
      iban: String(e.Iban || "").replace(/\s/g, "").slice(0, 40) };
  }
  if (ev === 2054) {
    const id = String(e.WalletTransactionId || e.TransactionId || d?.MessageId || "").slice(0, 60);
    if (id) return { ...basis, id: "s:" + id, soort: "info", bedrag_cent: cent(e.Amount), omschrijving: "Saldowijziging" };
  }
  return null; // 1798 (mislukt), 4865 enz.: niet bewaren
}

// Bewaart een melding. Gooit een fout als de database niet lukt (dan krijgt Viva geen 200 en probeert later opnieuw).
export async function vivaOntvang(env, d) {
  const m = normaliseer(d);
  if (!m) return { bewaard: false };
  await vivaTabellen(env);
  let status = m.soort === "info" ? "info" : m.soort === "terugbetaling" ? "controle" : "nieuw";
  let fout = m.soort === "terugbetaling" ? "Terugbetaling: manueel boeken (creditnota bij de oorspronkelijke verkoop)." : null;
  if (m.munt !== "978") { status = "controle"; fout = "Geen euro (munt " + m.munt + ")."; }
  if (m.soort === "betaling" && m.status_viva && m.status_viva !== "F") { status = "controle"; fout = "Viva-status " + m.status_viva + " (niet afgerond)."; }
  const t = nu();
  const r = await env.SHOP_DB.prepare(`INSERT OR IGNORE INTO viva_mutaties (id, event, soort, transactie, ordercode, bron, terminal, datum, bedrag_cent, omschrijving, iban, status, fout, ontvangen, bijgewerkt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(m.id, m.event, m.soort, m.transactie, m.ordercode, m.bron, m.terminal, m.datum, m.bedrag_cent, m.omschrijving || null, m.iban || null, status, fout, t, t).run();
  if (r.meta?.changes) await log(env, m.id, "viva", `Ontvangen: ${SOORTEN[m.soort]} ${eur(m.bedrag_cent)} (event ${m.event})`);
  return { bewaard: !!r.meta?.changes, id: m.id };
}

/* ---------------- Viva: betaling nakijken ---------------- */

async function vivaBetaling(env, id) {
  const demo = env.VIVA_OMGEVING === "demo";
  const tk = await fetch(demo ? "https://demo-accounts.vivapayments.com/connect/token" : "https://accounts.vivapayments.com/connect/token", {
    method: "POST", headers: { authorization: "Basic " + btoa(`${env.VIVA_CLIENT_ID}:${env.VIVA_CLIENT_SECRET}`), "content-type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials", signal: AbortSignal.timeout(15000),
  });
  const t = await tk.json().catch(() => null);
  if (!tk.ok || !t?.access_token) throw new Error(`Viva-token mislukt (${tk.status})`);
  const r = await fetch(`${demo ? "https://demo-api.vivapayments.com" : "https://api.vivapayments.com"}/checkout/v2/transactions/${id}`,
    { headers: { authorization: `Bearer ${t.access_token}` }, signal: AbortSignal.timeout(15000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Viva-transactie opvragen mislukt (${r.status})`);
  const d = await r.json();
  return { statusId: d.statusId, bedrag_cent: cent(d.amount) };
}

/* ---------------- Penningmeester ---------------- */

// Rails-stijl formulier: {sale: {date: "x"}} → sale[date]=x
function formulier(obj, voor = "", uit = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === "") continue;
    const naam = voor ? `${voor}[${k}]` : k;
    if (typeof v === "object") formulier(v, naam, uit); else uit.append(naam, String(v));
  }
  return uit;
}

// Antwoord: { ok, status, data, onzeker }. onzeker = geen antwoord (time-out/netwerk) bij een POST.
export async function pmVraag(env, pad, velden) {
  const url = PM + pad + "?token=" + encodeURIComponent(env.PENNINGMEESTER_TOKEN || "");
  const opt = { redirect: "manual", signal: AbortSignal.timeout(20000), headers: { accept: "application/json" } };
  if (velden) { opt.method = "POST"; opt.headers["content-type"] = "application/x-www-form-urlencoded"; opt.body = formulier(velden).toString(); }
  let r;
  try { r = await fetch(url, opt); } catch (e) {
    return { ok: false, status: 0, data: null, onzeker: !!velden, fout: "Geen antwoord van Penningmeester (" + String(e?.name || e).slice(0, 60) + ")" };
  }
  const tekst = await r.text();
  let data = null; try { data = JSON.parse(tekst); } catch {}
  return { ok: r.ok, status: r.status, data, ruw: tekst.slice(0, 300), fout: r.ok ? null : `Penningmeester ${r.status}: ${tekst.replace(/\s+/g, " ").slice(0, 200)}` };
}
const idUit = (d, sleutel) => d?.id ?? d?.[sleutel]?.id ?? d?.data?.id ?? null;
export const lijstUit = (d, sleutel) => Array.isArray(d) ? d : Array.isArray(d?.[sleutel]) ? d[sleutel] : Array.isArray(d?.data) ? d.data : [];

/* ---------------- boeken ---------------- */

async function zet(env, rij, velden) {
  const sets = Object.keys(velden).map((k) => `${k} = ?`).join(", ");
  await env.SHOP_DB.prepare(`UPDATE viva_mutaties SET ${sets}, bijgewerkt = ? WHERE id = ?`).bind(...Object.values(velden), nu(), rij.id).run();
  Object.assign(rij, velden);
}

// Welk kanaal: webshop, inschrijving of terminal (kaartlezer / andere bron).
async function kanaal(env, rij) {
  // Herstelde oude betalingen hebben alleen het begin van het Viva-nummer: dan zoeken we op dat begin.
  const kort = rij.transactie && rij.transactie.length < 36;
  const r = rij.transactie ? await env.SHOP_DB.prepare(kort ? "SELECT nummer, soort, activiteit FROM registraties WHERE transactie LIKE ? || '%'" : "SELECT nummer, soort, activiteit FROM registraties WHERE transactie = ?").bind(rij.transactie).first().catch(() => null) : null;
  if (r) return { kanaal: r.soort === "bestelling" ? "webshop" : "inschrijving", nummer: r.nummer, activiteit: r.activiteit };
  if (rij.nummer) return { kanaal: /^RI-/.test(rij.nummer) ? "inschrijving" : "webshop", nummer: rij.nummer };
  if (rij.bron && env.VIVA_SOURCE_CODE && rij.bron === String(env.VIVA_SOURCE_CODE)) return { kanaal: "webshop-onbekend" };
  return { kanaal: "terminal" };
}

// Boekt één mutatie. Elke stap wordt meteen bewaard; nooit een stap dubbel.
export async function boekMutatie(env, rij, wie) {
  const c = await vivaConfig(env);
  const mis = ontbreekt(env, c);
  if (mis.length) return { ok: false, fout: "Instellingen onvolledig: " + mis.join(", ") };
  if (!["nieuw", "fout"].includes(rij.status)) return { ok: false, fout: "Status is " + rij.status };
  let pm = {}; try { pm = JSON.parse(rij.pm || "{}"); } catch {}
  const datum = dagBrussel(rij.datum);
  const bewaarPm = () => zet(env, rij, { pm: JSON.stringify(pm) });
  const mislukt = async (r, stap) => {
    const status = r.onzeker ? "controle" : "fout";
    const tekst = r.onzeker ? `${stap}: uitkomst onzeker. Kijk in Penningmeester of dit al bestaat voor je opnieuw boekt.` : `${stap}: ${r.fout}`;
    await zet(env, rij, { status, fout: tekst, pogingen: (rij.pogingen || 0) + 1 });
    await log(env, rij.id, wie, tekst);
    return { ok: false, fout: tekst };
  };

  if (rij.soort === "betaling") {
    if (!pm.nagekeken) {
      const tr = await vivaBetaling(env, rij.transactie).catch((e) => ({ fout: String(e?.message || e) }));
      if (tr?.fout) return mislukt({ fout: tr.fout }, "Viva nakijken");
      if (!tr || tr.statusId !== "F" || tr.bedrag_cent !== rij.bedrag_cent) {
        const t = !tr ? "Transactie niet gevonden bij Viva." : `Viva zegt status ${tr.statusId}, bedrag ${eur(tr.bedrag_cent)}.`;
        await zet(env, rij, { status: "controle", fout: t }); await log(env, rij.id, wie, "Niet geboekt: " + t);
        return { ok: false, fout: t };
      }
      pm.nagekeken = true; await bewaarPm();
    }
    const k = await kanaal(env, rij);
    if (k.nummer && rij.nummer !== k.nummer) await zet(env, rij, { nummer: k.nummer });
    const test = /\(test\)/i.test(rij.omschrijving || "");
    const cat = test ? c.cat_gift : k.kanaal === "webshop" ? c.cat_webshop : k.kanaal === "inschrijving" ? c.cat_inschrijving : c.cat_terminal;
    const omschr = test ? `Testbetaling Pieter (gift, niet teruggevraagd)${k.nummer ? " " + k.nummer : ""} · ${rij.transactie.slice(0, 8)}` : `Viva ${k.kanaal}${k.nummer ? " " + k.nummer : ""}${k.activiteit ? " (" + k.activiteit + ")" : ""}${rij.terminal ? " terminal " + rij.terminal : ""} · ${rij.transactie.slice(0, 8)}`;
    if (!pm.sale_id) {
      const r = await pmVraag(env, "sales.json", { client: { type_id: 0, name: c.klant_naam },
        sale: { date: datum, ["amount_at_" + (c.btw || "0")]: bedragTekst(rij.bedrag_cent), sales_category_id: cat || undefined, description: omschr } });
      if (!r.ok) return mislukt(r, "Verkoop aanmaken");
      pm.sale_id = idUit(r.data, "sale");
      if (!pm.sale_id) { pm.sale_onbekend = true; await bewaarPm(); return mislukt({ onzeker: true }, "Verkoop aanmaken (geen id in antwoord)"); }
      await bewaarPm(); await log(env, rij.id, wie, `Verkoop aangemaakt in Penningmeester (id ${pm.sale_id})`);
    }
    if (!pm.ft_id) {
      const r = await pmVraag(env, "financial_transactions.json", { financial_transaction: { sale_id: pm.sale_id, date: datum, storage_id: c.viva_id, amount: bedragTekst(rij.bedrag_cent) } });
      if (!r.ok) return mislukt(r, "Betaling koppelen");
      pm.ft_id = idUit(r.data, "financial_transaction") || "ok"; await bewaarPm();
      await log(env, rij.id, wie, "Betaling op de Viva-rekening gezet");
    }
  } else if (rij.soort === "kost") {
    // Alleen kosten van een betaling die we kennen (beschermt tegen valse meldingen).
    const ouder = await env.SHOP_DB.prepare("SELECT id FROM viva_mutaties WHERE id = ?").bind("b:" + rij.transactie).first();
    if (!ouder) {
      const oud = Date.now() - new Date(rij.ontvangen).getTime() > 2 * 86400_000;
      if (oud) { const t = "Geen bijhorende betaling gevonden."; await zet(env, rij, { status: "controle", fout: t }); await log(env, rij.id, wie, t); }
      return { ok: false, fout: "Wacht op de bijhorende betaling." };
    }
    if (Math.abs(rij.bedrag_cent) > 2000) { const t = "Kost hoger dan € 20: manueel nakijken."; await zet(env, rij, { status: "controle", fout: t }); await log(env, rij.id, wie, t); return { ok: false, fout: t }; }
    if (!pm.purchase_id) {
      const r = await pmVraag(env, "purchases.json", { supplier: { type_id: c.leverancier_type ?? "0", name: c.leverancier_naam },
        purchase: { date: datum, amount_at_0: bedragTekst(rij.bedrag_cent), cost_category_id: c.kost_cat, description: `Viva-commissie · ${rij.transactie.slice(0, 8)}` } });
      if (!r.ok) return mislukt(r, "Kost aanmaken");
      pm.purchase_id = idUit(r.data, "purchase");
      if (!pm.purchase_id) { await bewaarPm(); return mislukt({ onzeker: true }, "Kost aanmaken (geen id in antwoord)"); }
      await bewaarPm(); await log(env, rij.id, wie, `Kost aangemaakt in Penningmeester (id ${pm.purchase_id})`);
    }
    if (!pm.ft_id) {
      const r = await pmVraag(env, "financial_transactions.json", { financial_transaction: { purchase_id: pm.purchase_id, date: datum, storage_id: c.viva_id, amount: bedragTekst(rij.bedrag_cent) } });
      if (!r.ok) return mislukt(r, "Kost betalen");
      pm.ft_id = idUit(r.data, "financial_transaction") || "ok"; await bewaarPm();
      await log(env, rij.id, wie, "Kost betaald vanaf de Viva-rekening");
    }
  } else if (rij.soort === "overschrijving") {
    const iban = (c.kbc_iban || "").replace(/\s/g, "").toUpperCase();
    if (!rij.iban || rij.iban.toUpperCase() !== iban) {
      const t = "Overschrijving naar een andere rekening dan KBC: manueel nakijken.";
      await zet(env, rij, { status: "controle", fout: t }); await log(env, rij.id, wie, t); return { ok: false, fout: t };
    }
    if (!pm.transfer_id) {
      const r = await pmVraag(env, "transfers.json", { transfer: { date: datum, amount: bedragTekst(rij.bedrag_cent), source_id: c.viva_id, destination_id: c.kbc_id, description: "Viva naar KBC" } });
      if (!r.ok) return mislukt(r, "Overboeking aanmaken");
      pm.transfer_id = idUit(r.data, "transfer") || "ok"; await bewaarPm();
      await log(env, rij.id, wie, "Overboeking Viva → KBC aangemaakt");
    }
  } else {
    return { ok: false, fout: "Deze soort wordt niet automatisch geboekt." };
  }
  await zet(env, rij, { status: "geboekt", fout: null });
  await log(env, rij.id, wie, "Geboekt");
  return { ok: true };
}

// Cron (elk kwartier): in modus "automatisch" de openstaande mutaties boeken, oudste eerst.
export async function vivaCron(env) {
  if (!env.SHOP_DB) return;
  await vivaTabellen(env);
  const c = await vivaConfig(env);
  if (c.modus !== "automatisch" || ontbreekt(env, c).length) return;
  const { results = [] } = await env.SHOP_DB.prepare("SELECT * FROM viva_mutaties WHERE status = 'nieuw' AND soort IN ('betaling','kost','overschrijving') ORDER BY datum LIMIT 20").all();
  // Betalingen eerst, zodat kosten hun betaling vinden.
  results.sort((a, b) => (a.soort === "betaling" ? 0 : 1) - (b.soort === "betaling" ? 0 : 1));
  for (const rij of results) await boekMutatie(env, rij, "automatisch").catch((e) => log(env, rij.id, "automatisch", "Fout: " + String(e?.message || e)));
}

/* ---------------- beheer: /beheer/viva ---------------- */

const KAN_BOEKEN = (rol) => rol === "admin" || rol === "financien";
const ROLNAAM = { financien: "Financiën (zien en boeken)", bestuur: "Bestuur (alleen zien)" };

function badge(s) { const [t, k] = STATUS[s] || [s, ""]; return `<span class="badge ${k}">${esc(t)}</span>`; }

async function overzicht(env, url, w) {
  const c = await vivaConfig(env);
  const mis = ontbreekt(env, c);
  const tab = ["todo", "geboekt", "alles", "info"].includes(url.searchParams.get("tab")) ? url.searchParams.get("tab") : "todo";
  const waar = { todo: "status IN ('nieuw','controle','fout')", geboekt: "status = 'geboekt'", alles: "soort != 'info'", info: "soort = 'info'" }[tab];
  const { results: rijen = [] } = await env.SHOP_DB.prepare(`SELECT * FROM viva_mutaties WHERE ${waar} ORDER BY datum DESC LIMIT 300`).all();
  const maand = dagBrussel().slice(0, 7);
  const maandNaam = new Date().toLocaleDateString("nl-BE", { timeZone: "Europe/Brussels", month: "long" });
  const som = await env.SHOP_DB.prepare(`SELECT
      SUM(CASE WHEN soort='betaling' AND substr(datum,1,7)=? THEN bedrag_cent ELSE 0 END) ontv,
      SUM(CASE WHEN soort='kost' AND substr(datum,1,7)=? THEN bedrag_cent ELSE 0 END) kost,
      SUM(CASE WHEN soort='overschrijving' AND substr(datum,1,7)=? THEN bedrag_cent ELSE 0 END) kbc,
      SUM(CASE WHEN status IN ('controle','fout') THEN 1 ELSE 0 END) let,
      SUM(CASE WHEN status='nieuw' THEN 1 ELSE 0 END) open,
      SUM(CASE WHEN soort IN ('betaling','kost','overschrijving','terugbetaling') THEN bedrag_cent ELSE 0 END) saldo,
      MIN(datum) eerste
    FROM viva_mutaties`).bind(maand, maand, maand).first();

  const alarm = [];
  if (mis.length) alarm.push(`<b>Boeken kan nog niet.</b> Ontbreekt: ${esc(mis.join(", "))}.${w.rol === "admin" ? ` <a href="/beheer/viva/instellingen">Naar instellingen</a>` : ""}`);
  if (c.modus === "uit") alarm.push("<b>Modus uit</b>: meldingen worden bewaard, er wordt niets geboekt.");
  const modusTekst = { uit: "Uit (alleen bewaren)", voorstel: "Voorstel (boeken met de knop)", automatisch: "Automatisch (elk kwartier)" }[c.modus];

  const lijnen = rijen.map((r) => {
    const acties = KAN_BOEKEN(w.rol) ? [
      ["nieuw", "fout"].includes(r.status) && ["betaling", "kost", "overschrijving"].includes(r.soort) ? `<button name="actie" value="boek">Boek</button>` : "",
      ["nieuw", "controle", "fout"].includes(r.status) ? `<button name="actie" value="overslaan" class="knop licht" onclick="return confirm('Overslaan: deze mutatie wordt niet geboekt. Doorgaan?')">Overslaan</button>` : "",
      ["controle", "overgeslagen"].includes(r.status) && r.soort !== "terugbetaling" ? `<button name="actie" value="terug" class="knop licht">Opnieuw boeken</button>` : "",
    ].filter(Boolean).join(" ") : "";
    return `<tr><td>${toon(r.datum)}</td><td class="mob">${esc(SOORTEN[r.soort] || r.soort)}</td>
      <td><a href="/beheer/viva/m/${encodeURIComponent(r.id)}">${esc(r.omschrijving || (r.terminal ? "Kaartlezer " + r.terminal : SOORTEN[r.soort] || "Details"))}</a><small class="vv-soort"><br>${esc(SOORTEN[r.soort] || r.soort)}</small>${r.nummer ? `<br><small>${esc(r.nummer)}</small>` : ""}${r.fout ? `<br><small style="color:#791f1f">${esc(r.fout)}</small>` : ""}</td>
      <td style="white-space:nowrap;${r.bedrag_cent < 0 ? "color:#791f1f" : ""}">${eur(r.bedrag_cent)}</td><td>${badge(r.status)}</td>
      <td>${acties ? `<form method="post" action="/beheer/viva/actie" style="display:flex;gap:6px;flex-wrap:wrap"><input type="hidden" name="id" value="${esc(r.id)}">${acties}</form>` : ""}</td></tr>`;
  }).join("");

  const tabs = [["todo", "Te doen"], ["geboekt", "Geboekt"], ["alles", "Alles"], ["info", "Info"]]
    .map(([k, l]) => `<a href="/beheer/viva?tab=${k}" class="${k === tab ? "aan" : ""}">${l}</a>`).join("");

  return pagina("Viva → Penningmeester", `<!--aan:viva-->
${alarm.map((a) => `<div class="kaart" style="border-left:4px solid #c9a227">${a}</div>`).join("")}
<div class="tegels">
  <div class="tegel"><small>Ontvangen via Viva in ${esc(maandNaam)}</small><b>${eur(som?.ontv)}</b></div>
  <div class="tegel"><small>Viva-kosten in ${esc(maandNaam)}</small><b>${eur(som?.kost)}</b></div>
  <div class="tegel"><small>Naar KBC in ${esc(maandNaam)}</small><b>${eur(som?.kbc)}</b></div>
  <div class="tegel ${som?.let ? "let" : "ok"}"><small>Te controleren</small><b>${som?.let || 0}</b><span>${som?.open || 0} nog te boeken</span></div>
</div>
<p style="color:var(--m);margin-top:-8px">Modus: <b>${esc(modusTekst)}</b>. Saldo volgens deze lijst: <b>${eur(som?.saldo)}</b>${som?.eerste ? ` (sinds ${esc(toon(som.eerste))}; wat daarvoor gebeurde staat hier niet)` : ""}.</p>
<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between">
<nav class="tabs">${tabs}</nav>
<div style="display:flex;gap:8px;flex-wrap:wrap">
${KAN_BOEKEN(w.rol) && !mis.length && c.modus !== "uit" ? `<form method="post" action="/beheer/viva/actie"><button name="actie" value="alles" onclick="return confirm('Alle mutaties met status Te boeken nu in Penningmeester zetten?')">Boek alles wat klaarstaat</button></form>` : ""}
<a class="knop licht" href="/beheer/viva/log.csv">Logboek downloaden</a>
${w.rol === "admin" ? `<a class="knop licht" href="/beheer/viva/instellingen">Instellingen</a>` : ""}
</div></div>
<style>.vv-tabel{overflow-x:auto}.vv-soort{display:none}@media(max-width:700px){.vv-soort{display:inline;color:var(--m)}.vv-tabel td,.vv-tabel th{padding:8px 6px;font-size:14px}.vv-tabel button{padding:6px 10px;font-size:13px}}</style>
${rijen.length ? `<div class="vv-tabel"><table><thead><tr><th>Datum</th><th class="mob">Soort</th><th>Omschrijving</th><th>Bedrag</th><th>Status</th><th></th></tr></thead><tbody>${lijnen}</tbody></table></div>` : `<div class="leeg kaart">Niets in deze lijst.</div>`}`, w.email, w.rol);
}

async function detail(env, id, w) {
  const r = await env.SHOP_DB.prepare("SELECT * FROM viva_mutaties WHERE id = ?").bind(id).first();
  if (!r) return html("Niet gevonden.", 404);
  const { results: l = [] } = await env.SHOP_DB.prepare("SELECT * FROM viva_log WHERE mutatie = ? ORDER BY id").bind(id).all();
  let pm = {}; try { pm = JSON.parse(r.pm || "{}"); } catch {}
  return pagina(SOORTEN[r.soort] + " " + eur(r.bedrag_cent), `<!--aan:viva--><p><a href="/beheer/viva">← Terug</a></p>
<div class="kaart"><dl>
<dt>Status</dt><dd>${badge(r.status)}${r.fout ? ` ${esc(r.fout)}` : ""}</dd>
<dt>Datum</dt><dd>${toon(r.datum)}</dd><dt>Bedrag</dt><dd>${eur(r.bedrag_cent)}</dd>
<dt>Viva-event</dt><dd>${r.event}</dd><dt>Viva-transactie</dt><dd>${esc(r.transactie || "–")}</dd>
<dt>Bron / terminal</dt><dd>${esc(r.bron || "–")} / ${esc(r.terminal || "–")}</dd>
${r.nummer ? `<dt>Ons nummer</dt><dd>${w.rol === "admin" ? `<a href="/beheer/r/${esc(r.nummer)}">${esc(r.nummer)}</a>` : esc(r.nummer)}</dd>` : ""}
<dt>Penningmeester</dt><dd>${Object.keys(pm).length ? esc(Object.entries(pm).map(([k, v]) => `${k}: ${v}`).join(" · ")) : "nog niets"}</dd>
</dl></div>
<div class="kaart"><h2>Logboek</h2>${l.length ? `<table><tbody>${l.map((x) => `<tr><td style="white-space:nowrap">${toon(x.tijd)}</td><td>${esc(x.wie)}</td><td>${esc(x.tekst)}</td></tr>`).join("")}</tbody></table>` : "<p>Leeg.</p>"}</div>`, w.email, w.rol);
}

async function logCsv(env) {
  const { results = [] } = await env.SHOP_DB.prepare(`SELECT l.tijd, l.wie, l.tekst, m.id, m.soort, m.datum, m.bedrag_cent, m.status, m.nummer
    FROM viva_log l LEFT JOIN viva_mutaties m ON m.id = l.mutatie ORDER BY l.id DESC LIMIT 20000`).all();
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const regels = [["tijd", "wie", "wat", "mutatie", "soort", "datum mutatie", "bedrag", "status nu", "ons nummer"].join(";"),
    ...results.map((r) => [toon(r.tijd), r.wie, r.tekst, r.id, SOORTEN[r.soort] || r.soort, toon(r.datum), (Number(r.bedrag_cent || 0) / 100).toFixed(2).replace(".", ","), r.status, r.nummer].map(q).join(";"))];
  return new Response("﻿" + regels.join("\r\n"), { headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store",
    "content-disposition": `attachment; filename="viva-penningmeester-logboek-${dagBrussel()}.csv"` } });
}

async function instellingenPagina(env, w, melding = "") {
  const c = await vivaConfig(env);
  let rek = [], vcat = [], kcat = [], wie = "";
  if (env.PENNINGMEESTER_TOKEN) {
    const [a, b, d, t] = await Promise.all([pmVraag(env, "money_accounts.json"), pmVraag(env, "sales_categories.json"), pmVraag(env, "cost_categories.json"), pmVraag(env, "api_tokens.json")]);
    rek = lijstUit(a.data, "money_accounts"); vcat = lijstUit(b.data, "sales_categories"); kcat = lijstUit(d.data, "cost_categories");
    wie = t.ok ? `Verbonden met Penningmeester${t.data?.email || t.data?.[0]?.email ? " als " + esc(t.data?.email || t.data?.[0]?.email) : ""}.` : `Verbinding mislukt: ${esc(t.fout || "")}`;
  }
  const label = (o) => o.name || o.description || o.title || o.label || ("#" + o.id);
  const kies = (naam, lijst, waarde, leeg = "— kies —") => lijst.length
    ? `<select name="${naam}"><option value="">${leeg}</option>${lijst.map((o) => `<option value="${esc(o.id)}" ${String(o.id) === String(waarde) ? "selected" : ""}>${esc(label(o))}</option>`).join("")}</select>`
    : `<input name="${naam}" value="${esc(waarde)}" placeholder="id">`;
  const { results: rollen = [] } = await env.SHOP_DB.prepare("SELECT * FROM beheer_rollen ORDER BY rol, email").all();
  return pagina("Viva → Penningmeester: instellingen", `<!--aan:viva--><p><a href="/beheer/viva">← Terug</a></p>
${melding ? `<div class="kaart" style="border-left:4px solid var(--g)">${esc(melding)}</div>` : ""}
<form method="post" action="/beheer/viva/instellingen">
<div class="kaart"><h2>Werking</h2>
${["uit", "voorstel", "automatisch"].map((m) => `<label style="display:block;margin:4px 0"><input type="radio" name="modus" value="${m}" ${c.modus === m ? "checked" : ""}> ${{ uit: "<b>Uit</b>: alleen bewaren, niets boeken", voorstel: "<b>Voorstel</b>: boeken met de knop in de lijst", automatisch: "<b>Automatisch</b>: elk kwartier alles boeken wat klaarstaat" }[m]}</label>`).join("")}
</div>
<div class="kaart"><h2>Penningmeester</h2>
<p>${env.PENNINGMEESTER_TOKEN ? wie : "Nog geen sleutel. Zet <b>PENNINGMEESTER_TOKEN</b> als Secret bij de Worker roverandco-be-site in Cloudflare."}</p>
<dl>
<dt>Viva-rekening</dt><dd>${kies("viva_id", rek, c.viva_id)}</dd>
<dt>KBC-rekening</dt><dd>${kies("kbc_id", rek, c.kbc_id)}</dd>
<dt>IBAN van KBC</dt><dd><input name="kbc_iban" value="${esc(c.kbc_iban)}" placeholder="BE.." style="width:260px"><br><small>Alleen overschrijvingen naar dit nummer worden als "Viva → KBC" geboekt.</small></dd>
<dt>Categorie webshop</dt><dd>${kies("cat_webshop", vcat, c.cat_webshop, "— geen —")}</dd>
<dt>Categorie inschrijvingen</dt><dd>${kies("cat_inschrijving", vcat, c.cat_inschrijving, "— geen —")}</dd>
<dt>Categorie kaartlezer</dt><dd>${kies("cat_terminal", vcat, c.cat_terminal, "— geen —")}</dd>
<dt>Kostencategorie Viva</dt><dd>${kies("kost_cat", kcat, c.kost_cat)}</dd>
<dt>Naam klant op verkopen</dt><dd><input name="klant_naam" value="${esc(c.klant_naam)}"></dd>
<dt>Leverancier kosten</dt><dd><input name="leverancier_naam" value="${esc(c.leverancier_naam)}"> <select name="leverancier_type">${[["0", "Particulier / zonder btw-nummer"], ["1", "Belgisch bedrijf"], ["2", "Bedrijf in ander EU-land"], ["3", "Buiten de EU"]].map(([v, l]) => `<option value="${v}" ${String(c.leverancier_type) === v ? "selected" : ""}>${l}</option>`).join("")}</select></dd>
<dt>Btw op verkopen</dt><dd><select name="btw">${["0", "6", "12", "21"].map((v) => `<option value="${v}" ${String(c.btw) === v ? "selected" : ""}>${v} %</option>`).join("")}</select></dd>
</dl></div>
<button>Bewaren</button></form>
<div class="kaart" style="margin-top:16px"><h2>Wie mag dit zien</h2>
<p>Beheerders zien alles. Andere mensen krijgen hier een rol en loggen in op /beheer met een code per mail. Ze zien dan alleen deze pagina.</p>
${rollen.length ? `<table><tbody>${rollen.map((r) => `<tr><td>${esc(r.email)}</td><td>${esc(ROLNAAM[r.rol] || r.rol)}</td><td><form method="post" action="/beheer/viva/rol"><input type="hidden" name="email" value="${esc(r.email)}"><button name="actie" value="weg" class="knop licht" onclick="return confirm('Toegang weghalen?')">Weghalen</button></form></td></tr>`).join("")}</tbody></table>` : "<p>Nog niemand.</p>"}
<form method="post" action="/beheer/viva/rol" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
<input type="email" name="email" placeholder="naam@roverandco.be" required style="min-width:240px">
<select name="rol">${Object.entries(ROLNAAM).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>
<button name="actie" value="toevoegen">Toegang geven</button></form></div>`, w.email, w.rol);
}

export async function beheerViva(request, env, url, w) {
  const p = url.pathname;
  if (p !== "/beheer/viva" && !p.startsWith("/beheer/viva/")) return null;
  await vivaTabellen(env);
  if (p === "/beheer/viva") return overzicht(env, url, w);
  if (p === "/beheer/viva/log.csv") return logCsv(env);
  const m = p.match(/^\/beheer\/viva\/m\/(.+)$/);
  if (m) return detail(env, decodeURIComponent(m[1]), w);

  if (p === "/beheer/viva/actie" && request.method === "POST") {
    if (!KAN_BOEKEN(w.rol)) return html("Je mag alleen kijken.", 403);
    const f = await request.formData();
    const actie = String(f.get("actie") || "");
    if (actie === "alles") {
      const { results = [] } = await env.SHOP_DB.prepare("SELECT * FROM viva_mutaties WHERE status = 'nieuw' AND soort IN ('betaling','kost','overschrijving') ORDER BY datum LIMIT 40").all();
      results.sort((a, b) => (a.soort === "betaling" ? 0 : 1) - (b.soort === "betaling" ? 0 : 1));
      for (const r of results) await boekMutatie(env, r, w.email).catch((e) => log(env, r.id, w.email, "Fout: " + String(e?.message || e)));
      return naar("/beheer/viva");
    }
    const rij = await env.SHOP_DB.prepare("SELECT * FROM viva_mutaties WHERE id = ?").bind(String(f.get("id") || "")).first();
    if (!rij) return naar("/beheer/viva");
    if (actie === "boek") {
      const c = await vivaConfig(env);
      if (c.modus === "uit") return naar("/beheer/viva");
      const r = await boekMutatie(env, rij, w.email).catch((e) => ({ ok: false, fout: String(e?.message || e) }));
      if (!r.ok) await log(env, rij.id, w.email, "Boeken mislukt: " + r.fout);
    } else if (actie === "overslaan" && ["nieuw", "controle", "fout"].includes(rij.status)) {
      await env.SHOP_DB.prepare("UPDATE viva_mutaties SET status = 'overgeslagen', bijgewerkt = ? WHERE id = ?").bind(nu(), rij.id).run();
      await log(env, rij.id, w.email, "Overgeslagen (niet boeken)");
    } else if (actie === "terug" && ["controle", "overgeslagen"].includes(rij.status) && rij.soort !== "terugbetaling") {
      await env.SHOP_DB.prepare("UPDATE viva_mutaties SET status = 'nieuw', fout = NULL, bijgewerkt = ? WHERE id = ?").bind(nu(), rij.id).run();
      await log(env, rij.id, w.email, "Terug op 'te boeken' gezet (eerst nagekeken in Penningmeester)");
    }
    return naar("/beheer/viva" + (url.searchParams.get("tab") ? "?tab=" + url.searchParams.get("tab") : ""));
  }

  if (w.rol !== "admin") return html("Alleen voor beheerders.", 403);
  if (p === "/beheer/viva/instellingen") {
    if (request.method !== "POST") return instellingenPagina(env, w);
    const f = await request.formData();
    const c = await vivaConfig(env);
    const s = (k, max = 80) => String(f.get(k) ?? c[k] ?? "").trim().slice(0, max);
    const nieuw = { ...c, modus: ["uit", "voorstel", "automatisch"].includes(f.get("modus")) ? f.get("modus") : c.modus,
      viva_id: s("viva_id", 20), kbc_id: s("kbc_id", 20), kbc_iban: s("kbc_iban", 40).replace(/\s/g, "").toUpperCase(),
      cat_webshop: s("cat_webshop", 20), cat_inschrijving: s("cat_inschrijving", 20), cat_terminal: s("cat_terminal", 20), kost_cat: s("kost_cat", 20),
      klant_naam: s("klant_naam") || STANDAARD.klant_naam, leverancier_naam: s("leverancier_naam") || STANDAARD.leverancier_naam,
      leverancier_type: ["0", "1", "2", "3"].includes(s("leverancier_type")) ? s("leverancier_type") : "0", btw: ["0", "6", "12", "21"].includes(s("btw")) ? s("btw") : "0" };
    await bewaarConfig(env, nieuw);
    await log(env, null, w.email, `Instellingen bewaard (modus ${nieuw.modus})`);
    return instellingenPagina(env, w, "Bewaard.");
  }
  if (p === "/beheer/viva/rol" && request.method === "POST") {
    const f = await request.formData();
    const email = String(f.get("email") || "").trim().toLowerCase().slice(0, 160);
    if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(email)) return instellingenPagina(env, w, "Ongeldig e-mailadres.");
    if (f.get("actie") === "weg") {
      await env.SHOP_DB.prepare("DELETE FROM beheer_rollen WHERE email = ?").bind(email).run();
      await env.SHOP_DB.prepare("DELETE FROM beheer_sessies WHERE email = ?").bind(email).run().catch(() => {});
      await log(env, null, w.email, `Toegang weggehaald: ${email}`);
      return instellingenPagina(env, w, `Toegang weggehaald voor ${email}.`);
    }
    const rol = ROLNAAM[f.get("rol")] ? String(f.get("rol")) : "bestuur";
    await env.SHOP_DB.prepare("INSERT INTO beheer_rollen (email, rol, door, aangemaakt) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET rol = excluded.rol, door = excluded.door")
      .bind(email, rol, w.email, nu()).run();
    await log(env, null, w.email, `Rol ${rol} gegeven aan ${email}`);
    return instellingenPagina(env, w, `${email} heeft nu de rol ${ROLNAAM[rol]}.`);
  }
  return html("Niet gevonden.", 404);
}
