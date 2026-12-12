// Stickerstem (wens Pieter 12 dec 2026): geheime pagina /stickerstem (niet in menu of sitemap, noindex) waar
// iedereen met de link door alle stickerontwerpen swipet zoals Tinder: Ja, Nee of Misschien.
// "Misschien" komt achteraan in de reeks nog eens terug. Eén stem per sticker per browser (cookie rc_bz,
// dezelfde als de blog-hartjes); een nieuwe keuze overschrijft de vorige. De top 10 wordt een stickerset.
// Ranking voor Pieter: /beheer/stickers (meeste Ja, bij gelijkstand meeste Misschien).
//   GET  /api/stickers        → { stickers: [{id, naam, src}], mijn: { id: "ja"|"nee"|"misschien" } }
//   POST /api/stickers/stem   { id, keuze } → { ok }
// Ontwerpen: data/stickers.json, afbeeldingen in public/assets/img/stickers/.
import STICKERS from "../../data/stickers.json";
import { pagina as sitePagina, eigenOrigin, sha, willekeurig } from "./sjabloon.js";

const KEUZES = ["ja", "nee", "misschien"];
const json = (d, status = 200, extra = {}) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra } });
const bezoekerVan = (request) => ((request.headers.get("cookie") || "").match(/(?:^|;\s*)rc_bz=([a-f0-9]{32})/) || [])[1] || "";
const BEKEND = new Set(STICKERS.map((s) => s.id));

async function tabel(env) {
  await env.SHOP_DB.prepare(`CREATE TABLE IF NOT EXISTS sticker_stemmen (sticker TEXT NOT NULL, bezoeker TEXT NOT NULL, keuze TEXT NOT NULL,
    ip_hash TEXT, aangemaakt TEXT NOT NULL, PRIMARY KEY (sticker, bezoeker))`).run();
}

export async function stickers(request, env, url) {
  const p = url.pathname;
  if (p === "/stickerstem" || p === "/stickerstem/") return stempagina(request, env);
  if (p !== "/api/stickers" && p !== "/api/stickers/stem") return null;
  await tabel(env);
  const db = env.SHOP_DB;
  const bz = bezoekerVan(request);

  if (p === "/api/stickers" && request.method === "GET") {
    const mijn = bz ? Object.fromEntries(((await db.prepare("SELECT sticker, keuze FROM sticker_stemmen WHERE bezoeker = ?").bind(bz).all()).results || []).map((r) => [r.sticker, r.keuze])) : {};
    return json({ stickers: STICKERS, mijn });
  }
  if (p === "/api/stickers/stem" && request.method === "POST") {
    if (!eigenOrigin(request, url)) return json({ ok: false }, 403);
    let b = {}; try { b = await request.json(); } catch {}
    const id = String(b.id || ""), keuze = String(b.keuze || "");
    if (!BEKEND.has(id) || !KEUZES.includes(keuze)) return json({ ok: false }, 400);
    const nieuweBz = bz || willekeurig(16);
    const cookie = bz ? {} : { "set-cookie": `rc_bz=${nieuweBz}; Path=/; Max-Age=${2 * 365 * 86400}; HttpOnly; Secure; SameSite=Lax` };
    const ip = await sha("ip:" + (env.TURNSTILE_SECRET || env.RESEND_API_KEY || "") + ":" + (request.headers.get("cf-connecting-ip") || ""));
    // Tegen misbruik: hoogstens 600 stemmen per uur vanaf hetzelfde netwerk (een clubavond op één wifi mag).
    const recent = await db.prepare("SELECT COUNT(*) n FROM sticker_stemmen WHERE ip_hash = ? AND aangemaakt > ?").bind(ip, new Date(Date.now() - 3600_000).toISOString()).first();
    if (recent.n >= 600) return json({ ok: false, fout: "Even rustig aan." }, 429, cookie);
    await db.prepare(`INSERT INTO sticker_stemmen (sticker, bezoeker, keuze, ip_hash, aangemaakt) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(sticker, bezoeker) DO UPDATE SET keuze = excluded.keuze, aangemaakt = excluded.aangemaakt`).bind(id, nieuweBz, keuze, ip, new Date().toISOString()).run();
    return json({ ok: true }, 200, cookie);
  }
  return json({ ok: false }, 405);
}

