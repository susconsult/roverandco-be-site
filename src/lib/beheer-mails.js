// /beheer/mails: zelf mails opstellen, nakijken, versturen of inplannen, en opvolgen (verzonden, geopend, geklikt).
// Opmaak en doelgroep: mails-bouw.js. Versturen: de wachtrij uit beheer-versturen.js (campagne "mail").
import { pagina, esc } from "./beheer.js";
import { STIJL as FORM_STIJL, schoonHtml } from "./beheer-aanbod.js";
import { verstuur } from "./mail.js";
import { LOGO_PNG } from "./mail-logo.js";
import { verstuurRonde } from "./beheer-versturen.js";
import { onderhoudAan } from "./onderhoud.js";
import { zorgTabel, leesMail, ontvangers, doelLabel, maakMail, brusselNaarIso, isoNaarBrussel, toonTijd, TESTADRES, SITE } from "./mails-bouw.js";

const naar = (pad) => new Response(null, { status: 303, headers: { location: pad, "cache-control": "no-store" } });
const nu = () => new Date().toISOString();
const PER_KLIK = 30, PER_CRON = 60;

const STATUS = { concept: ["Concept", ""], ingepland: ["Ingepland", "b-wacht"], bezig: ["Bezig", "b-wacht"], verstuurd: ["Verstuurd", "b-betaald"] };
const badge = (s) => `<span class="badge ${STATUS[s]?.[1] || ""}">${STATUS[s]?.[0] || esc(s)}</span>`;
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "–");

const STIJL = FORM_STIJL + `<style>
.ml-twee{display:grid;grid-template-columns:minmax(0,1fr) 420px;gap:18px;align-items:start}
.ml-voorbeeld{position:sticky;top:12px}.ml-voorbeeld iframe{width:100%;height:860px;border:1px solid #DED5BF;border-radius:12px;background:#ECE6D6;display:block;margin:0 auto}
.ml-schakel{display:flex;gap:6px;margin-bottom:8px}.ml-schakel button{background:#fff;color:var(--i);border-color:#ccc;padding:5px 12px;font-size:13px}.ml-schakel button.aan{background:var(--g);color:#fff;border-color:var(--g)}
.ml-soort{display:flex;gap:10px;flex-wrap:wrap}.ml-soort label{display:flex;gap:8px;align-items:flex-start;border:1px solid #ddd5c3;border-radius:10px;padding:10px 12px;flex:1;min-width:200px;cursor:pointer;background:#fff}
.ml-soort small{display:block;color:var(--m);font-weight:400}.ml-soort input{width:auto!important;flex:none;margin-top:3px}
.ml-aan{background:#F6F3EA;border-radius:10px;padding:10px 14px;margin:6px 0 0;font-size:14px}
.ml-acties{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.ml-plan{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
@media(max-width:1100px){.ml-twee{grid-template-columns:1fr}.ml-voorbeeld{position:static}}
</style>`;

async function activiteiten(env) {
  const r = (await env.SHOP_DB.prepare(`SELECT a.slug, json_extract(a.data, '$.titel') titel, json_extract(a.data, '$.datum') datum,
      (SELECT COUNT(DISTINCT lower(email)) FROM registraties g WHERE g.activiteit = a.slug AND g.test = 0 AND g.status IN ('Betaald', 'Bevestigd (gratis)')) n
    FROM activiteiten a ORDER BY json_extract(a.data, '$.datum') DESC`).all()).results || [];
  return r.filter((a) => a.n > 0);
}

/* ---------- lijst ---------- */

