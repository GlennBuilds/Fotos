// Draait de echte Worker-code tegen een lege, lokale D1-database: npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getPlatformProxy } from "wrangler";
import worker from "./index.js";

const FOTO = "2026-01-01-test/1";
let proxy, env;
before(async () => {
  proxy = await getPlatformProxy({ configPath: new URL("wrangler.toml", import.meta.url).pathname, persist: false });
  env = { DB: proxy.env.DB, ALLOWED_ORIGINS: "", SITE_URL: "http://127.0.0.1:1/", ADMIN_KEY: "sleutel" };
  const sql = readFileSync(new URL("schema.sql", import.meta.url), "utf8").replace(/--.*$/gm, "");
  for (const s of sql.split(";").map((x) => x.trim()).filter(Boolean)) await env.DB.prepare(s).run();
});
after(() => proxy.dispose());

async function call(method, path, body, extra = {}, headers = {}) {
  const jobs = [];
  const r = await worker.fetch(new Request("http://x" + path, { method, headers, body: body && JSON.stringify(body) }), { ...env, ...extra }, { waitUntil: (p) => jobs.push(p) });
  await Promise.all(jobs);
  return { status: r.status, ...(await r.json()) };
}
const like = (client, name, on) => call("POST", "/like", { photo: FOTO, client, name, like: on });

test("zelfde naam op twee toestellen = één persoon", async () => {
  assert.equal((await like("toestel-a1", "Oma", true)).count, 1);
  const b = await like("toestel-b2", " oma ", true);
  assert.deepEqual([b.count, b.liked, b.welcome], [1, true, "Oma"]);
  assert.equal((await like("toestel-c3", "John", true)).count, 2);
  assert.deepEqual((await call("GET", "/stats?album=2026-01-01-test&client=toestel-b2")).mine, [FOTO]);
  assert.equal((await like("toestel-b2", "Oma", false)).count, 1); // weghalen op het ene toestel geldt voor de persoon
  assert.equal((await like("toestel-d4", "Élise", true)).count, 2);
  await call("POST", "/comments", { photo: "2026-01-01-test/9", client: "toestel-e5", name: "élise", text: "Mooi" }); // naam bewaard via een reactie
  assert.equal((await like("toestel-e5", "élise", true)).count, 2);
  assert.equal((await like("toestel-e5", "élise", false)).count, 1); // ook het hartje van het eerste toestel is weg
  await like("toestel-d4", "Élise", true);
  const f = await like("toestel-f6", "ÉLISE", true);
  assert.deepEqual([f.count, f.welcome], [2, "Élise"]);
});

test("één persoon met meer dan 100 toestellen kan blijven liken", async () => {
  const foto = "2026-01-01-test/2", nu = Date.now();
  await env.DB.batch(Array.from({ length: 120 }, (_, i) => env.DB.prepare("INSERT INTO clients VALUES (?,?,?)").bind(`toestel-veel-${i}`, "Veel", nu)));
  const doe = (client, on) => call("POST", "/like", { photo: foto, client, name: "Veel", like: on });
  assert.equal((await doe("toestel-veel-1", true)).count, 1);
  assert.equal((await doe("toestel-veel-2", false)).count, 0);
});

test("een onbekende site krijgt het toegestane adres niet te zien", async () => {
  const cors = async (Origin) => (await worker.fetch(new Request("http://x/", { headers: { Origin } }), { ...env, ALLOWED_ORIGINS: "https://geheim.example" }, {})).headers.get("Access-Control-Allow-Origin");
  assert.equal(await cors("https://vreemd.example"), null);
  assert.equal(await cors("https://geheim.example"), "https://geheim.example");
});

test("alleen je eigen reactie verwijderen", async () => {
  const { comment } = await call("POST", "/comments", { photo: FOTO, client: "toestel-a1", name: "Oma", text: "Mooi" });
  const lijst = async () => (await call("GET", `/comments?photo=${FOTO}`)).comments.length;
  await call("DELETE", `/comments/${comment.id}?client=toestel-c3`);
  assert.equal(await lijst(), 1);
  await call("DELETE", `/comments/${comment.id}?client=toestel-a1`);
  assert.equal(await lijst(), 0);
});

test("beheer alleen met sleutel, en een grens per IP-adres", async () => {
  assert.equal((await call("GET", "/admin/likes")).status, 401);
  assert.equal((await call("GET", "/admin/likes", null, {}, { Authorization: "Bearer sleutel" })).status, 200);
  const vol = { LIMIET: { limit: async () => ({ success: false }) } };
  assert.equal((await call("POST", "/like", { photo: FOTO, client: "toestel-d4", like: true }, vol)).status, 429);
});

