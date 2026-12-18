// /linkinbio: de "link in bio" van Instagram (wens Pieter 18 dec 2026).
// De links komen uit Ripple (ripple.susio.be/linkinbio/roverandco.json): elke post die Ripple post,
// komt er automatisch bovenaan bij; Pieter kan er in Ripple ook zelf links bijzetten. Nieuwste bovenaan, alles tonen.

import { pagina, esc, datum } from "./sjabloon.js";

const FEED = "https://ripple.susio.be/linkinbio/roverandco.json";

async function haalLinks(env) {
  try {
    const r = await fetch(env.LINKINBIO_FEED || FEED, { cf: { cacheTtl: 60, cacheEverything: true } });
    if (!r.ok) return null;
    const j = await r.json();
    return Array.isArray(j.links) ? j.links : [];
  } catch { return null; }
}

// Alleen eigen links tonen we als foto (CSP: img-src 'self'); die maken we relatief.
const eigenFoto = (f) => {
  try { const u = new URL(f); return /(^|\.)roverandco\.be$/.test(u.hostname) ? u.pathname + u.search : ""; } catch { return ""; }
};
// Links naar onze eigen site relatief, zodat ze ook op het testadres werken.
const linkVan = (l) => {
  try { const u = new URL(l); return /(^|\.)roverandco\.be$/.test(u.hostname) ? u.pathname + u.search + u.hash : u.href; } catch { return "#"; }
};
const isExtern = (h) => /^https?:/.test(h);

const CSS = `<style>
.lib{padding:16px 0 48px}
.lib-wrap{width:min(560px,100% - 24px);margin-inline:auto}
.lib-kop{display:flex;align-items:center;gap:10px;margin-bottom:12px}
.lib-kop img{width:40px;height:40px;border-radius:50%;background:var(--green);padding:4px}
.lib-kop h1{font-size:28px;color:var(--green)}
.lib-lijst{list-style:none;display:grid;gap:6px}
.lib-kaart{display:grid;grid-template-columns:56px minmax(0,1fr);gap:10px;align-items:center;background:var(--white);border-radius:10px;padding:6px;text-decoration:none}
.lib-kaart:hover{background:#f6f3ea}
.lib-foto,.lib-geen{width:56px;height:56px;border-radius:7px;object-fit:cover;background:var(--green)}
.lib-geen{display:grid;place-items:center}.lib-geen img{width:38px;height:38px}
.lib-kaart b{display:block;font-family:var(--head);font-weight:800;text-transform:uppercase;letter-spacing:.3px;font-size:17px;line-height:1.1;color:var(--ink)}
.lib-kaart small{display:block;margin-top:2px;color:var(--muted);font-size:12px}
.lib-nieuw{display:inline-block;background:var(--green);color:var(--white);font-family:var(--head);font-weight:800;letter-spacing:1px;text-transform:uppercase;font-size:11px;padding:1px 7px;border-radius:999px;margin-right:6px;vertical-align:1px}
.lib-leeg{background:var(--white);border-radius:10px;padding:14px;color:var(--muted)}
</style>`;

function kaart(l, n) {
  const href = linkVan(l.url);
  const foto = l.foto ? eigenFoto(l.foto) : "";
  const beeld = foto ? `<img class="lib-foto" src="${esc(foto)}" alt="" loading="${n < 8 ? "eager" : "lazy"}">`
    : `<span class="lib-geen"><img src="/assets/img/logo-licht.webp" alt=""></span>`;
  const doel = isExtern(href) ? ' target="_blank" rel="noopener"' : "";
  return `<li><a class="lib-kaart" href="${esc(href)}"${doel}>${beeld}<span class="lib-tekst"><b>${esc(l.titel)}</b><small>${n === 0 ? '<span class="lib-nieuw">Nieuw</span>' : ""}${esc(datum(l.datum, true))}</small></span></a></li>`;
}

export async function linkinbioPagina(env, request) {
  const links = await haalLinks(env);
  const lijst = links === null
    ? '<p class="lib-leeg">De links laden even niet. Kijk op de <a href="/blog">blog</a> of de <a href="/activiteiten">activiteiten</a>.</p>'
    : links.length ? `<ol class="lib-lijst">${links.map(kaart).join("")}</ol>`
    : '<p class="lib-leeg">Hier verschijnen de links uit onze posts. Kijk intussen op de <a href="/blog">blog</a>.</p>';
  const inhoud = `${CSS}<section class="lib"><div class="lib-wrap">
    <div class="lib-kop"><img src="/assets/img/logo-licht.webp" alt="Rover &amp; Co"><h1>Link in bio</h1></div>
    ${lijst}
  </div></section>`;
  return pagina(env, request, { titel: "Link in bio", pad: "/linkinbio", desc: "De links uit de posts van Rover & Co op Instagram en Facebook.", inhoud, noindex: true });
}
