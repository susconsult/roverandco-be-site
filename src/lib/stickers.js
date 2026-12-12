// Stickerstem (wens Pieter 12 dec 2026): pagina /stickerstem (niet in menu of sitemap, noindex), ALLEEN voor wie
// ingelogd is met een Rover & Co-account (zo kunnen bots er niet aan). Je swipet door alle stickerontwerpen zoals
// Tinder: Ja, Nee of Misschien. "Misschien" komt achteraan in de reeks nog eens terug. Eén stem per sticker per lid;
// een nieuwe keuze overschrijft de vorige. Op het einde een vak voor eigen ideeën (T-shirts, stickers, goodies),
// met de kleine disclaimer dat alles meegenomen wordt maar democratisch beslist wordt. De top 10 wordt een stickerset.
// Ranking + ideeën voor Pieter: /beheer/stickers (meeste Ja, bij gelijkstand meeste Misschien).
//   GET  /api/stickers        → { stickers: [{id, naam, src}], mijn: { id: "ja"|"nee"|"misschien" } }
//   POST /api/stickers/stem   { id, keuze } → { ok }
//   POST /api/stickers/idee   { soort, tekst } → { ok }
// Ontwerpen: data/stickers.json, afbeeldingen in public/assets/img/stickers/.
import STICKERS from "../../data/stickers.json";
import { pagina as sitePagina, eigenOrigin, esc } from "./sjabloon.js";
import { huidigLid } from "./leden.js";

const KEUZES = ["ja", "nee", "misschien"];
export const IDEE_SOORTEN = { tshirt: "T-shirt", sticker: "Sticker", goodie: "Andere goodie", ander: "Iets anders" };
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const naar = (pad) => new Response(null, { status: 303, headers: { location: pad, "cache-control": "no-store" } });
const BEKEND = new Set(STICKERS.map((s) => s.id));

async function tabel(env) {
  await env.SHOP_DB.prepare(`CREATE TABLE IF NOT EXISTS sticker_stemmen (sticker TEXT NOT NULL, lid_id INTEGER NOT NULL, keuze TEXT NOT NULL,
    aangemaakt TEXT NOT NULL, PRIMARY KEY (sticker, lid_id))`).run();
  await env.SHOP_DB.prepare(`CREATE TABLE IF NOT EXISTS sticker_ideeen (id INTEGER PRIMARY KEY AUTOINCREMENT, lid_id INTEGER NOT NULL,
    soort TEXT NOT NULL, tekst TEXT NOT NULL, aangemaakt TEXT NOT NULL)`).run();
}

export async function stickers(request, env, url) {
  const p = url.pathname;
  if (p === "/stickerstem" || p === "/stickerstem/") {
    const lid = await huidigLid(request, env).catch(() => null);
    if (!lid) return naar("/account/inloggen?terug=" + encodeURIComponent("/stickerstem"));
    return stempagina(request, env, lid);
  }
  if (!p.startsWith("/api/stickers")) return null;
  const lid = await huidigLid(request, env).catch(() => null);
  if (!lid) return json({ ok: false, fout: "Log in met je Rover & Co-account." }, 401);
  await tabel(env);
  const db = env.SHOP_DB;

  if (p === "/api/stickers" && request.method === "GET") {
    const mijn = Object.fromEntries(((await db.prepare("SELECT sticker, keuze FROM sticker_stemmen WHERE lid_id = ?").bind(lid.id).all()).results || []).map((r) => [r.sticker, r.keuze]));
    return json({ stickers: STICKERS, mijn });
  }
  if (request.method !== "POST") return json({ ok: false }, 405);
  if (!eigenOrigin(request, url)) return json({ ok: false }, 403);
  let b = {}; try { b = await request.json(); } catch {}
  if (p === "/api/stickers/stem") {
    const id = String(b.id || ""), keuze = String(b.keuze || "");
    if (!BEKEND.has(id) || !KEUZES.includes(keuze)) return json({ ok: false }, 400);
    await db.prepare(`INSERT INTO sticker_stemmen (sticker, lid_id, keuze, aangemaakt) VALUES (?, ?, ?, ?)
      ON CONFLICT(sticker, lid_id) DO UPDATE SET keuze = excluded.keuze, aangemaakt = excluded.aangemaakt`).bind(id, lid.id, keuze, new Date().toISOString()).run();
    return json({ ok: true });
  }
  if (p === "/api/stickers/idee") {
    const soort = IDEE_SOORTEN[b.soort] ? b.soort : "ander";
    const tekst = String(b.tekst || "").trim().slice(0, 1000);
    if (tekst.length < 3) return json({ ok: false, fout: "Schrijf je idee iets uitgebreider." }, 400);
    const n = (await db.prepare("SELECT COUNT(*) n FROM sticker_ideeen WHERE lid_id = ? AND aangemaakt > ?").bind(lid.id, new Date(Date.now() - 86400_000).toISOString()).first()).n;
    if (n >= 20) return json({ ok: false, fout: "Genoeg ideeën voor vandaag, bedankt!" }, 429);
    await db.prepare("INSERT INTO sticker_ideeen (lid_id, soort, tekst, aangemaakt) VALUES (?, ?, ?, ?)").bind(lid.id, soort, tekst, new Date().toISOString()).run();
    return json({ ok: true });
  }
  return json({ ok: false }, 404);
}

