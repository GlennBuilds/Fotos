// Fotoalbum-API: likes en reacties. Cloudflare Worker + D1 (gratis tier).
// Endpoints:
//   GET    /stats?album=<slug>&client=<id>   -> { likes:{photo:n}, comments:{photo:n}, mine:[photo] }
//   POST   /like      { photo, client }      -> { count, liked }   (toggle)
//   GET    /comments?photo=<slug>/<id>       -> { comments:[...] }
//   POST   /comments  { photo, name, text, client, website } -> { comment }
//   GET    /admin/recent        (Authorization: Bearer ADMIN_KEY) -> laatste 100 reacties
//   DELETE /admin/comments/<id> (Authorization: Bearer ADMIN_KEY) -> verbergt reactie
//   DELETE /comments/<id>?client=<id>        -> verbergt je eigen reactie
//   POST   /download  { photo, client, name } -> { ok }  (alleen als DOWNLOADS = "on"; COMMENTS = "off" zet reacties uit)

import { sendPush, b64u } from "./push.js";

const PHOTO_RE = /^[a-z0-9-]{1,80}\/[a-z0-9-]{1,40}$/;
const ALBUM_RE = /^[a-z0-9-]{1,80}$/;

// ---- meldingen
const siteCache = {};
// albums.json en fotonamen.json van de site, een uur bewaard; mislukt het ophalen, dan de volgende keer opnieuw
async function siteJson(env, file) {
  const c = siteCache[file];
  if (c && Date.now() - c.at < 3600000) return c.data;
  try {
    const r = await fetch(env.SITE_URL + file, { cf: { cacheTtl: 300 } });
    if (!r.ok) throw new Error(`status ${r.status}`);
    siteCache[file] = { data: await r.json(), at: Date.now() };
  } catch (e) { console.log("niet opgehaald", file, String(e)); }
  return siteCache[file]?.data || {};
}
const albumTitle = async (env, slug) =>
  (await siteJson(env, "albums.json"))[slug] || slug.replace(/^\d{4}-\d{2}-\d{2}-/, "").replace(/-/g, " ");
// Soortnamen per foto (uit de site, gemaakt door fotosite.py build) voor in meldingen.
const photoNames = (env) => siteJson(env, "fotonamen.json");
// Melding naar Glenns gekoppelde toestellen (eigen web push, zie push.js).
async function notify(env, { title, message, click, tag }) {
  const res = await sendPush(env, { title, body: message, url: click, tag });
  if (res.errors.length) console.log("push fouten", JSON.stringify(res.errors));
  return { ...res, status: res.sent > 0 ? 200 : 503 };
}

const sha256hex = async (s) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

// Eigenaar = admin-sleutel of een via koppelcode uitgegeven toesteltoken.
async function isOwner(req, env) {
  const auth = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/, "");
  if (!auth) return false;
  if (env.ADMIN_KEY && auth === env.ADMIN_KEY) return true;
  const row = await env.DB.prepare("SELECT 1 AS ok FROM owners WHERE token_hash=?").bind(await sha256hex(auth)).first("ok");
  return !!row;
}
const photoUrl = (env, photo) => {
  const [slug, id] = photo.split("/");
  return `${env.SITE_URL}album/${slug}/#${id}`;
};

// Melding per like/download (direct). Vaste tag per persoon+foto: aan/uit/aan geeft geen stapel meldingen.
async function likeNotify(env, photo, album, who, kind = "l") {
  if (env.BUNDEL === "on") return; // gaat via bundel()
  const [title, names] = await Promise.all([albumTitle(env, album), photoNames(env)]);
  const id = photo.split("/")[1];
  return notify(env, {
    title: kind === "d" ? `⬇️ ${who || "Iemand"} downloadde een foto` : `❤️ ${who || "Iemand"} vond een foto leuk`,
    message: `${names[photo] || `Foto ${id}`} · ${title}`,
    tag: `${kind}-${photo}-${(who || "").toLowerCase()}`,
    click: photoUrl(env, photo),
  });
}
// Heeft een ander toestel deze naam al, dan dezelfde schrijfwijze bewaren en teruggeven: SQLite's lower() kent geen é.
async function saveName(db, client, name, now) {
  const { results } = await db.prepare("SELECT name FROM clients WHERE client <> ? ORDER BY updated DESC").bind(client).all();
  const known = results.map((r) => r.name).find((n) => n.trim().toLowerCase() === name.toLowerCase());
  await db.prepare("INSERT INTO clients (client, name, updated) VALUES (?,?,?) ON CONFLICT(client) DO UPDATE SET name=excluded.name, updated=excluded.updated")
    .bind(client, known || name, now).run();
  return known;
}
const cleanName = (n) => String(n || "").replace(/\s+/g, " ").trim().slice(0, 40);

