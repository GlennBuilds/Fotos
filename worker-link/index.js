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
  const slugs = Object.keys(albums).sort(); // oudste eerst: een gedeelde link blijft naar hetzelfde album gaan
  const short = (slug) => slug.replace(/^\d{4}-\d{2}-\d{2}-/, "");
  return (
    slugs.find((s) => s === key) ||
    slugs.find((s) => short(s) === key || norm(String(albums[s])) === key) ||
    slugs.find((s) => short(s).startsWith(key + "-")) ||
    null
  );
}

// Besloten sites: geheim woord -> adres. Staat niet in de code maar in het
// Worker-secret PRIVE (JSON, bv. {"woord": "https://.../"}), want de repo is openbaar.
function prive(env) {
  try { return JSON.parse((env && env.PRIVE) || "{}"); } catch (e) { return {}; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let base = SITES[url.hostname.replace(/^www\./, "")] || SITES[FALLBACK];
    let parts = [];
    try {
      parts = decodeURIComponent(url.pathname).split("/").map(norm).filter(Boolean);
    } catch (e) {}
    let besloten = false;
    const besl = prive(env);
    const geheim = Object.hasOwn(besl, parts[0]) && besl[parts[0]]; // hasOwn: "constructor" bestaat op elk object
    if (geheim) { base = geheim; parts = parts.slice(1); besloten = true; }
    const key = parts.join("-");
    let target = base;
    if (key) {
      try {
        const r = await fetch(base + "albums.json", { cf: { cacheTtl: 300, cacheEverything: true } });
        const slug = r.ok ? find(await r.json(), key) : null;
        if (slug) target = `${base}album/${slug}/`;
      } catch (e) {}
    }
    const headers = { Location: target, "Cache-Control": besloten ? "no-store" : "public, max-age=300" };
    if (besloten) { headers["X-Robots-Tag"] = "noindex"; headers["Referrer-Policy"] = "no-referrer"; }
    return new Response(null, { status: 302, headers });
  },
};