// Ranking + ideeën (voor /beheer/stickers).
export async function stickerRanking(env) {
  await tabel(env);
  const r = (await env.SHOP_DB.prepare(`SELECT sticker, SUM(keuze='ja') ja, SUM(keuze='misschien') misschien, SUM(keuze='nee') nee, COUNT(*) totaal
    FROM sticker_stemmen GROUP BY sticker`).all()).results || [];
  const per = Object.fromEntries(r.map((x) => [x.sticker, x]));
  const stemmers = (await env.SHOP_DB.prepare("SELECT COUNT(DISTINCT lid_id) n FROM sticker_stemmen").first()).n || 0;
  const lijst = STICKERS.map((s) => ({ ...s, ja: 0, misschien: 0, nee: 0, totaal: 0, ...(per[s.id] || {}) }))
    .sort((a, b) => b.ja - a.ja || b.misschien - a.misschien || a.nee - b.nee);
  const ideeen = (await env.SHOP_DB.prepare(`SELECT i.soort, i.tekst, i.aangemaakt, l.gebruikersnaam, l.email FROM sticker_ideeen i
    LEFT JOIN leden l ON l.id = i.lid_id ORDER BY i.aangemaakt DESC LIMIT 500`).all()).results || [];
  return { lijst, stemmers, ideeen };
}

