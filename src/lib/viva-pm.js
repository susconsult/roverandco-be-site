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
      iban: String(e.Iban || "").replace(/\s/g, "").slice(0, 40), pm: e.Fee ? JSON.stringify({ fee_cent: Math.abs(cent(e.Fee)) }) : null };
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
  const r = await env.SHOP_DB.prepare(`INSERT OR IGNORE INTO viva_mutaties (id, event, soort, transactie, ordercode, bron, terminal, datum, bedrag_cent, omschrijving, iban, status, fout, pm, ontvangen, bijgewerkt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(m.id, m.event, m.soort, m.transactie, m.ordercode, m.bron, m.terminal, m.datum, m.bedrag_cent, m.omschrijving || null, m.iban || null, status, fout, m.pm || null, t, t).run();
  if (r.meta?.changes) await log(env, m.id, "viva", `Ontvangen: ${SOORTEN[m.soort]} ${eur(m.bedrag_cent)} (event ${m.event})`);
  return { bewaard: !!r.meta?.changes, id: m.id };
}

/* ---------------- Viva: betaling nakijken ---------------- */

const vivaApi = (env) => env.VIVA_OMGEVING === "demo" ? "https://demo-api.vivapayments.com" : "https://api.vivapayments.com";
async function vivaToken(env, scope) {
  const demo = env.VIVA_OMGEVING === "demo";
  const tk = await fetch(demo ? "https://demo-accounts.vivapayments.com/connect/token" : "https://accounts.vivapayments.com/connect/token", {
    method: "POST", headers: { authorization: "Basic " + btoa(`${env.VIVA_CLIENT_ID}:${env.VIVA_CLIENT_SECRET}`), "content-type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials" + (scope ? "&scope=" + encodeURIComponent(scope) : ""), signal: AbortSignal.timeout(15000),
  });
  const t = await tk.json().catch(() => null);
  if (!tk.ok || !t?.access_token) throw new Error(`Viva-token mislukt (${tk.status}${t?.error ? " " + String(t.error).slice(0, 40) : ""})`);
  return t.access_token;
}

async function vivaBetaling(env, id) {
  const token = await vivaToken(env);
  const r = await fetch(`${vivaApi(env)}/checkout/v2/transactions/${id}`,
    { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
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
// Penningmeester eist bij een aankoop een aankoopregel met kostentype, BTW-bedrag en aftrek (vzw zonder btw: 0%).
const aankoopRegel = (c, cent) => ({ amount_at_0: bedragTekst(cent), cost_type_id: c.kost_type || "6", cost_category_id: c.kost_cat,
  vat_amount: "0.00", amount_excl_vat: bedragTekst(cent), amount_incl_vat: bedragTekst(cent), deductable_percentage_vat: "0" });


async function zet(env, rij, velden) {
  const sets = Object.keys(velden).map((k) => `${k} = ?`).join(", ");
  await env.SHOP_DB.prepare(`UPDATE viva_mutaties SET ${sets}, bijgewerkt = ? WHERE id = ?`).bind(...Object.values(velden), nu(), rij.id).run();
  Object.assign(rij, velden);
}

// Welk kanaal: webshop, inschrijving of terminal (kaartlezer / andere bron).
async function kanaal(env, rij) {
  // Herstelde oude betalingen hebben alleen het begin van het Viva-nummer: dan zoeken we op dat begin.
  const kort = rij.transactie && rij.transactie.length < 36;
  const r = rij.transactie ? await env.SHOP_DB.prepare(kort ? "SELECT nummer, soort, activiteit, naam FROM registraties WHERE transactie LIKE ? || '%'" : "SELECT nummer, soort, activiteit, naam FROM registraties WHERE transactie = ?").bind(rij.transactie).first().catch(() => null) : null;
  if (r) return { kanaal: r.soort === "bestelling" ? "webshop" : "inschrijving", nummer: r.nummer, activiteit: r.activiteit, naam: (r.naam || "").trim().slice(0, 60) };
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
    const omschr = test ? `Testbetaling Pieter (gift, niet teruggevraagd)${k.nummer ? " " + k.nummer : ""} · ${rij.transactie.slice(0, 8)}` : `Viva ${k.kanaal}${k.nummer ? " " + k.nummer : ""}${k.activiteit ? " (" + k.activiteit + ")" : ""}${k.naam ? " – " + k.naam : ""}${rij.terminal ? " terminal " + rij.terminal : ""} · ${rij.transactie.slice(0, 8)}`;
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
    // Herstelde maandkosten (bron 'herstel') hebben geen bijhorende betaling.
    const ouder = (rij.bron === "herstel" || rij.bron === "wallet") ? true : await env.SHOP_DB.prepare("SELECT id FROM viva_mutaties WHERE id = ?").bind("b:" + rij.transactie).first();
    if (!ouder) {
      const oud = Date.now() - new Date(rij.ontvangen).getTime() > 2 * 86400_000;
      if (oud) { const t = "Geen bijhorende betaling gevonden."; await zet(env, rij, { status: "controle", fout: t }); await log(env, rij.id, wie, t); }
      return { ok: false, fout: "Wacht op de bijhorende betaling." };
    }
    if (Math.abs(rij.bedrag_cent) > 2000) { const t = "Kost hoger dan € 20: manueel nakijken."; await zet(env, rij, { status: "controle", fout: t }); await log(env, rij.id, wie, t); return { ok: false, fout: t }; }
    if (!pm.purchase_id) {
      const r = await pmVraag(env, "purchases.json", { supplier: { type_id: c.leverancier_type ?? "0", name: c.leverancier_naam },
        purchase: { date: datum, ...aankoopRegel(c, rij.bedrag_cent), description: (rij.bron === "herstel" || rij.bron === "wallet") ? (rij.omschrijving || "Viva-kosten") : `Viva-commissie · ${rij.transactie.slice(0, 8)}` } });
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
    // Kost van de overschrijving (Viva rekent per overschrijving naar IBAN een kost aan, bv. € 0,25).
    const fee = Number(pm.fee_cent || 0);
    if (fee > 0 && fee <= 500) {
      if (!pm.fee_purchase_id) {
        const r = await pmVraag(env, "purchases.json", { supplier: { type_id: c.leverancier_type ?? "0", name: c.leverancier_naam },
          purchase: { date: datum, ...aankoopRegel(c, fee), description: "Overboeking naar IBAN kosten" } });
        if (!r.ok) return mislukt(r, "Kost overschrijving aanmaken");
        pm.fee_purchase_id = idUit(r.data, "purchase");
        if (!pm.fee_purchase_id) { await bewaarPm(); return mislukt({ onzeker: true }, "Kost overschrijving (geen id in antwoord)"); }
        await bewaarPm(); await log(env, rij.id, wie, `Kost overschrijving ${eur(fee)} aangemaakt in Penningmeester (id ${pm.fee_purchase_id})`);
      }
      if (!pm.fee_ft_id) {
        const r = await pmVraag(env, "financial_transactions.json", { financial_transaction: { purchase_id: pm.fee_purchase_id, date: datum, storage_id: c.viva_id, amount: bedragTekst(fee) } });
        if (!r.ok) return mislukt(r, "Kost overschrijving betalen");
        pm.fee_ft_id = idUit(r.data, "financial_transaction") || "ok"; await bewaarPm();
        await log(env, rij.id, wie, "Kost overschrijving betaald vanaf de Viva-rekening");
      }
    } else if (fee > 500) await log(env, rij.id, wie, `Kost overschrijving ${eur(fee)} lijkt te hoog: niet geboekt, manueel nakijken`);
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
  await walletCron(env).catch((e) => log(env, null, "dagelijks", "Viva-rekening: " + String(e?.message || e)));
  const c = await vivaConfig(env);
  if (c.modus !== "automatisch" || ontbreekt(env, c).length) return;
  const { results = [] } = await env.SHOP_DB.prepare("SELECT * FROM viva_mutaties WHERE (status = 'nieuw' OR (status = 'fout' AND fout LIKE '%429%')) AND soort IN ('betaling','kost','overschrijving') ORDER BY datum LIMIT 8").all();
  // Betalingen eerst, zodat kosten hun betaling vinden. Rustig na elkaar: Penningmeester weigert te veel verzoeken kort na elkaar (429)
  // en een Worker mag maar een beperkt aantal verzoeken per keer doen. De rest volgt het volgende kwartier.
  results.sort((a, b) => (a.soort === "betaling" ? 0 : 1) - (b.soort === "betaling" ? 0 : 1));
  for (const [i, rij] of results.entries()) {
    if (i) await new Promise((r) => setTimeout(r, 8000));
    const r = await boekMutatie(env, rij, "automatisch").catch((e) => { log(env, rij.id, "automatisch", "Fout: " + String(e?.message || e)); return { ok: false, fout: "" }; });
    if (!r.ok && /429/.test(r.fout || "")) break;
  }
}

/* ---------------- Viva-rekening: kosten zonder melding + saldocontrole ---------------- */
// Viva stuurt geen webhook voor de maandelijkse factureringskosten (Extra User/Terminal Fee, In-Person Zero).
// Daarom kijkt de koppeling elke ochtend de lijnen van de Viva-rekening na (Account API) en vergelijkt het saldo.
// Eerste versie = proefmodus: ze bewaart en logt alles wat ze ziet, maar boekt pas lijnen van de soorten die in
// de instellingen bij "Soorten factureringskosten" staan (type:subtype, bv. "6:30"). Zo zien we eerst wat Viva stuurt.

let walletKlaar = false;
async function walletTabel(env) {
  if (walletKlaar) return;
  await env.SHOP_DB.prepare(`CREATE TABLE IF NOT EXISTS viva_wallet (id TEXT PRIMARY KEY, datum TEXT NOT NULL, type_id TEXT, subtype_id TEXT,
    bedrag_cent INTEGER NOT NULL, saldo_cent INTEGER, info TEXT, gezien TEXT NOT NULL)`).run();
  walletKlaar = true;
}
const waarde = (o, ...k) => { for (const x of k) { if (o && o[x] != null) return o[x]; const y = x[0].toUpperCase() + x.slice(1); if (o && o[y] != null) return o[y]; } return null; };

async function walletLijnen(env, token, van) {
  const body = JSON.stringify({ DateFrom: van, DateTo: new Date().toISOString() });
  const lijnen = [];
  for (let page = 1; page <= 4; page++) {
    const r = await fetch(`${vivaApi(env)}/dataservices/v1/accounttransactions/Search?PageSize=500&Page=${page}&OrderBy=Descending`,
      { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" }, body, signal: AbortSignal.timeout(20000) });
    const t = await r.text();
    if (!r.ok) throw new Error(`Viva-rekening opvragen mislukt (${r.status}) ${t.replace(/\s+/g, " ").slice(0, 160)}`);
    let d = null; try { d = JSON.parse(t); } catch {}
    const data = waarde(d, "data") || [];
    lijnen.push(...data);
    const pages = Number(waarde(d, "totalPages") || 1);
    if (page >= pages || !data.length) break;
  }
  return lijnen;
}

export async function walletControle(env, wie = "systeem") {
  await vivaTabellen(env); await walletTabel(env);
  const c = await vivaConfig(env);
  const status = { tijd: nu(), ok: false };
  const bewaar = () => env.SHOP_DB.prepare("INSERT INTO instellingen (sleutel, waarde) VALUES ('viva_wallet_status', ?) ON CONFLICT(sleutel) DO UPDATE SET waarde = excluded.waarde").bind(JSON.stringify(status)).run();
  try {
    let token;
    try { token = await vivaToken(env, "urn:viva:payments:biservices:publicapi"); }
    catch { token = await vivaToken(env); }
    // 1. Saldo bij Viva
    const rw = await fetch(`${vivaApi(env)}/walletaccounts/v1/wallets`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, signal: AbortSignal.timeout(15000) });
    const wt = await rw.text();
    if (!rw.ok) throw new Error(`Viva-saldo opvragen mislukt (${rw.status}) ${wt.replace(/\s+/g, " ").slice(0, 160)}`);
    let wallets = []; try { wallets = JSON.parse(wt); } catch {}
    if (!Array.isArray(wallets)) wallets = waarde(wallets, "data") || [];
    const hoofd = wallets.find((x) => waarde(x, "isPrimary")) || wallets[0];
    status.viva_cent = cent(waarde(hoofd, "available") ?? waarde(hoofd, "amount"));
    status.wallet = String(waarde(hoofd, "walletId") ?? "");
    // 2. Lijnen van de laatste 40 dagen
    const van = new Date(Date.now() - 40 * 86400_000).toISOString();
    const lijnen = await walletLijnen(env, token, van);
    let nieuw = 0; const soorten = {};
    for (const l of lijnen) {
      const id = String(waarde(l, "accountTransactionId") || "").slice(0, 60);
      if (!id) continue;
      const tsub = `${waarde(l, "typeId") ?? "?"}:${waarde(l, "subTypeId") ?? "?"}`;
      const bedrag = cent(waarde(l, "amount"));
      soorten[tsub] = soorten[tsub] || { n: 0, cent: 0 }; soorten[tsub].n++; soorten[tsub].cent += bedrag;
      const info = JSON.stringify({ omschrijving: String(waarde(l, "description", "merchantTrns", "notes") || "").slice(0, 120), valuta: waarde(l, "valueDate") });
      const r = await env.SHOP_DB.prepare("INSERT OR IGNORE INTO viva_wallet (id, datum, type_id, subtype_id, bedrag_cent, saldo_cent, info, gezien) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, String(waarde(l, "created") || nu()), String(waarde(l, "typeId") ?? ""), String(waarde(l, "subTypeId") ?? ""), bedrag, cent(waarde(l, "targetAvailable")), info, nu()).run();
      if (r.meta?.changes) nieuw++;
    }
    status.lijnen = lijnen.length; status.soorten = soorten;
    await log(env, null, wie, `Viva-rekening nagekeken: saldo ${eur(status.viva_cent)}, ${lijnen.length} lijnen (40 dagen), ${nieuw} nieuw. Soorten (type:subtype aantal som): ${Object.entries(soorten).map(([k, v]) => `${k} ${v.n}× ${eur(v.cent)}`).join(" · ") || "geen"}`);
    // 3. Factureringskosten boeken (alleen de soorten uit de instellingen)
    const kostSoorten = String(c.wallet_kost_types || "").split(/[,\s]+/).filter(Boolean);
    if (kostSoorten.length) {
      const { results: kosten = [] } = await env.SHOP_DB.prepare(`SELECT * FROM viva_wallet WHERE bedrag_cent < 0 AND (type_id || ':' || subtype_id) IN (${kostSoorten.map(() => "?").join(",")})`).bind(...kostSoorten).all();
      for (const k of kosten) {
        if (k.datum < (c.wallet_vanaf || "2026-12-09")) continue; // oudere kosten staan al (manueel) in Penningmeester
        let om = ""; try { om = JSON.parse(k.info || "{}").omschrijving || ""; } catch {}
        const t = nu();
        const r = await env.SHOP_DB.prepare(`INSERT OR IGNORE INTO viva_mutaties (id, event, soort, transactie, bron, datum, bedrag_cent, omschrijving, status, ontvangen, bijgewerkt)
          VALUES (?, 0, 'kost', ?, 'wallet', ?, ?, ?, 'nieuw', ?, ?)`).bind("f:" + k.id, k.id, k.datum, k.bedrag_cent, ("Viva " + (om || "factureringskosten")).slice(0, 80), t, t).run();
        if (r.meta?.changes) await log(env, "f:" + k.id, wie, `Ontvangen: factureringskosten ${eur(k.bedrag_cent)} (Viva-rekening, ${k.type_id}:${k.subtype_id})`);
      }
    }
    // 4. Saldo in Penningmeester vergelijken (als Penningmeester het saldo meegeeft)
    if (env.PENNINGMEESTER_TOKEN && c.viva_id) {
      const a = await pmVraag(env, "money_accounts.json");
      const rek = lijstUit(a.data, "money_accounts").find((x) => String(x.id) === String(c.viva_id));
      const s = rek ? waarde(rek, "balance", "saldo", "current_balance", "amount") : null;
      if (s != null) {
        status.pm_cent = cent(s); status.verschil_cent = status.viva_cent - status.pm_cent;
        await log(env, null, wie, status.verschil_cent ? `VERSCHIL Viva ${eur(status.viva_cent)} ↔ Penningmeester ${eur(status.pm_cent)}: ${eur(status.verschil_cent)}` : `Saldo klopt: Viva = Penningmeester = ${eur(status.viva_cent)}`);
      } else {
        status.pm_velden = rek ? Object.keys(rek).slice(0, 20).join(",") : "rekening niet gevonden";
        await log(env, null, wie, `Saldo in Penningmeester niet beschikbaar via de API (velden: ${status.pm_velden})`);
      }
    }
    status.ok = true;
  } catch (e) {
    status.fout = String(e?.message || e).slice(0, 300);
    await log(env, null, wie, "Viva-rekening nakijken mislukt: " + status.fout);
  }
  await bewaar();
  return status;
}

// Eén keer per dag, vanaf 06:00 (Brussel).
export async function walletCron(env) {
  if (!env.SHOP_DB) return;
  const uur = Number(new Date().toLocaleString("en-GB", { timeZone: "Europe/Brussels", hour: "2-digit", hour12: false }));
  if (uur < 6) return;
  const dag = dagBrussel();
  const r = await env.SHOP_DB.prepare("SELECT waarde FROM instellingen WHERE sleutel = 'viva_wallet_dag'").first().catch(() => null);
  if (r?.waarde === dag) return;
  await env.SHOP_DB.prepare("INSERT INTO instellingen (sleutel, waarde) VALUES ('viva_wallet_dag', ?) ON CONFLICT(sleutel) DO UPDATE SET waarde = excluded.waarde").bind(dag).run();
  await walletControle(env, "dagelijks");
}

/* ---------------- beheer: /beheer/viva ---------------- */

const KAN_BOEKEN = (rol) => rol === "admin" || rol === "financien";
const ROLNAAM = { financien: "Financiën (zien en boeken)", bestuur: "Bestuur (alleen zien)", verkoop: "Verkoop (bestellingen en inschrijvingen bekijken)" };

function badge(s) { const [t, k] = STATUS[s] || [s, ""]; return `<span class="badge ${k}">${esc(t)}</span>`; }

// Logboek: droge lijst van wat de koppeling van Viva kreeg en wat ze in Penningmeester deed.
async function overzicht(env, url, w) {
  const c = await vivaConfig(env);
  const mis = ontbreekt(env, c);
  const van = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("van") || "") ? url.searchParams.get("van") : "";
  const tot = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("tot") || "") ? url.searchParams.get("tot") : "";
  const zoek = String(url.searchParams.get("q") || "").trim().slice(0, 60);
  const waar = [], args = [];
  if (van) { waar.push("COALESCE(m.datum, l.tijd) >= ?"); args.push(van); }
  if (tot) { waar.push("substr(COALESCE(m.datum, l.tijd), 1, 10) <= ?"); args.push(tot); }
  if (zoek) {
    const z = "%" + zoek.replace(/[%_]/g, "") + "%";
    waar.push("(l.tekst LIKE ? OR m.nummer LIKE ? OR m.transactie LIKE ? OR m.omschrijving LIKE ? OR printf('%.2f', m.bedrag_cent / 100.0) LIKE ? OR replace(printf('%.2f', m.bedrag_cent / 100.0), '.', ',') LIKE ?)");
    args.push(z, z, z, z, z, z);
  }
  const { results: rijen = [] } = await env.SHOP_DB.prepare(`SELECT l.tijd, l.wie, l.tekst, m.id, m.soort, m.datum, m.bedrag_cent, m.nummer, m.status
    FROM viva_log l LEFT JOIN viva_mutaties m ON m.id = l.mutatie ${waar.length ? "WHERE " + waar.join(" AND ") : ""} ORDER BY l.id DESC LIMIT 500`).bind(...args).all();

  const melding = [];
  const ws = await env.SHOP_DB.prepare("SELECT waarde FROM instellingen WHERE sleutel = 'viva_wallet_status'").first().catch(() => null);
  let wst = null; try { wst = JSON.parse(ws?.waarde || "null"); } catch {}
  if (wst?.verschil_cent) melding.push(`<b>Saldo klopt niet:</b> Viva ${eur(wst.viva_cent)}, Penningmeester ${eur(wst.pm_cent)} (verschil ${eur(wst.verschil_cent)}, nagekeken ${toon(wst.tijd)}).`);
  if (wst && !wst.ok) melding.push(`Viva-rekening nakijken mislukt (${toon(wst.tijd)}).`);
  if (mis.length) melding.push(`Boeken staat stil, er ontbreekt: ${esc(mis.join(", "))}.`);
  if (c.modus !== "automatisch") melding.push(`Modus: ${esc({ uit: "uit (alleen ontvangen, niets boeken)", voorstel: "voorstel (niet automatisch)" }[c.modus] || c.modus)}.`);

  const gezien = new Set(); // knop alleen bij de nieuwste regel van een mutatie
  const lijnen = rijen.map((r) => {
    const eerste = r.id && !gezien.has(r.id); if (r.id) gezien.add(r.id);
    const knop = KAN_BOEKEN(w.rol) && eerste && ["fout", "controle"].includes(r.status) && r.soort !== "terugbetaling"
      ? `<form method="post" action="/beheer/viva/actie" style="display:inline"><input type="hidden" name="id" value="${esc(r.id)}"><button name="actie" value="opnieuw" class="knop licht" style="padding:2px 8px;font-size:12px">Opnieuw proberen</button></form>` : "";
    return `<tr><td>${toon(r.tijd)}</td><td>${r.id ? `<a href="/beheer/viva/m/${encodeURIComponent(r.id)}">${esc(SOORTEN[r.soort] || r.soort)}</a>` : "–"}</td><td>${r.datum ? toon(r.datum) : ""}</td><td style="text-align:right;white-space:nowrap">${r.id ? eur(r.bedrag_cent) : ""}</td><td>${esc(r.nummer || "")}</td><td>${esc(r.tekst)} ${knop}</td></tr>`;
  }).join("");

  return pagina("Viva → Penningmeester: logboek", `<!--aan:viva-->
${melding.length ? `<p style="color:#791f1f">${melding.join(" ")}</p>` : ""}
<form method="get" action="/beheer/viva" style="display:flex;gap:8px;flex-wrap:wrap;align-items:end;margin-bottom:12px">
<label>Van<br><input type="date" name="van" value="${esc(van)}"></label>
<label>Tot<br><input type="date" name="tot" value="${esc(tot)}"></label>
<label>Zoeken<br><input type="search" name="q" value="${esc(zoek)}" placeholder="bedrag, bestelnummer, tekst"></label>
<button class="knop licht">Filter</button>${van || tot || zoek ? ` <a href="/beheer/viva">Wis filter</a>` : ""}
<span style="margin-left:auto;display:flex;gap:12px"><a href="/beheer/viva/log.csv">Logboek downloaden</a>${w.rol === "admin" ? `<a href="/beheer/viva/instellingen">Instellingen</a>` : ""}</span>
</form>
<style>@media(max-width:700px){.vlog thead{display:none}.vlog tr{display:block;padding:10px 4px;border-bottom:1px solid #e5e0d6}.vlog td{display:inline;padding:0 8px 0 0;border:0;font-size:14px}.vlog td:last-child{display:block;margin-top:4px}.vlog td:nth-child(3)::before{content:"betaling ";color:#777}}</style>
${rijen.length ? `<div style="overflow-x:auto"><table class="vlog" style="font-size:14px"><thead><tr><th>Tijd</th><th>Wat</th><th>Datum betaling</th><th>Bedrag</th><th>Ons nummer</th><th>Gebeurd</th></tr></thead><tbody>${lijnen}</tbody></table></div>${rijen.length === 500 ? "<p><small>Eerste 500 regels. Gebruik de filter of download het logboek.</small></p>" : ""}` : "<p>Geen regels.</p>"}`, w.email, w.rol);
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
<div class="kaart"><h2>Logboek</h2>${l.length ? `<table><tbody>${l.map((x) => `<tr><td style="white-space:nowrap">${toon(x.tijd)}</td><td>${esc(x.tekst)}</td></tr>`).join("")}</tbody></table>` : "<p>Leeg.</p>"}</div>`, w.email, w.rol);
}

async function logCsv(env) {
  const { results = [] } = await env.SHOP_DB.prepare(`SELECT l.tijd, l.wie, l.tekst, m.id, m.soort, m.datum, m.bedrag_cent, m.status, m.nummer
    FROM viva_log l LEFT JOIN viva_mutaties m ON m.id = l.mutatie ORDER BY l.id DESC LIMIT 20000`).all();
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const regels = [["tijd", "wat", "mutatie", "soort", "datum mutatie", "bedrag", "status nu", "ons nummer"].join(";"),
    ...results.map((r) => [toon(r.tijd), r.tekst, r.id, SOORTEN[r.soort] || r.soort, toon(r.datum), (Number(r.bedrag_cent || 0) / 100).toFixed(2).replace(".", ","), r.status, r.nummer].map(q).join(";"))];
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
<dt>Soorten factureringskosten</dt><dd><input name="wallet_kost_types" value="${esc(c.wallet_kost_types || "")}" placeholder="bv. 6:30, 6:31" style="width:260px"><br><small>Lijnen van de Viva-rekening (type:subtype) die als kost geboekt worden. Leeg = alleen nakijken en loggen.</small></dd>
<dt>Btw op verkopen</dt><dd><select name="btw">${["0", "6", "12", "21"].map((v) => `<option value="${v}" ${String(c.btw) === v ? "selected" : ""}>${v} %</option>`).join("")}</select></dd>
</dl></div>
<button>Bewaren</button></form>
<form method="post" action="/beheer/viva/wallet" style="margin-top:12px"><button class="knop licht">Viva-rekening nu nakijken</button> <small>Gebeurt ook elke ochtend vanzelf.</small></form>
<div class="kaart" id="rollen" style="margin-top:16px"><h2>Wie mag wat zien</h2>
<p>Beheerders zien alles. Andere mensen krijgen hier een rol en loggen in op /beheer met een code per mail. Financiën en Bestuur zien alleen Viva → Penningmeester, Verkoop alleen de bestellingen en inschrijvingen. Met "Bekijk als" zie je het beheer zoals die persoon het ziet.</p>
${rollen.length ? `<table><tbody>${rollen.map((r) => `<tr><td>${esc(r.email)}</td><td>${esc(ROLNAAM[r.rol] || r.rol)}</td><td style="white-space:nowrap"><a class="knop licht" href="/beheer/bekijk-als?rol=${esc(r.rol)}">Bekijk als</a> <form method="post" action="/beheer/viva/rol" style="display:inline"><input type="hidden" name="email" value="${esc(r.email)}"><button name="actie" value="weg" class="knop licht" onclick="return confirm('Toegang weghalen?')">Weghalen</button></form></td></tr>`).join("")}</tbody></table>` : "<p>Nog niemand.</p>"}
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
    const rij = await env.SHOP_DB.prepare("SELECT * FROM viva_mutaties WHERE id = ?").bind(String(f.get("id") || "")).first();
    if (!rij) return naar("/beheer/viva");
    if (actie === "opnieuw" && ["fout", "controle"].includes(rij.status) && rij.soort !== "terugbetaling") {
      await zet(env, rij, { status: "nieuw", fout: null });
      await log(env, rij.id, w.email, "Opnieuw proberen gevraagd");
      const r = await boekMutatie(env, rij, w.email).catch((e) => ({ ok: false, fout: String(e?.message || e) }));
      if (!r.ok) await log(env, rij.id, w.email, "Opnieuw mislukt: " + r.fout);
    } else if (actie === "boek") {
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
      wallet_kost_types: s("wallet_kost_types", 120).replace(/[^0-9:,\s]/g, ""),
      klant_naam: s("klant_naam") || STANDAARD.klant_naam, leverancier_naam: s("leverancier_naam") || STANDAARD.leverancier_naam,
      leverancier_type: ["0", "1", "2", "3"].includes(s("leverancier_type")) ? s("leverancier_type") : "0", btw: ["0", "6", "12", "21"].includes(s("btw")) ? s("btw") : "0" };
    await bewaarConfig(env, nieuw);
    await log(env, null, w.email, `Instellingen bewaard (modus ${nieuw.modus})`);
    return instellingenPagina(env, w, "Bewaard.");
  }
  if (p === "/beheer/viva/wallet" && request.method === "POST") {
    const st = await walletControle(env, w.email);
    return instellingenPagina(env, w, st.ok ? `Nagekeken: saldo Viva ${eur(st.viva_cent)}, ${st.lijnen} lijnen.${st.verschil_cent ? " Verschil met Penningmeester: " + eur(st.verschil_cent) + "." : ""} Details in het logboek.` : "Mislukt: " + st.fout);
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
