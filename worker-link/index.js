// Korte links: glennfoto.nl/<naam> stuurt door naar het album op de bestaande site.
// De albumlijst komt uit albums.json van de site zelf, dus nieuwe albums werken vanzelf.
const SITES = {
  "glennfoto.nl": "https://glennbuilds.github.io/Fotos/",
};
const FALLBACK = "glennfoto.nl";

const norm = (s) =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export function find(albums, key) {
  const slugs = Object.keys(albums).sort().reverse(); // nieuwste eerst
  const short = (slug) => slug.replace(/^\d{4}-\d{2}-\d{2}-/, "");
  return (
    slugs.find((s) => s === key) ||
    slugs.find((s) => short(s) === key) ||
    slugs.find((s) => norm(String(albums[s])) === key) ||
    slugs.find((s) => short(s).startsWith(key + "-")) ||
    null
  );
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const base = SITES[url.hostname.replace(/^www\./, "")] || SITES[FALLBACK];
    let key = "";
    try { key = norm(decodeURIComponent(url.pathname)); } catch (e) {}
    let target = base;
    if (key) {
      try {
        const r = await fetch(base + "albums.json", { cf: { cacheTtl: 300, cacheEverything: true } });
        const slug = r.ok ? find(await r.json(), key) : null;
        if (slug) target = `${base}album/${slug}/`;
      } catch (e) {}
    }
    return new Response(null, {
      status: 302,
      headers: { Location: target, "Cache-Control": "public, max-age=300" },
    });
  },
};