// Eén persoon = alle toestellen met dezelfde naam (hoofdletters/spaties maken niet uit); zonder naam = het toestel zelf.
const PERSON = "CASE WHEN c.name IS NOT NULL AND trim(c.name) <> '' THEN 'n:' || lower(trim(c.name)) ELSE 'c:' || l.client END";
async function nameOf(db, client) {
  return (await db.prepare("SELECT name FROM clients WHERE client=?").bind(client).first("name")) || "";
}
// alle toestellen van deze persoon; bind(client, naam)
const DEVICES = "(client=? OR client IN (SELECT client FROM clients WHERE trim(name) <> '' AND lower(trim(name)) = lower(trim(?))))";
async function photoCount(db, photo) {
  return db.prepare(`SELECT COUNT(DISTINCT ${PERSON}) AS n FROM likes l LEFT JOIN clients c ON c.client=l.client WHERE l.photo=?`)
    .bind(photo).first("n");
}

// BUNDEL = "on" (met een cron in de config): één melding per persoon in plaats van één per foto.
// Wacht tot het 2 minuten stil is, maar hooguit een kwartier. Reacties blijven meteen komen.
async function bundel(env, now) {
  const db = env.DB;
  const tot = Number(await db.prepare("SELECT value FROM meta WHERE key='gemeld_tot'").first("value"));
  const zet = (ts) => db.prepare("INSERT INTO meta (key, value) VALUES ('gemeld_tot', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(String(ts)).run();
  if (!tot) { await zet(now); return []; } // eerste keer: niets van vroeger melden
  const uit = (tabel) => `SELECT '${tabel}' AS soort, ${PERSON} AS pk, COALESCE(c.name, '') AS wie, l.photo, l.album, l.created FROM ${tabel} l LEFT JOIN clients c ON c.client=l.client WHERE l.created > ?1`;
  const rows = (await db.prepare(`${uit("likes")} UNION ALL ${uit("downloads")} ORDER BY created`).bind(tot).all()).results;
  if (!rows.length) return [];
  const laatst = rows.at(-1).created;
  if (laatst > now - 120000 && rows[0].created > now - 900000) return [];
  const names = await photoNames(env), personen = new Map();
  for (const r of rows) personen.set(r.pk, [...(personen.get(r.pk) || []), r]);
  const berichten = await Promise.all([...personen.values()].map(async (rs) => {
    const wie = rs[0].wie || "Iemand", fotos = [...new Set(rs.map((r) => r.photo))];
    const n = (soort) => new Set(rs.filter((r) => r.soort === soort).map((r) => r.photo)).size;
    const l = n("likes"), d = n("downloads"), zoveel = (x) => (x === 1 ? "een foto" : `${x} foto's`);
    const titels = await Promise.all([...new Set(rs.map((r) => r.album))].map((a) => albumTitle(env, a)));
    return {
      title: l ? `❤️ ${wie} vond ${zoveel(l)} leuk${d ? ` en downloadde er ${d}` : ""}` : `⬇️ ${wie} downloadde ${zoveel(d)}`,
      message: (fotos.length === 1 ? `${names[fotos[0]] || `Foto ${fotos[0].split("/")[1]}`} · ` : "") + titels.join(", "),
      tag: `b-${rs[0].pk}-${laatst}`,
      click: fotos.length === 1 ? photoUrl(env, fotos[0]) : `${env.SITE_URL}beheer/#nieuw`, // met #: anders stuurt een net geopende beginscherm-app door naar de albums
    };
  }));
  // pas na het versturen afvinken: kwam er op geen enkel toestel iets aan (storing), dan de volgende ronde opnieuw
  let klaar = false;
  for (const b of berichten) { const r = await notify(env, b); klaar ||= r.sent > 0 || !r.total; }
  if (klaar) await zet(laatst);
  return berichten;
}

export default {
  async scheduled(event, env) {
    return env.BUNDEL === "on" ? bundel(env, event.scheduledTime) : []; // antwoord is voor de test
  },

  async fetch(req, env, ctx) {
    const origin = req.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
    const cors = {
      // alleen voor bekende sites; nooit het eigen adres teruggeven, dat van de familiesite is geheim
      ...(allowed.includes(origin) && { "Access-Control-Allow-Origin": origin }),
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    };
    const json = (code, obj) =>
      new Response(JSON.stringify(obj), { status: code, headers: { "Content-Type": "application/json", ...cors } });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "");
    const q = url.searchParams;
    const db = env.DB;

    try {
      // BESLOTEN = "on": alleen antwoord aan de eigen site, want het adres daarvan is geheim en dat van deze dienst is te raden
      if (env.BESLOTEN === "on" && !allowed.includes(origin) && !/^\/(owner|admin)\//.test(path)) return json(403, { error: "Geen toegang" });
      if (env.COMMENTS === "off" && path.startsWith("/comments")) return json(403, { error: "Reacties staan uit." });
      const own = path.match(/^\/comments\/(\d+)$/);
      if (req.method === "DELETE" && own) { // eigen reactie weghalen = verbergen (zelfde toestel)
        await db.prepare("UPDATE comments SET hidden=1 WHERE id=? AND client=?").bind(Number(own[1]), q.get("client") || "-").run();
        return json(200, { ok: true });
      }
      if (req.method === "GET" && path === "/stats") {
        const album = q.get("album") || "", client = q.get("client") || "";
        if (!ALBUM_RE.test(album)) return json(400, { error: "Ongeldig album" });
        const me = client ? await nameOf(db, client) : "";
        const [l, c, m] = await db.batch([
          db.prepare(`SELECT l.photo, COUNT(DISTINCT ${PERSON}) AS n FROM likes l LEFT JOIN clients c ON c.client=l.client WHERE l.album=? GROUP BY l.photo`).bind(album),
          db.prepare("SELECT photo, COUNT(*) AS n FROM comments WHERE album=? AND hidden=0 GROUP BY photo").bind(album),
          db.prepare("SELECT DISTINCT l.photo FROM likes l LEFT JOIN clients c ON c.client=l.client WHERE l.album=? AND (l.client=? OR (? <> '' AND lower(trim(c.name)) = lower(trim(?))))")
            .bind(album, client, me, me),
        ]);
        const toMap = (r) => Object.fromEntries(r.results.map((x) => [x.photo, x.n]));
        return json(200, { likes: toMap(l), comments: toMap(c), mine: m.results.map((x) => x.photo), name: me });
      }

      if (req.method === "GET" && path === "/comments") {
        const photo = q.get("photo") || "";
        if (!PHOTO_RE.test(photo)) return json(400, { error: "Ongeldige foto" });
        const r = await db
          .prepare("SELECT id, name, text, created, client=? AS mine FROM comments WHERE photo=? AND hidden=0 ORDER BY created")
          .bind(q.get("client") || "-", photo).all();
        return json(200, { comments: r.results });
      }

      if (req.method === "POST" && (path === "/like" || path === "/comments" || (path === "/download" && env.DOWNLOADS === "on"))) {
        // per IP-adres (het toestel-id verzint de afzender zelf); zonder binding LIMIET geen grens
        if (env.LIMIET && !(await env.LIMIET.limit({ key: req.headers.get("CF-Connecting-IP") || "-" })).success)
          return json(429, { error: "Even rustig aan — probeer het zo nog eens." });
        let b = {};
        try { b = await req.json(); } catch (e) { /* leeg */ }
        const photo = String(b.photo || ""), client = String(b.client || "").slice(0, 64);
        if (!PHOTO_RE.test(photo) || client.length < 8) return json(400, { error: "Ongeldig verzoek" });
        const album = photo.split("/")[0];
        const now = Date.now();

        if (path === "/download") {
          const name = cleanName(b.name), before = await nameOf(db, client);
          if (name && name.toLowerCase() !== before.toLowerCase()) await saveName(db, client, name, now);
          await db.prepare("INSERT INTO downloads (photo, album, client, created) VALUES (?,?,?,?)").bind(photo, album, client, now).run();
          ctx.waitUntil(likeNotify(env, photo, album, name || before, "d").catch(() => {}));
          return json(200, { ok: true });
        }

        if (path === "/like") {
          let likeName = cleanName(b.name);
          const before = await nameOf(db, client);
          let welcome = false;
          if (likeName && likeName.toLowerCase() !== before.toLowerCase()) {
            // nieuwe naam op dit toestel: bestaat deze persoon al (ander toestel)? dan herkennen en dezelfde schrijfwijze gebruiken
            const known = await saveName(db, client, likeName, now);
            if (known) { welcome = true; likeName = known; }
          } else likeName = before; // de bewaarde schrijfwijze, anders vindt SQLite de andere toestellen niet
          const me = likeName;
          const has = await db.prepare(`SELECT COUNT(*) AS n FROM likes WHERE photo=? AND ${DEVICES}`).bind(photo, client, me).first("n");
          // 'like' = gewenste stand (nieuwe site); zonder 'like' (oude versie in cache) = omschakelen
          const want = typeof b.like === "boolean" ? b.like : has === 0;
          if (want && !has) {
            await db.prepare("INSERT OR IGNORE INTO likes (photo, album, client, created) VALUES (?,?,?,?)")
              .bind(photo, album, client, now).run();
            ctx.waitUntil(likeNotify(env, photo, album, me).catch(() => {}));
          } else if (!want && has) {
            await db.prepare(`DELETE FROM likes WHERE photo=? AND ${DEVICES}`).bind(photo, client, me).run();
          }
          return json(200, { count: await photoCount(db, photo), liked: want, welcome: welcome ? me : "", name: me });
        }

        if (b.website) return json(200, { ok: true }); // honeypot voor spambots
        const name = cleanName(b.name);
        const text = String(b.text || "").trim().slice(0, 1000);
        if (!name || !text) return json(400, { error: "Vul je naam en een reactie in." });
        const recent = await db.prepare("SELECT COUNT(*) AS n FROM comments WHERE client=? AND created>?")
          .bind(client, now - 600000).first("n");
        if (recent >= 8) return json(429, { error: "Even rustig aan — probeer het zo nog eens." });
        const r = await db
          .prepare("INSERT INTO comments (photo, album, name, text, client, created) VALUES (?,?,?,?,?,?)")
          .bind(photo, album, name, text, client, now).run();
        await saveName(db, client, name, now);
        ctx.waitUntil(albumTitle(env, album).then((t) => notify(env, {
          title: `💬 ${name} · ${t}`,
          message: text,
          tag: `c-${r.meta.last_row_id}`,
          click: photoUrl(env, photo),
        })).catch(() => {}));
        return json(200, { comment: { id: r.meta.last_row_id, name, text, created: now } });
      }

      // ---- eigenaar: koppelen met eenmalige code (aangemaakt door Claude in meta.pair_code = "123456|verloopt_ms")
      if (req.method === "POST" && path === "/owner/pair") {
        let b = {};
        try { b = await req.json(); } catch (e) { /* leeg */ }
        const code = String(b.code || "").replace(/\D/g, "");
        const stored = await db.prepare("SELECT value FROM meta WHERE key='pair_code'").first("value");
        const [want, exp, usesLeft] = String(stored || "").split("|");
        const verlopen = () => json(400, { error: "Deze koppelcode is verlopen of al gebruikt. Vraag een nieuwe aan." });
        if (!want || Date.now() > Number(exp)) return verlopen();
        // eerst tellen, dan pas nakijken: ook veel pogingen tegelijk komen niet boven de tien uit
        const tries = await db.prepare("INSERT INTO meta (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1 RETURNING value")
          .bind(`pair_tries ${want}|${exp}`).first("value"); // per code, dus een nieuwe code begint weer bij nul
        if (Number(tries) > 10) return verlopen();
        if (code !== want) return json(400, { error: "Onjuiste koppelcode." });
        const token = b64u(crypto.getRandomValues(new Uint8Array(32)));
        await db.batch([
          db.prepare("INSERT INTO owners (token_hash, label, created) VALUES (?,?,?)")
            .bind(await sha256hex(token), String(b.label || "").slice(0, 80), Date.now()),
          // code mag binnen de geldigheid een paar keer gebruikt worden (Safari en beginscherm-app hebben aparte opslag)
          Number(usesLeft) > 1
            ? db.prepare("UPDATE meta SET value=? WHERE key='pair_code'").bind(`${want}|${exp}|${Number(usesLeft) - 1}`)
            : db.prepare("DELETE FROM meta WHERE key LIKE 'pair_%'"),
        ]);
        return json(200, { token });
      }

      if (path.startsWith("/owner/") || path.startsWith("/admin/")) {
        if (!(await isOwner(req, env))) return json(401, { error: "Geen toegang" });
        const route = path.replace(/^\/(owner|admin)/, "");
        if (req.method === "POST" && route === "/subscribe") {
          let b = {};
          try { b = await req.json(); } catch (e) { /* leeg */ }
          const s = b.subscription || {};
          const keys = s.keys || {};
          if (!/^https:\/\//.test(s.endpoint || "") || !keys.p256dh || !keys.auth) return json(400, { error: "Ongeldig abonnement" });
          await db.prepare("INSERT INTO push_subs (endpoint, p256dh, auth, created) VALUES (?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth")
            .bind(s.endpoint, keys.p256dh, keys.auth, Date.now()).run();
          return json(200, { ok: true });
        }
        if (req.method === "POST" && (route === "/test" || route === "/test-notify")) {
          return json(200, await notify(env, { title: "✅ Meldingen staan aan", message: "Je krijgt nu een melding bij nieuwe likes en reacties.", click: env.SITE_URL, tag: "test" }));
        }
        // tijdlijn voor de beheerpagina: per persoon per foto één like (eerste tijdstip) + reacties
        if (req.method === "GET" && route === "/timeline") {
          const [l, c] = await db.batch([
            db.prepare(`SELECT l.photo, l.album, ${PERSON} AS pk, COALESCE(MAX(c.name), '') AS wie, MIN(l.created) AS created ` +
              "FROM likes l LEFT JOIN clients c ON c.client=l.client GROUP BY l.photo, pk ORDER BY created DESC LIMIT 5000"),
            db.prepare("SELECT id, photo, album, name, text, created FROM comments WHERE hidden=0 ORDER BY created DESC LIMIT 1000"),
          ]);
          const dl = env.DOWNLOADS === "on" ? (await db.prepare(`SELECT l.photo, l.album, ${PERSON} AS pk, COALESCE(c.name, '') AS wie, l.created ` +
            "FROM downloads l LEFT JOIN clients c ON c.client=l.client ORDER BY l.created DESC LIMIT 5000").all()).results : undefined;
          return json(200, { likes: l.results, comments: c.results, downloads: dl });
        }
        if (req.method === "GET" && route === "/activity") {
          const since = Number(q.get("since")) || 0;
          const [l, c] = await db.batch([
            db.prepare(`SELECT COUNT(*) AS n FROM (SELECT DISTINCT l.photo, ${PERSON} FROM likes l LEFT JOIN clients c ON c.client=l.client WHERE l.created>?)`).bind(since),
            db.prepare("SELECT COUNT(*) AS n FROM comments WHERE created>? AND hidden=0").bind(since),
          ]);
          const dl = env.DOWNLOADS === "on" ? await db.prepare("SELECT COUNT(*) AS n FROM downloads WHERE created>?").bind(since).first("n") : 0;
          return json(200, { likes: l.results[0].n, comments: c.results[0].n, downloads: dl });
        }
        if (req.method === "GET" && route === "/overview") {
          const [l, c] = await db.batch([
            db.prepare("SELECT l.album, COALESCE(MAX(c.name), 'Anoniem') AS wie, MIN(l.client) AS client, COUNT(DISTINCT l.photo) AS likes, MAX(l.created) AS laatst, " +
              "GROUP_CONCAT(DISTINCT substr(l.photo, instr(l.photo, '/') + 1)) AS fotos, COUNT(DISTINCT l.client) AS toestellen FROM likes l LEFT JOIN clients c ON c.client=l.client " +
              `GROUP BY l.album, ${PERSON} ORDER BY laatst DESC`),
            db.prepare("SELECT id, photo, album, name, text, created FROM comments WHERE hidden=0 ORDER BY created DESC LIMIT 50"),
          ]);
          const albums = [...new Set([...l.results, ...c.results].map((r) => r.album))];
          const titles = Object.fromEntries(await Promise.all(albums.map(async (a) => [a, await albumTitle(env, a)])));
          const likes = l.results.map(({ client, ...r }) => ({ ...r, toestel: client.slice(0, 6) }));
          return json(200, { titles, likes, comments: c.results, site: env.SITE_URL });
        }
        if (req.method === "GET" && route === "/likes") {
          const r = await db.prepare(
            "SELECT l.album, COALESCE(MAX(c.name), 'anoniem (' || substr(MIN(l.client),1,6) || ')') AS wie, COUNT(DISTINCT l.photo) AS likes, " +
            `COUNT(DISTINCT l.client) AS toestellen, MAX(l.created) AS laatst FROM likes l LEFT JOIN clients c ON c.client=l.client GROUP BY l.album, ${PERSON} ORDER BY laatst DESC`).all();
          return json(200, { likes: r.results });
        }
        if (req.method === "GET" && route === "/recent") {
          const r = await db.prepare("SELECT * FROM comments ORDER BY created DESC LIMIT 100").all();
          return json(200, { comments: r.results });
        }
        const m = route.match(/^\/comments\/(\d+)$/);
        if (req.method === "DELETE" && m) {
          await db.prepare("UPDATE comments SET hidden=1 WHERE id=?").bind(Number(m[1])).run();
          return json(200, { ok: true });
        }
      }
      return json(404, { error: "Niet gevonden" });
    } catch (e) {
      console.error(req.method, path, e);
      return json(500, { error: "Er ging iets mis, probeer het later nog eens." });
    }
  },
};