test("koppelcode: hooguit tien pogingen, ook tegelijk, en daarna niet meer te gebruiken", async () => {
  const code = (tot, keer) => env.DB.prepare("INSERT OR REPLACE INTO meta VALUES ('pair_code', ?)").bind(`123456|${tot}|${keer}`).run();
  const koppel = (c) => call("POST", "/owner/pair", { code: c });
  await code(Date.now() - 1, 1);
  assert.equal((await koppel("123456")).status, 400); // verlopen
  await code(Date.now() + 60000, 2);
  const { token } = await koppel("123456");
  assert.equal((await call("GET", "/owner/activity", null, {}, { Authorization: `Bearer ${token}` })).status, 200);
  assert.equal((await koppel("123456")).status, 200);
  assert.equal((await koppel("123456")).status, 400); // twee keer gebruikt, dus op
  await code(Date.now() + 60000, 1);
  const fout = await Promise.all(Array.from({ length: 40 }, () => koppel("000000")));
  assert.equal(fout.filter((r) => r.error === "Onjuiste koppelcode.").length, 10);
  assert.equal((await koppel("123456")).status, 400); // goed geraden na tien fouten telt niet meer
  await code(Date.now() + 90000, 1);
  assert.equal((await koppel("123456")).status, 200); // een nieuwe code begint weer bij nul
});

test("hetzelfde toestel mag zich steeds opnieuw aanmelden voor meldingen", async () => {
  const meld = (subscription, sleutel = "sleutel") => call("POST", "/owner/subscribe", { subscription }, {}, { Authorization: `Bearer ${sleutel}` });
  const toestel = (auth) => ({ endpoint: "https://push.example/1", keys: { p256dh: "p", auth } });
  assert.equal((await meld(toestel("oud"), "fout")).status, 401);
  assert.equal((await meld({ endpoint: "https://push.example/1" })).status, 400);
  assert.equal((await meld(toestel("oud"))).status, 200);
  assert.equal((await meld(toestel("nieuw"))).status, 200);
  assert.deepEqual((await env.DB.prepare("SELECT endpoint, auth FROM push_subs").all()).results, [{ endpoint: "https://push.example/1", auth: "nieuw" }]);
  await env.DB.prepare("DELETE FROM push_subs").run(); // anders proberen de volgende tests echt te versturen
});

test("bundel: één melding per persoon, pas als het stil is", async () => {
  const aan = { BUNDEL: "on", DOWNLOADS: "on" }, T = Date.now(), A = "2026-01-01-test";
  const cron = (ts, extra = aan) => worker.scheduled({ scheduledTime: ts }, { ...env, ...extra });
  assert.deepEqual(await cron(T, {}), []); // staat uit op de openbare site
  assert.deepEqual(await cron(T - 1), []); // eerste keer: niets van vroeger
  await new Promise((r) => setTimeout(r, 5));
  for (const i of [11, 12, 13]) await call("POST", "/like", { photo: `${A}/${i}`, client: "toestel-bundel", name: "Jo", like: true }, aan);
  for (const i of [11, 11, 14]) await call("POST", "/download", { photo: `${A}/${i}`, client: "toestel-bundel", name: "Jo" }, aan);
  await call("POST", "/download", { photo: `${A}/15`, client: "toestel-zonder", name: "" }, aan);
  assert.deepEqual(await cron(Date.now() + 1000), []); // nog bezig
  const m = await cron(Date.now() + 121000);
  assert.deepEqual(m.map((x) => x.title), ["❤️ Jo vond 3 foto's leuk en downloadde er 2", "⬇️ Iemand downloadde een foto"]);
  assert.match(m[0].click, /beheer\/#/); assert.match(m[1].click, /#15$/);
  assert.deepEqual(await cron(Date.now() + 240000), []); // niet twee keer
  // storing bij het versturen: niets aangekomen, dus de volgende ronde opnieuw
  await call("POST", "/like", { photo: `${A}/16`, client: "toestel-bundel", name: "Jo", like: true }, aan);
  await env.DB.prepare("INSERT INTO push_subs VALUES ('http://127.0.0.1:1/', 'x', 'x', 0)").run();
  assert.equal((await cron(Date.now() + 121000)).length, 1);
  await env.DB.prepare("DELETE FROM push_subs").run();
  assert.equal((await cron(Date.now() + 121000)).length, 1);
  assert.deepEqual(await cron(Date.now() + 121000), []);
});

test("besloten dienst antwoordt alleen aan de eigen site", async () => {
  const dicht = { BESLOTEN: "on", ALLOWED_ORIGINS: "https://geheim.example" }, thuis = { Origin: "https://geheim.example" };
  const bericht = { photo: "2026-01-01-test/gastenboek", client: "toestel-besloten", name: "Jo", text: "Hoi" };
  for (const h of [{}, { Origin: "https://ander.example" }]) {
    assert.equal((await call("GET", `/comments?photo=${bericht.photo}`, null, dicht, h)).status, 403);
    assert.equal((await call("GET", "/stats?album=2026-01-01-test", null, dicht, h)).status, 403);
    assert.equal((await call("POST", "/comments", bericht, dicht, h)).status, 403);
  }
  assert.equal((await call("POST", "/comments", bericht, dicht, thuis)).status, 200);
  assert.equal((await call("GET", `/comments?photo=${bericht.photo}`, null, dicht, thuis)).comments.length, 1);
  assert.equal((await call("GET", "/admin/likes", null, dicht, { Authorization: "Bearer sleutel" })).status, 200); // beheer heeft een eigen sleutel
});
