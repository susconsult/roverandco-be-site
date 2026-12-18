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
.lib{padding:28px 0 72px}
.lib-wrap{width:min(640px,100% - 40px);margin-inline:auto}
.lib-kop{display:flex;align-items:center;gap:14px;margin-bottom:22px}
.lib-kop img{width:64px;height:64px;border-radius:50%;background:var(--green);padding:6px}
.lib-kop h1{font-size:clamp(34px,7vw,48px);color:var(--green)}
.lib-kop p{color:var(--muted);font-size:var(--fs-ui);margin-top:4px}
.lib-lijst{list-style:none;display:grid;gap:12px}
.lib-kaart{display:grid;grid-template-columns:96px minmax(0,1fr);gap:14px;align-items:center;background:var(--white);border-radius:var(--r);padding:10px;text-decoration:none;box-shadow:0 2px 10px rgba(20,24,21,.06);transition:transform .15s,box-shadow .15s}
.lib-kaart:hover{transform:translateY(-2px);box-shadow:0 6px 18px rgba(20,24,21,.12)}
.lib-foto{width:96px;height:96px;border-radius:10px;object-fit:cover;background:var(--green)}
.lib-geen{width:96px;height:96px;border-radius:10px;background:var(--green);display:grid;place-items:center}
.lib-geen img{width:62px;height:62px}
.lib-kaart b{display:block;font-family:var(--head);font-weight:800;text-transform:uppercase;letter-spacing:.5px;font-size:21px;line-height:1.05;color:var(--ink)}
.lib-kaart small{display:block;margin-top:6px;color:var(--muted);font-size:var(--fs-sm)}
.lib-nieuw{display:inline-block;background:var(--green);color:var(--white);font-family:var(--head);font-weight:800;letter-spacing:1.5px;text-transform:uppercase;font-size:12px;padding:3px 9px;border-radius:999px;margin-bottom:6px}
.lib-eerst{grid-template-columns:1fr;padding:0;overflow:hidden}
.lib-eerst .lib-foto,.lib-eerst .lib-geen{width:100%;height:auto;aspect-ratio:16/9;border-radius:0}
.lib-eerst .lib-geen img{width:110px;height:110px}
.lib-eerst .lib-tekst{padding:4px 16px 16px}
.lib-eerst b{font-size:clamp(26px,5vw,32px)}
.lib-leeg{background:var(--white);border-radius:var(--r);padding:22px;color:var(--muted)}
</style>`;

function kaart(l, n) {
  const href = linkVan(l.url);
  const foto = l.foto ? eigenFoto(l.foto) : "";
  const beeld = foto ? `<img class="lib-foto" src="${esc(foto)}" alt="" loading="${n < 3 ? "eager" : "lazy"}">`
    : `<span class="lib-geen"><img src="/assets/img/logo-licht.webp" alt=""></span>`;
  const doel = isExtern(href) ? ' target="_blank" rel="noopener"' : "";
  return `<li><a class="lib-kaart${n === 0 ? " lib-eerst" : ""}" href="${esc(href)}"${doel}>${beeld}<span class="lib-tekst">${n === 0 ? '<span class="lib-nieuw">Nieuw</span>' : ""}<b>${esc(l.titel)}</b><small>${esc(datum(l.datum, true))}</small></span></a></li>`;
}

export async function linkinbioPagina(env, request) {
  const links = await haalLinks(env);
  const lijst = links === null
    ? '<p class="lib-leeg">De links laden even niet. Kijk op de <a href="/blog">blog</a> of de <a href="/activiteiten">activiteiten</a>.</p>'
    : links.length ? `<ol class="lib-lijst">${links.map(kaart).join("")}</ol>`
    : '<p class="lib-leeg">Hier verschijnen de links uit onze posts. Kijk intussen op de <a href="/blog">blog</a>.</p>';
  const inhoud = `${CSS}<section class="lib"><div class="lib-wrap">
    <div class="lib-kop"><img src="/assets/img/logo-licht.webp" alt="Rover &amp; Co"><div><h1>Link in bio</h1><p>De links uit onze posts. De nieuwste staat bovenaan.</p></div></div>
    ${lijst}
  </div></section>`;
  return pagina(env, request, { titel: "Link in bio", pad: "/linkinbio", desc: "De links uit de posts van Rover & Co op Instagram en Facebook.", inhoud, noindex: true });
}