async function stempagina(request, env, lid) {
  const inhoud = `<section class="sts">
  <div class="sts-kop"><h1><img class="sts-logo" src="/assets/img/stinder-logo.svg" alt="Stinder" width="818" height="186"><span class="sts-vh">Stinder, sticker tinder van Rover &amp; Co</span></h1>
  <p class="sts-liefde">Onze true love hebben we allemaal al gevonden: onze Land Rover. Maar dat wil niet zeggen dat je niet kan swipen.</p>
  <p>Rechts is ja, links is nee, naar boven is misschien. Misschien komt op het einde nog eens terug. De top 10 wordt een echte stickerset.</p>
  <p class="sts-prijs">Door te stemmen maak je kans op het volledige stickerpakket, gratis.</p></div>
  <div class="sts-teller" id="sts-teller"></div>
  <div class="sts-stapel" id="sts-stapel"><div class="sts-laden">Even laden…</div></div>
  <div class="sts-knoppen" id="sts-knoppen">
    <button type="button" class="sts-k sts-nee" data-k="nee" aria-label="Nee"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg><span>Nee</span></button>
    <button type="button" class="sts-k sts-mis" data-k="misschien" aria-label="Misschien"><svg viewBox="0 0 24 24"><path d="M9 9a3 3 0 1 1 4 2.8c-.7.3-1 .8-1 1.5V14"/><circle cx="12" cy="18" r=".6"/></svg><span>Misschien</span></button>
    <button type="button" class="sts-k sts-ja" data-k="ja" aria-label="Ja"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg><span>Ja</span></button>
  </div>
  <form class="sts-idee" id="sts-idee" hidden>
    <h2>Zelf een idee?</h2>
    <p>T-shirt, sticker, mok, petje of iets helemaal anders: laat het ons weten.</p>
    <div class="sts-soorten">${Object.entries(IDEE_SOORTEN).map(([k, t], i) => `<label><input type="radio" name="soort" value="${k}"${i ? "" : " checked"}> ${esc(t)}</label>`).join("")}</div>
    <textarea name="tekst" rows="4" maxlength="1000" placeholder="Vertel je idee…" required></textarea>
    <button type="submit">Idee doorsturen</button>
    <p class="sts-klein">Alle suggesties worden meegenomen, maar uiteraard wordt er democratisch beslist en kunnen we niets beloven.</p>
    <p class="sts-bedankt" hidden>Bedankt! Je idee is goed aangekomen. Nog eentje? Typ het gewoon hierboven.</p>
  </form>
</section>
<style>
.sts{max-width:520px;margin:0 auto;padding:24px 16px 40px;display:flex;flex-direction:column;gap:14px}
.sts-kop h1{font-family:var(--titel,"Big Shoulders Display"),sans-serif;font-weight:900;text-transform:uppercase;font-size:clamp(34px,9vw,52px);line-height:.95;margin:4px 0 8px;color:#1F3B2A}
.sts-kop p{margin:0 0 8px;color:#444;line-height:1.45}
.sts-kop h1{margin:0 0 12px}
.sts-logo{display:block;width:min(70%,300px);height:auto}
@media (max-width:600px){.sts-kop p{font-size:15px}.sts-prijs{padding:6px 10px}}
.sts-vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.sts-liefde{font-weight:600;color:#1F3B2A!important}
.sts-prijs{display:inline-block;background:#1F3B2A;color:#fff!important;border-radius:10px;padding:8px 12px;font-weight:600}
.sts-teller{font-size:14px;color:#555;min-height:20px}
.sts-stapel{position:relative;aspect-ratio:1/1;width:100%;max-width:min(100%,44vh);margin:0 auto;touch-action:none;user-select:none}
/* De kaart is de achterdeur van een Epsom Green Defender: gespoten plaat met klinknagels, de sticker er scheef op geplakt */
.sts-kaart{position:absolute;inset:0;border-radius:14px;overflow:hidden;box-shadow:0 10px 30px rgba(0,0,0,.25),inset 0 0 0 2px rgba(255,255,255,.06);display:flex;align-items:center;justify-content:center;padding:34px;will-change:transform;transition:transform .28s ease,opacity .28s ease;
 background:
  radial-gradient(circle at 14px 14px,#5d6e5f 0 3px,#22301f 3.5px,transparent 4.5px) 0 0/48px 48px repeat-y,
  radial-gradient(circle at calc(100% - 14px) 14px,#5d6e5f 0 3px,#22301f 3.5px,transparent 4.5px) 0 0/100% 48px repeat-y,
  linear-gradient(90deg,transparent 0 26px,rgba(0,0,0,.18) 26px 28px,rgba(255,255,255,.05) 28px 30px,transparent 30px calc(100% - 30px),rgba(255,255,255,.05) calc(100% - 30px) calc(100% - 28px),rgba(0,0,0,.18) calc(100% - 28px) calc(100% - 26px),transparent calc(100% - 26px)),
  linear-gradient(160deg,rgba(255,255,255,.10),rgba(255,255,255,0) 40%,rgba(0,0,0,.12)),
  #34463A}
.sts-kaart::after{content:"";position:absolute;inset:0;pointer-events:none;opacity:.18;mix-blend-mode:overlay;
 background:repeating-linear-gradient(115deg,rgba(255,255,255,.07) 0 2px,transparent 2px 7px),repeating-linear-gradient(25deg,rgba(0,0,0,.08) 0 1px,transparent 1px 9px)}
.sts-kaart img{max-width:100%;max-height:100%;object-fit:contain;pointer-events:none;-webkit-user-drag:none;transform:rotate(var(--scheef,-2deg));filter:drop-shadow(0 1px 0 rgba(0,0,0,.35)) drop-shadow(0 3px 4px rgba(0,0,0,.28))}
.sts-kaart .nr{color:rgba(255,255,255,.55)!important}
.sts-kaart.onder{transform:scale(.95) translateY(10px);opacity:.7}
.sts-kaart .lab{position:absolute;top:18px;padding:6px 12px;border:3px solid;border-radius:8px;font-weight:800;text-transform:uppercase;letter-spacing:.04em;opacity:0;font-size:20px;background:#fff}
.sts-kaart .lab.ja{left:18px;color:#1F7A3A;border-color:#1F7A3A;transform:rotate(-12deg)}
.sts-kaart .lab.nee{right:18px;color:#B3261E;border-color:#B3261E;transform:rotate(12deg)}
.sts-kaart .lab.mis{left:50%;top:auto;bottom:18px;transform:translateX(-50%);color:#8A6200;border-color:#C79A2B}
.sts-kaart .nr{position:absolute;left:14px;bottom:10px;font-size:12px;color:#888}
.sts-kaart .terug{position:absolute;right:14px;bottom:10px;font-size:12px;color:#8A6200;font-weight:700}
.sts-laden,.sts-klaar{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:12px;background:#F4EFE4;border-radius:18px;padding:24px}
.sts-klaar h2{font-family:var(--titel,"Big Shoulders Display"),sans-serif;font-weight:900;text-transform:uppercase;font-size:34px;margin:0;color:#1F3B2A}
.sts-klaar p{margin:0;color:#333}
.sts-klaar button{background:#1F3B2A;color:#fff;border:0;border-radius:999px;padding:12px 20px;font:inherit;font-weight:700;cursor:pointer}
.sts-idee{background:#fff;border-radius:18px;padding:20px;box-shadow:0 6px 20px rgba(0,0,0,.08);display:flex;flex-direction:column;gap:10px;margin-top:10px}
.sts-idee h2{font-family:var(--titel,"Big Shoulders Display"),sans-serif;font-weight:900;text-transform:uppercase;font-size:28px;margin:0;color:#1F3B2A}
.sts-idee p{margin:0;color:#444}
.sts-soorten{display:flex;flex-wrap:wrap;gap:8px}
.sts-soorten label{display:flex;align-items:center;gap:6px;border:1px solid #d8d2c4;border-radius:999px;padding:6px 12px;font-size:14px;cursor:pointer}
.sts-idee textarea{font:inherit;font-size:16px;border:1px solid #d8d2c4;border-radius:10px;padding:10px;resize:vertical;width:100%;box-sizing:border-box}
.sts-idee button{align-self:flex-start;background:#1F3B2A;color:#fff;border:0;border-radius:999px;padding:12px 20px;font:inherit;font-weight:700;cursor:pointer}
.sts-klein{font-size:12px!important;color:#777!important;line-height:1.4}
.sts-bedankt{color:#1F7A3A!important;font-weight:700}
.sts-knoppen{display:flex;justify-content:center;gap:18px;margin-top:6px}
.sts-k{display:flex;flex-direction:column;align-items:center;gap:4px;background:none;border:0;cursor:pointer;font:inherit;font-size:13px;color:#333}
.sts-k svg{width:62px;height:62px;padding:16px;border-radius:50%;background:#fff;box-shadow:0 4px 14px rgba(0,0,0,.14);fill:none;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}
.sts-nee svg{stroke:#B3261E}.sts-ja svg{stroke:#fff;background:#1F3B2A}.sts-mis svg{stroke:#8A6200;width:52px;height:52px;padding:13px;margin-top:5px}
.sts-k:active svg{transform:scale(.92)}
.sts-k:disabled{opacity:.35;cursor:default}
</style>
<script>
(() => {
  const stapel = document.getElementById("sts-stapel"), teller = document.getElementById("sts-teller"), knoppen = document.querySelectorAll(".sts-k");
  let alle = [], rij = [], mijn = {}, bezig = false;
  const schud = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const nr = (id) => alle.findIndex((s) => s.id === id) + 1;
  function telBij() {
    const gedaan = alle.filter((s) => mijn[s.id] && mijn[s.id] !== "misschien").length;
    teller.textContent = alle.length ? gedaan + " van " + alle.length + " gekozen" + (rij.length ? " · nog " + rij.length + " in de reeks" : "") : "";
  }
  function kaart(s, onder) {
    const d = document.createElement("div");
    d.className = "sts-kaart" + (onder ? " onder" : "");
    d.innerHTML = '<img alt="" draggable="false"><span class="lab ja">Ja</span><span class="lab nee">Nee</span><span class="lab mis">Misschien</span><span class="nr"></span>' + (mijn[s.id] === "misschien" ? '<span class="terug">Nog eens</span>' : "");
    d.querySelector("img").src = s.src; d.querySelector("img").alt = s.naam || "Sticker";
    d.querySelector(".nr").textContent = "Sticker " + nr(s.id);
    let h = 0; for (const c of s.id) h = (h * 31 + c.charCodeAt(0)) % 997;
    d.style.setProperty("--scheef", ((h % 9) - 4) * 0.8 + "deg");
    return d;
  }
  function toon() {
    stapel.innerHTML = "";
    telBij();
    knoppen.forEach((k) => (k.disabled = !rij.length));
    document.getElementById("sts-knoppen").hidden = !rij.length;
    if (!rij.length) {
      const ja = alle.filter((s) => mijn[s.id] === "ja").length;
      stapel.innerHTML = '<div class="sts-klaar"><h2>Klaar!</h2><p>Je koos ' + ja + " sticker" + (ja === 1 ? "" : "s") + '. Bedankt om mee te kiezen.</p><button type="button" id="sts-opnieuw">Alles nog eens bekijken</button></div>';
      document.getElementById("sts-opnieuw").onclick = () => { rij = schud(alle.slice()); toon(); };
      idee.hidden = false;
      return;
    }
    if (rij[1]) stapel.appendChild(kaart(rij[1], true));
    const boven = kaart(rij[0], false);
    stapel.appendChild(boven);
    sleep(boven);
    if (rij[2]) { const im = new Image(); im.src = rij[2].src; }
  }
  async function kies(k, el) {
    if (bezig || !rij.length) return;
    bezig = true;
    const s = rij.shift();
    mijn[s.id] = k;
    if (k === "misschien") rij.push(s);
    el = el || stapel.querySelector(".sts-kaart:not(.onder)");
    if (el) {
      const x = k === "ja" ? 1 : k === "nee" ? -1 : 0;
      el.style.transform = x ? "translate(" + x * 140 + "%, -4%) rotate(" + x * 22 + "deg)" : "translateY(-120%)";
      el.style.opacity = "0";
    }
    fetch("/api/stickers/stem", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: s.id, keuze: k }) }).catch(() => {});
    setTimeout(() => { bezig = false; toon(); }, 260);
  }
  function sleep(el) {
    let x0 = 0, y0 = 0, dx = 0, dy = 0, aan = false;
    const lab = (c) => el.querySelector(".lab." + c);
    el.addEventListener("pointerdown", (e) => { aan = true; x0 = e.clientX; y0 = e.clientY; el.setPointerCapture(e.pointerId); el.style.transition = "none"; });
    el.addEventListener("pointermove", (e) => {
      if (!aan) return;
      dx = e.clientX - x0; dy = e.clientY - y0;
      el.style.transform = "translate(" + dx + "px," + dy + "px) rotate(" + dx / 18 + "deg)";
      const w = el.offsetWidth / 3;
      lab("ja").style.opacity = Math.max(0, Math.min(1, dx / w));
      lab("nee").style.opacity = Math.max(0, Math.min(1, -dx / w));
      lab("mis").style.opacity = Math.abs(dx) < w / 2 ? Math.max(0, Math.min(1, -dy / w)) : 0;
    });
    const los = () => {
      if (!aan) return; aan = false;
      el.style.transition = "";
      const w = el.offsetWidth / 3;
      if (dx > w) kies("ja", el); else if (dx < -w) kies("nee", el);
      else if (-dy > w && Math.abs(dx) < w) kies("misschien", el);
      else { el.style.transform = ""; el.querySelectorAll(".lab").forEach((l) => (l.style.opacity = 0)); }
      dx = dy = 0;
    };
    el.addEventListener("pointerup", los); el.addEventListener("pointercancel", los);
  }
  const idee = document.getElementById("sts-idee");
  idee.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(idee), knop = idee.querySelector("button");
    knop.disabled = true;
    const r = await fetch("/api/stickers/idee", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ soort: f.get("soort"), tekst: f.get("tekst") }) }).then((x) => x.json()).catch(() => ({ ok: false }));
    knop.disabled = false;
    if (r.ok) { idee.querySelector("textarea").value = ""; const m = idee.querySelector(".sts-bedankt"); m.hidden = false; m.style.color = ""; m.textContent = "Bedankt! Je idee is goed aangekomen. Nog eentje? Typ het gewoon hierboven."; }
    else { const m = idee.querySelector(".sts-bedankt"); m.hidden = false; m.style.color = "#B3261E"; m.textContent = r.fout || "Versturen lukte niet. Probeer opnieuw."; }
  });
  knoppen.forEach((b) => b.addEventListener("click", () => kies(b.dataset.k)));
  document.addEventListener("keydown", (e) => { if (e.key === "ArrowRight") kies("ja"); else if (e.key === "ArrowLeft") kies("nee"); else if (e.key === "ArrowUp") kies("misschien"); });
  fetch("/api/stickers").then((r) => r.json()).then((d) => {
    alle = d.stickers || []; mijn = d.mijn || {};
    const nieuw = schud(alle.filter((s) => !mijn[s.id]));
    const mis = schud(alle.filter((s) => mijn[s.id] === "misschien"));
    rij = nieuw.concat(mis);
    toon();
  }).catch(() => { stapel.innerHTML = '<div class="sts-klaar"><p>Laden lukte niet. Probeer straks opnieuw.</p></div>'; });
})();
</script>`;
  return sitePagina(env, request, { titel: "Stinder: kies onze stickers", desc: "Stem mee op de nieuwe Rover & Co stickers.", inhoud, pad: "/stickerstem", noindex: true, headers: { "cache-control": "no-store" } });
}

