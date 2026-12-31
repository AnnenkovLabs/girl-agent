import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = process.env.GIRL_AGENT_DATA = mkdtempSync(path.join(os.tmpdir(), "ga-old-"));
const { readConfig, readText } = await import("../src/config.js");
const { Store } = await import("../src/db.js");
const { importLegacy } = await import("../src/legacy.js");

function profile(slug: string, cfg: object, files: Record<string, string>) {
  const dir = path.join(root, slug);
  for (const [name, text] of Object.entries({ "config.json": JSON.stringify({ slug, ...cfg }), ...files })) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  const c = readConfig(slug)!, store = new Store(dir);
  return { dir, c, store, count: importLegacy(c, store) };
}

test("переписка, отношения и память 0.4 переезжают, а чужое не смешивается с вашим", () => {
  const log = `[2026-07-01T18:00:00.000Z] он(42): привет
вторая строка <!--from:42-->
  -> она: приветик <!--from:42-->
  -> ignored (short: лень) <!--from:42-->
[2026-07-01T18:05:00.000Z] другой(99): кто это <!--from:99-->
  -> она: не скажу <!--from:99-->
  ~ edit "а" → "б"
[stage-transition] tg-given-cold → convinced (ok) <!--from:42-->
`;
  const { c, store, count } = profile("lena", { name: "Лена", age: 22, ownerId: 42, stage: "tg-given-cold" }, {
    "log/2026-07-01.md": log,
    "relationship.md": `stage: convinced\n<!--score:{"interest":61,"trust":40,"attraction":33,"annoyance":5,"cringe":0}-->\n`,
    "memory/long-term.md": "# Память\n- [2026-06-30] его зовут Олег, он учит японский\n",
    "memory/daily/2026-06-30.md": "# 2026-06-30\nДолго болтали про Японию."
  });
  assert.deepEqual(store.messages("owner").map(m => [m.who, m.text]), [["him", "привет\nвторая строка"], ["her", "приветик"]]);
  assert.equal(store.messages("tg:99").length, 2);
  assert.equal(count!.messages, 4);
  assert.match(store.notes("him")[0]!.text, /японский/);
  assert.match(store.diary()[0]!.text, /Японию/);
  const heart = store.get<{ stage: string; score: { interest: number } }>("heart")!;
  assert.equal(heart.stage, "convinced");
  assert.equal(heart.score.interest, 61);
  assert.equal(importLegacy(c, store), undefined, "второй раз не переносит");
});

test("профилю младше 18 возраст и характер заменяются", () => {
  const { dir, c } = profile("young", { name: "Аня", age: 16 }, { "persona.md": "школьница, 10 класс", "relationship.md": "stage: convinced" });
  assert.equal(c.age, 18);
  assert.doesNotMatch(readText("young", "persona.md"), /школ/);
  assert.match(readFileSync(path.join(dir, "persona.old.md"), "utf8"), /школьница/);
});
