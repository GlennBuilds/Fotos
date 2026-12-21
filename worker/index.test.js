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
