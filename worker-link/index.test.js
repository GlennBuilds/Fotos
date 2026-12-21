// node --test worker-link
import { test } from "node:test";
import assert from "node:assert/strict";
import { find } from "./index.js";

test("een gedeelde korte link blijft naar het oudste album gaan", () => {
  const albums = { "2027-10-20-paddestoelen": "Paddestoelen", "2026-11-07-paddestoelen-wielewaal": "Paddestoelen" };
  assert.equal(find(albums, "paddestoelen"), "2026-11-07-paddestoelen-wielewaal");
  assert.equal(find(albums, "2027-10-20-paddestoelen"), "2027-10-20-paddestoelen");
  assert.equal(find(albums, "onbekend"), null);
});
