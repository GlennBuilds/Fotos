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