async function lijst(env, email, melding = "") {
  await zorgTabel(env);
  const mails = (await env.SHOP_DB.prepare("SELECT * FROM mails ORDER BY COALESCE(verstuurd_op, gepland_op, aangemaakt) DESC LIMIT 200").all()).results || [];
  const cijfers = (((await env.SHOP_DB.prepare(`SELECT CAST(substr(w.sleutel, 1, instr(w.sleutel, '|') - 1) AS INTEGER) id, COUNT(*) n,
      SUM(w.status = 'verzonden') verzonden, SUM(w.status = 'fout') fout,
      COUNT(DISTINCT CASE WHEN m.soort = 'open' THEN w.id END) open, COUNT(DISTINCT CASE WHEN m.soort = 'klik' THEN w.id END) klik
    FROM mail_wachtrij w LEFT JOIN mail_meting m ON m.wachtrij_id = w.id WHERE w.campagne = 'mail' GROUP BY 1`).all().catch(() => ({ results: [] }))).results) || [])
    .reduce((o, r) => ((o[r.id] = r), o), {});
  const rijen = await Promise.all(mails.map(async (m) => {
    let d = {}; try { d = JSON.parse(m.data); } catch {}
    const c = cijfers[m.id] || {};
    const wanneer = m.status === "ingepland" ? `ingepland ${toonTijd(m.gepland_op)}` : m.verstuurd_op ? toonTijd(m.verstuurd_op) : `aangemaakt ${toonTijd(m.aangemaakt)}`;
    return `<tr><td><a href="/beheer/mails/${m.id}">${esc(d.onderwerp || "(geen onderwerp)")}</a><br><small style="color:var(--m)">${esc(await doelLabel(env, m.doel))} · ${m.soort === "nieuws" ? "nieuws" : "praktische info"} · ${esc(wanneer)}</small></td>
<td>${c.verzonden ?? "–"}${c.fout ? ` <span class="badge b-fout">${c.fout} mislukt</span>` : ""}</td><td class="mob">${c.verzonden ? pct(c.open, c.verzonden) : "–"}</td><td class="mob">${c.verzonden ? pct(c.klik, c.verzonden) : "–"}</td><td>${badge(m.status)}</td></tr>`;
  }));
  return pagina("Mails", `<!--aan:mails-->${STIJL}${melding ? `<div class="melding">${esc(melding)}</div>` : ""}
<form method="post" action="/beheer/mails/nieuw" style="margin-bottom:16px"><button type="submit">+ Nieuwe mail</button></form>
${mails.length ? `<table><tr><th>Mail</th><th>Verzonden</th><th class="mob">Geopend</th><th class="mob">Geklikt</th><th>Status</th></tr>${rijen.join("")}</table>
<p style="font-size:12px;color:var(--m)">Geopend is een schatting: Apple Mail opent mails vooraf, andere programma's blokkeren afbeeldingen. De maandmail staat apart onder <a href="/beheer/maandmail">Maandmail</a>.</p>`
    : `<div class="kaart leeg">Nog geen mails. Maak er een met de knop hierboven, of via <b>Mail de ingeschrevenen</b> op het overzicht van een activiteit.</div>`}`, email);
}

/* ---------- nieuw ---------- */

async function nieuw(env, email, doel = "") {
  await zorgTabel(env);
  const data = { onderwerp: "", eyebrow: "", titel: "", tekst: "<p>Hallo {voornaam},</p><p></p>", info_titel: "", info_regels: "", tekst_onder: "<p>Tot dan!</p>", knop_tekst: "", knop_url: "", adressen: "" };
  if (doel.startsWith("act:")) {
    const a = await env.SHOP_DB.prepare("SELECT data FROM activiteiten WHERE slug = ?").bind(doel.slice(4)).first().catch(() => null);
    let x = {}; try { x = JSON.parse(a?.data || "{}"); } catch {}
    Object.assign(data, { eyebrow: x.titel || "", onderwerp: x.titel || "", knop_tekst: "Alle info", knop_url: `/activiteiten/${doel.slice(4)}`,
      info_titel: "Praktisch", info_regels: [x.datum_lang && `Wanneer: ${x.datum_lang}`, x.uren && `Uur: ${x.uren}`, x.locatie && `Waar: ${x.locatie}`].filter(Boolean).join("\n") });
  }
  const r = await env.SHOP_DB.prepare("INSERT INTO mails (status, soort, doel, data, aangemaakt, bijgewerkt, door) VALUES ('concept', 'info', ?, ?, ?, ?, ?)")
    .bind(doel, JSON.stringify(data), nu(), nu(), email).run();
  return naar(`/beheer/mails/${r.meta.last_row_id}`);
}

/* ---------- één mail ---------- */

const veld = (naam, label, waarde, { hulp = "", extra = "", type = "text" } = {}) =>
  `<div class="veld breed"><label for="m-${naam}">${label}</label><input id="m-${naam}" name="${naam}" type="${type}" value="${esc(waarde ?? "")}" ${extra}>${hulp ? `<small>${hulp}</small>` : ""}</div>`;
const editor = (naam, label, html, hulp = "") => `<div class="veld breed"><label>${label}</label>
  <div class="editor-balk"><button type="button" data-cmd="bold"><b>B</b></button><button type="button" data-cmd="italic"><i>I</i></button><button type="button" data-cmd="insertUnorderedList">• Lijst</button><button type="button" data-cmd="formatBlock" data-arg="h3">Tussentitel</button><button type="button" data-cmd="createLink">Link</button></div>
  <div class="editor" contenteditable="true" data-editor="${naam}" style="min-height:110px">${html || "<p></p>"}</div><textarea name="${naam}" hidden>${esc(html || "")}</textarea>${hulp ? `<small>${hulp}</small>` : ""}</div>`;

async function scherm(env, mail, email, melding = "") {
  const d = mail.data, bewerk = mail.status === "concept" || mail.status === "ingepland";
  const lijstNu = await ontvangers(env, mail);
  const al = (await env.SHOP_DB.prepare(`SELECT w.id, w.email, w.naam, w.status, w.fout, w.verzonden_op,
      MAX(m.soort = 'open') open, MAX(m.soort = 'klik') klik FROM mail_wachtrij w LEFT JOIN mail_meting m ON m.wachtrij_id = w.id
      WHERE w.campagne = 'mail' AND w.sleutel LIKE ? GROUP BY w.id ORDER BY w.id`).bind(`${mail.id}|%`).all().catch(() => ({ results: [] }))).results || [];
  const gehad = new Set(al.map((r) => r.email));
  const nakomers = lijstNu.filter((r) => !gehad.has(r.email));
  const n = (s) => al.filter((r) => r.status === s).length;
  const dicht = await onderhoudAan(env);
  const acts = await activiteiten(env);
  const meldingHtml = melding ? `<div class="melding${melding.startsWith("!") ? " fout" : ""}">${esc(melding.replace(/^!/, ""))}</div>` : "";

  const voorbeeld = `<div class="ml-voorbeeld"><div class="ml-schakel"><button type="button" class="aan" data-breed="390">Gsm</button><button type="button" data-breed="640">Computer</button><a href="/beheer/mails/${mail.id}/voorbeeld" target="_blank" rel="noopener" style="margin-left:auto;font-size:13px;align-self:center">Apart openen</a></div>
<iframe id="ml-frame" src="/beheer/mails/${mail.id}/voorbeeld" style="max-width:390px" title="Voorbeeld van de mail"></iframe>
<small style="color:var(--m)">Voorbeeld voor ${esc(lijstNu[0]?.naam || "Pieter")}. ${bewerk ? "Klik op Opslaan om je wijzigingen te zien." : ""}</small></div>
<script>document.querySelectorAll("[data-breed]").forEach(function(b){b.addEventListener("click",function(){document.querySelectorAll("[data-breed]").forEach(function(x){x.classList.toggle("aan",x===b)});document.getElementById("ml-frame").style.maxWidth=b.dataset.breed+"px"})})</script>`;

  const ontvLijst = `<details style="margin-top:8px"><summary>Toon de ${lijstNu.length} adressen</summary><table style="margin-top:8px"><tr><th>Naam</th><th>Mail</th></tr>${lijstNu.map((r) => `<tr><td>${esc(r.naam)}</td><td>${esc(r.email)}</td></tr>`).join("")}</table></details>`;

  if (bewerk) {
    const opties = [`<option value="">Kies wie de mail krijgt</option>`,
      `<optgroup label="Ingeschrevenen van een activiteit">${acts.map((a) => `<option value="act:${esc(a.slug)}"${mail.doel === "act:" + a.slug ? " selected" : ""}>${esc(a.titel)} (${a.n})</option>`).join("")}</optgroup>`,
      `<option value="leden"${mail.doel === "leden" ? " selected" : ""}>Alle leden</option>`, `<option value="adressen"${mail.doel === "adressen" ? " selected" : ""}>Losse adressen</option>`].join("");
    const formulier = `<form method="post" action="/beheer/mails/${mail.id}" data-beheer-form class="kaart">
<div class="form-grid">
<div class="veld breed"><label for="m-doel">Aan</label><select id="m-doel" name="doel" onchange="document.getElementById('m-adr').hidden=this.value!=='adressen'">${opties}</select>
<div id="m-adr"${mail.doel === "adressen" ? "" : " hidden"} style="margin-top:6px"><textarea name="adressen" rows="3" style="width:100%" placeholder="naam@voorbeeld.be, iemand@anders.be">${esc(d.adressen || "")}</textarea></div>
<div class="ml-aan"><b>${lijstNu.length}</b> ontvanger${lijstNu.length === 1 ? "" : "s"} (na opslaan bijgewerkt). Wie dubbel ingeschreven is, krijgt de mail één keer.${lijstNu.length ? ontvLijst : ""}</div></div>
<div class="veld breed"><label>Soort mail</label><div class="ml-soort">
<label><input type="radio" name="soort" value="info"${mail.soort !== "nieuws" ? " checked" : ""}><span><b>Praktische info</b><small>Over iets waarvoor ze ingeschreven zijn of hun account. Gaat naar iedereen.</small></span></label>
<label><input type="radio" name="soort" value="nieuws"${mail.soort === "nieuws" ? " checked" : ""}><span><b>Nieuws</b><small>Aankondigingen en promotie. Niet naar wie zich afmeldde, met afmeldlink onderaan.</small></span></label></div></div>
${veld("onderwerp", "Onderwerp", d.onderwerp, { extra: 'maxlength="150" required' })}
${veld("eyebrow", "Bovenschrift (klein, groen)", d.eyebrow, { extra: 'maxlength="80"', hulp: "Bijvoorbeeld de naam van de activiteit." })}
${veld("titel", "Titel", d.titel, { extra: 'maxlength="120"' })}
${editor("tekst", "Tekst", d.tekst, "Schrijf {voornaam} en het wordt de voornaam van de ontvanger.")}
<div class="veld breed"><label for="m-it">Infokader (optioneel)</label><input id="m-it" name="info_titel" value="${esc(d.info_titel || "")}" placeholder="Titel boven het kader, bv. Wat verandert er" maxlength="60" style="margin-bottom:6px">
<textarea name="info_regels" rows="5" style="width:100%" placeholder="Wanneer: vrijdag 18 december&#10;Vertrek: 18:00">${esc(d.info_regels || "")}</textarea><small>Eén regel per lijn, als <b>Label: waarde</b>.</small></div>
${editor("tekst_onder", "Tekst onder het kader", d.tekst_onder)}
<div class="veld"><label for="m-kt">Knop: tekst</label><input id="m-kt" name="knop_tekst" value="${esc(d.knop_tekst || "")}" maxlength="40" placeholder="Alle info"></div>
<div class="veld"><label for="m-ku">Knop: link</label><input id="m-ku" name="knop_url" value="${esc(d.knop_url || "")}" placeholder="/activiteiten/... of https://..."></div>
</div>
<div class="knoppen"><button type="submit" name="actie" value="opslaan">Opslaan</button><button type="submit" name="actie" value="test" class="knop licht">Testmail naar ${esc(TESTADRES)}</button>
${mail.status === "concept" ? `<button type="submit" name="actie" value="weg" class="knop rood" data-bevestig="Dit concept verwijderen?" style="margin-left:auto">Verwijderen</button>` : ""}</div>
</form>`;
    const versturen = `<div class="kaart"><h2>Versturen</h2>
${mail.status === "ingepland" ? `<p>${badge("ingepland")} Vertrekt automatisch op <b>${esc(toonTijd(mail.gepland_op))}</b> naar wie dan in de doelgroep zit.</p>
<form method="post" action="/beheer/mails/${mail.id}"><button type="submit" name="actie" value="ontplan" class="knop licht">Inplanning annuleren</button></form>` : `
${dicht ? `<p class="melding fout">De site staat in onderhoud: versturen kan pas als je die uitzet.</p>` : ""}
<div class="ml-acties"><form method="post" action="/beheer/mails/${mail.id}"><input type="hidden" name="actie" value="stuur"><button type="submit" ${lijstNu.length && !dicht ? "" : "disabled"} onclick="if(!confirm('Mail nu versturen naar ${lijstNu.length} ontvanger${lijstNu.length === 1 ? "" : "s"}?'))return false;this.disabled=true;this.textContent='Bezig met versturen…';this.form.submit()">Nu versturen naar ${lijstNu.length}</button></form>
<form method="post" action="/beheer/mails/${mail.id}" class="ml-plan"><span>of inplannen op</span><input type="datetime-local" name="wanneer" required min="${isoNaarBrussel(nu())}"><button type="submit" name="actie" value="plan" class="knop licht">Inplannen</button></form></div>
<p style="font-size:13px;color:var(--m);margin:10px 0 0">Eerst opslaan, dan versturen. Van noreply@roverandco.be; wie antwoordt komt bij info@roverandco.be. Iedereen krijgt de mail hoogstens één keer.</p>`}</div>`;
    return pagina(d.onderwerp || "Nieuwe mail", `<!--aan:mails-->${STIJL}<p><a href="/beheer/mails">← Alle mails</a></p>${meldingHtml}
<div class="ml-twee"><div>${formulier}${versturen}</div>${voorbeeld}</div><script src="/assets/js/beheer.js?v=2" defer></script>`, email);
  }

  // Verstuurd of bezig: cijfers en ontvangers.
  const verzonden = n("verzonden"), open = al.filter((r) => r.open).length, klik = al.filter((r) => r.klik).length;
  const rijen = al.map((r) => `<tr><td>${esc(r.naam || "")}</td><td>${esc(r.email)}</td><td>${r.status === "verzonden" ? `<span class="badge b-betaald">verzonden</span>` : r.status === "fout" ? `<span class="badge b-fout" title="${esc(r.fout || "")}">mislukt</span>` : `<span class="badge b-wacht">wacht</span>`}</td><td>${r.open ? "geopend" : ""}</td><td>${r.klik ? "geklikt" : ""}</td></tr>`).join("");
  return pagina(d.onderwerp || "Mail", `<!--aan:mails-->${STIJL}<p><a href="/beheer/mails">← Alle mails</a></p>${meldingHtml}
<div class="ml-twee"><div>
<div class="kaart"><p style="margin:0 0 10px">${badge(mail.status)} ${esc(await doelLabel(env, mail.doel))} · ${mail.soort === "nieuws" ? "nieuws" : "praktische info"} · ${esc(toonTijd(mail.verstuurd_op))}</p>
<div class="som"><div><b>${al.length}</b>ontvangers</div><div><b>${verzonden}</b>verzonden</div><div><b>${pct(open, verzonden)}</b>geopend (${open})</div><div><b>${pct(klik, verzonden)}</b>geklikt (${klik})</div>${n("wacht") + n("bezig") ? `<div><b>${n("wacht") + n("bezig")}</b>nog onderweg</div>` : ""}${n("fout") ? `<div><b>${n("fout")}</b>mislukt</div>` : ""}</div>
<div class="ml-acties">
${n("fout") ? `<form method="post" action="/beheer/mails/${mail.id}"><button type="submit" name="actie" value="opnieuw">Mislukte opnieuw versturen</button></form>` : ""}
${nakomers.length ? `<form method="post" action="/beheer/mails/${mail.id}"><button type="submit" name="actie" value="nakomers" onclick="return confirm('Mail ook versturen naar ${nakomers.length} nieuwe ontvanger${nakomers.length === 1 ? "" : "s"}?')">Ook naar ${nakomers.length} nieuwe ontvanger${nakomers.length === 1 ? "" : "s"}</button></form>` : ""}
<form method="post" action="/beheer/mails/${mail.id}"><button type="submit" name="actie" value="kopie" class="knop licht">Kopie maken</button></form></div>
${nakomers.length ? `<p style="font-size:13px;color:var(--m)">Nieuw sinds het versturen: ${nakomers.map((r) => esc(r.naam || r.email)).join(", ")}.</p>` : ""}</div>
<table><tr><th>Naam</th><th>Mail</th><th>Status</th><th>Geopend</th><th>Geklikt</th></tr>${rijen}</table>
<p style="font-size:12px;color:var(--m)">Geopend is een schatting: Apple Mail opent mails vooraf, andere programma's blokkeren afbeeldingen.</p>
</div>${voorbeeld}</div>`, email);
}

/* ---------- acties ---------- */

// Zet de huidige doelgroep in de wachtrij (wie er al in staat, wordt overgeslagen).
export async function inWachtrij(env, mail) {
  const lijst = await ontvangers(env, mail);
  let n = 0;
  for (const r of lijst) {
    const x = await env.SHOP_DB.prepare("INSERT OR IGNORE INTO mail_wachtrij (campagne, sleutel, lid_id, email, naam, status) VALUES ('mail', ?, ?, ?, ?, 'wacht')")
      .bind(`${mail.id}|${r.email}`, r.lid_id, r.email, r.naam || "").run();
    n += x.meta?.changes || 0;
  }
  return n;
}
async function logRegel(env, tekst) {
  await env.SHOP_DB.prepare("INSERT INTO lid_log (lid_id, soort, tekst, link, aangemaakt) VALUES (0, 'beheer', ?, '/beheer/mails', ?)").bind(tekst, nu()).run().catch(() => {});
}

async function actie(request, env, mail, email) {
  const f = await request.formData();
  const a = String(f.get("actie") || "");
  const db = env.SHOP_DB;
  const bewerk = mail.status === "concept" || mail.status === "ingepland";
  if (["opslaan", "test", "weg"].includes(a) && bewerk) {
    if (a === "weg" && mail.status === "concept") { await db.prepare("DELETE FROM mails WHERE id = ?").bind(mail.id).run(); return naar("/beheer/mails"); }
    const g = (k, max = 300) => String(f.get(k) || "").trim().slice(0, max);
    const data = { onderwerp: g("onderwerp", 150), eyebrow: g("eyebrow", 80), titel: g("titel", 120), tekst: schoonHtml(f.get("tekst")), info_titel: g("info_titel", 60),
      info_regels: g("info_regels", 3000), tekst_onder: schoonHtml(f.get("tekst_onder")), knop_tekst: g("knop_tekst", 40), knop_url: g("knop_url", 400), adressen: g("adressen", 20000) };
    const doel = g("doel", 200), soort = f.get("soort") === "nieuws" ? "nieuws" : "info";
    await db.prepare("UPDATE mails SET data = ?, doel = ?, soort = ?, bijgewerkt = ? WHERE id = ?").bind(JSON.stringify(data), doel, soort, nu(), mail.id).run();
    if (a === "test") {
      const m = await leesMail(env, mail.id);
      const x = maakMail(m, { naam: "Pieter", test: true, afmeld: m.soort === "nieuws" ? `${SITE}/account/afmelden?t=test` : "" });
      const uur = new Date().toLocaleTimeString("nl-BE", { timeZone: "Europe/Brussels", hour: "2-digit", minute: "2-digit" });
      const r = await verstuur(env, { aan: TESTADRES, ...x, onderwerp: x.onderwerp.replace("[TEST]", `[TEST ${uur}]`), headers: undefined });
      return scherm(env, m, email, r.ok ? `Testmail verstuurd naar ${TESTADRES}.` : `!Testmail mislukt: ${r.fout || r.status}`);
    }
    return scherm(env, await leesMail(env, mail.id), email, "Opgeslagen.");
  }
  if (a === "plan" && mail.status === "concept") {
    const iso = brusselNaarIso(String(f.get("wanneer") || ""));
    if (!iso || iso < nu()) return scherm(env, mail, email, "!Kies een moment in de toekomst.");
    if (!(await ontvangers(env, mail)).length) return scherm(env, mail, email, "!Deze mail heeft nog geen ontvangers.");
    await db.prepare("UPDATE mails SET status = 'ingepland', gepland_op = ? WHERE id = ?").bind(iso, mail.id).run();
    await logRegel(env, `Mail ingepland op ${toonTijd(iso)}: ${mail.data.onderwerp} (door ${email})`);
    return scherm(env, await leesMail(env, mail.id), email, `Ingepland op ${toonTijd(iso)}.`);
  }
  if (a === "ontplan" && mail.status === "ingepland") {
    await db.prepare("UPDATE mails SET status = 'concept', gepland_op = NULL WHERE id = ?").bind(mail.id).run();
    return scherm(env, await leesMail(env, mail.id), email, "Inplanning geannuleerd. De mail staat terug als concept.");
  }
  if (a === "kopie") {
    const r = await db.prepare("INSERT INTO mails (status, soort, doel, data, aangemaakt, bijgewerkt, door) VALUES ('concept', ?, ?, ?, ?, ?, ?)")
      .bind(mail.soort, mail.doel, JSON.stringify({ ...mail.data, onderwerp: mail.data.onderwerp }), nu(), nu(), email).run();
    return naar(`/beheer/mails/${r.meta.last_row_id}`);
  }
  if (["stuur", "nakomers", "opnieuw"].includes(a)) {
    if (await onderhoudAan(env)) return scherm(env, mail, email, "!De site staat in onderhoud: versturen kan pas als je die uitzet.");
    if (a === "stuur" && mail.status !== "concept") return scherm(env, mail, email, "!Deze mail is al verstuurd of ingepland.");
    if (a === "opnieuw") await db.prepare("UPDATE mail_wachtrij SET status = 'wacht', fout = NULL WHERE campagne = 'mail' AND sleutel LIKE ? AND status = 'fout'").bind(`${mail.id}|%`).run();
    const nieuw = a === "opnieuw" ? 0 : await inWachtrij(env, mail);
    if (a === "stuur") await db.prepare("UPDATE mails SET status = 'bezig', verstuurd_op = ?, gepland_op = NULL WHERE id = ?").bind(nu(), mail.id).run();
    if (a === "nakomers") await db.prepare("UPDATE mails SET status = 'bezig' WHERE id = ?").bind(mail.id).run();
    if (a !== "opnieuw") await logRegel(env, `Mail verstuurd naar ${nieuw} ontvanger${nieuw === 1 ? "" : "s"}: ${mail.data.onderwerp} (door ${email})`);
    const r = await verstuurRonde(env, "mail", email, PER_KLIK);
    await rondAf(env);
    const rest = (await db.prepare("SELECT COUNT(*) n FROM mail_wachtrij WHERE campagne = 'mail' AND sleutel LIKE ? AND status = 'wacht'").bind(`${mail.id}|%`).first())?.n || 0;
    return scherm(env, await leesMail(env, mail.id), email, `${r.fout ? "!" : ""}${r.ok} mail${r.ok === 1 ? "" : "s"} verstuurd${r.fout ? `, ${r.fout} mislukt` : ""}.${rest ? ` De overige ${rest} gaan automatisch binnen het kwartier.` : ""}`);
  }
  return scherm(env, mail, email, "!Dat kan niet (meer) voor deze mail.");
}

// Mails die "bezig" zijn en niets meer in de wachtrij hebben, staan op verstuurd.
async function rondAf(env) {
  await env.SHOP_DB.prepare(`UPDATE mails SET status = 'verstuurd' WHERE status = 'bezig' AND NOT EXISTS
    (SELECT 1 FROM mail_wachtrij w WHERE w.campagne = 'mail' AND w.status IN ('wacht', 'bezig') AND w.sleutel LIKE mails.id || '|%')`).run();
}

// Cron (elk kwartier): ingeplande mails vrijgeven en de wachtrij verder versturen.
export async function mailsCron(env) {
  await zorgTabel(env);
  if (await onderhoudAan(env)) return;
  const klaar = (await env.SHOP_DB.prepare("SELECT id FROM mails WHERE status = 'ingepland' AND gepland_op <= ?").bind(nu()).all()).results || [];
  for (const { id } of klaar) {
    const claim = await env.SHOP_DB.prepare("UPDATE mails SET status = 'bezig', verstuurd_op = ? WHERE id = ? AND status = 'ingepland'").bind(nu(), id).run();
    if (!claim.meta?.changes) continue;
    const mail = await leesMail(env, id);
    const n = await inWachtrij(env, mail);
    await logRegel(env, `Ingeplande mail vertrokken naar ${n} ontvanger${n === 1 ? "" : "s"}: ${mail.data.onderwerp}`);
  }
  await verstuurRonde(env, "mail", "automatisch", PER_CRON);
  await rondAf(env);
}

/* ---------- routes ---------- */

export async function beheerMails(request, env, url, email) {
  const p = url.pathname;
  if (!p.startsWith("/beheer/mails")) return null;
  await zorgTabel(env);
  const post = request.method === "POST";
  if (p === "/beheer/mails") return lijst(env, email);
  if (p === "/beheer/mails/nieuw") return nieuw(env, email, String(url.searchParams.get("doel") || "").slice(0, 200));
  const m = p.match(/^\/beheer\/mails\/(\d+)(\/voorbeeld)?$/);
  if (!m) return null;
  const mail = await leesMail(env, m[1]);
  if (!mail) return naar("/beheer/mails");
  if (m[2]) {
    const eerste = (await ontvangers(env, mail))[0];
    const x = maakMail(mail, { naam: eerste?.naam || "Pieter", afmeld: mail.soort === "nieuws" ? `${SITE}/account/afmelden` : "" });
    return new Response(x.html.replace(/cid:rc-logo/g, `data:image/png;base64,${LOGO_PNG}`).replace("<body", `<body data-onderwerp="${esc(x.onderwerp)}"`),
      { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
  }
  if (post) return actie(request, env, mail, email);
  return scherm(env, mail, email);
}