// Ranking (voor /beheer/stickers).
export async function stickerRanking(env) {
  await tabel(env);
  const r = (await env.SHOP_DB.prepare(`SELECT sticker, SUM(keuze='ja') ja, SUM(keuze='misschien') misschien, SUM(keuze='nee') nee, COUNT(*) totaal
    FROM sticker_stemmen GROUP BY sticker`).all()).results || [];
  const per = Object.fromEntries(r.map((x) => [x.sticker, x]));
  const stemmers = (await env.SHOP_DB.prepare("SELECT COUNT(DISTINCT bezoeker) n FROM sticker_stemmen").first()).n || 0;
  const lijst = STICKERS.map((s) => ({ ...s, ja: 0, misschien: 0, nee: 0, totaal: 0, ...(per[s.id] || {}) }))
    .sort((a, b) => b.ja - a.ja || b.misschien - a.misschien || a.nee - b.nee);
  return { lijst, stemmers };
}

async function stempagina(request, env) {
  const inhoud = `<section class="sts">
  <div class="sts-kop"><div class="eyebrow">Rover &amp; Co</div><h1>Kies onze stickers</h1>
  <p>Swipe naar rechts als je hem wil, naar links als het niks is, naar boven voor misschien. Misschien komt op het einde nog eens terug. De top 10 wordt een echte stickerset.</p></div>
  <div class="sts-teller" id="sts-teller"></div>
  <div class="sts-stapel" id="sts-stapel"><div class="sts-laden">Even laden…</div></div>
  <div class="sts-knoppen" id="sts-knoppen">
    <button type="button" class="sts-k sts-nee" data-k="nee" aria-label="Nee"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg><span>Nee</span></button>
    <button type="button" class="sts-k sts-mis" data-k="misschien" aria-label="Misschien"><svg viewBox="0 0 24 24"><path d="M9 9a3 3 0 1 1 4 2.8c-.7.3-1 .8-1 1.5V14"/><circle cx="12" cy="18" r=".6"/></svg><span>Misschien</span></button>
    <button type="button" class="sts-k sts-ja" data-k="ja" aria-label="Ja"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg><span>Ja</span></button>
  </div>
</section>
<style>
.sts{max-width:520px;margin:0 auto;padding:24px 16px 40px;display:flex;flex-direction:column;gap:14px}
.sts-kop h1{font-family:var(--titel,"Big Shoulders Display"),sans-serif;font-weight:900;text-transform:uppercase;font-size:clamp(34px,9vw,52px);line-height:.95;margin:4px 0 8px;color:#1F3B2A}
.sts-kop p{margin:0;color:#444;line-height:1.45}
.sts-teller{font-size:14px;color:#555;min-height:20px}
.sts-stapel{position:relative;aspect-ratio:1/1;width:100%;max-width:min(100%,52vh);margin:0 auto;touch-action:none;user-select:none}
.sts-kaart{position:absolute;inset:0;background:#fff;border-radius:18px;box-shadow:0 10px 30px rgba(0,0,0,.14);display:flex;align-items:center;justify-content:center;padding:18px;will-change:transform;transition:transform .28s ease,opacity .28s ease}
.sts-kaart img{max-width:100%;max-height:100%;object-fit:contain;pointer-events:none;-webkit-user-drag:none}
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
    return d;
  }
  function toon() {
    stapel.innerHTML = "";
    telBij();
    knoppen.forEach((k) => (k.disabled = !rij.length));
    if (!rij.length) {
      const ja = alle.filter((s) => mijn[s.id] === "ja").length;
      stapel.innerHTML = '<div class="sts-klaar"><h2>Klaar!</h2><p>Je koos ' + ja + " sticker" + (ja === 1 ? "" : "s") + '. Bedankt om mee te kiezen.</p><p>Je kan je keuzes nog aanpassen.</p><button type="button" id="sts-opnieuw">Alles nog eens bekijken</button></div>';
      document.getElementById("sts-opnieuw").onclick = () => { rij = schud(alle.slice()); toon(); };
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
  return sitePagina(env, request, { titel: "Kies onze stickers", desc: "Stem mee op de nieuwe Rover & Co stickers.", inhoud, pad: "/stickerstem", noindex: true, headers: { "cache-control": "no-store" } });
}

