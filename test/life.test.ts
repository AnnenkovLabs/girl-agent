import "./setup.js";
import assert from "node:assert/strict";
import test from "node:test";
import { normalizeConfig } from "../src/config.js";
import { blockAt, dayKey, draftDay, nextLook, parsePlan } from "../src/engine/life.js";
import { addDays, fromLocal, HOUR, MIN } from "../src/time.js";

const base = { slug: "lera", name: "Лера", age: 21, stage: "convinced", busySchedule: [{ label: "на парах", from: "09:00", to: "15:00", days: ["mon", "tue", "wed", "thu", "fri"] }] };

test("год её жизни без дыр и наложений, при любом сне", () => {
  for (const [sleepFrom, sleepTo] of [[0, 8], [23, 7], [4, 12], [22, 6]]) {
    const cfg = normalizeConfig({ ...base, sleepFrom, sleepTo, tz: "America/New_York" });
    let key = "2026-12-25", prevEnd: number | undefined;
    for (let i = 0; i < 365; i++, key = addDays(key, 1)) {
      const d = draftDay(cfg, key);
      if (prevEnd !== undefined) assert.equal(d.wake, prevEnd, `${key}: дни не стыкуются`);
      prevEnd = d.end;
      assert.equal(d.blocks[0]!.from, d.wake);
      assert.equal(d.blocks.at(-1)!.to, d.end);
      d.blocks.forEach((b, j) => { assert.ok(b.to > b.from, `${key} ${b.what}`); if (j) assert.equal(b.from, d.blocks[j - 1]!.to, `${key}: дыра`); });
      assert.equal(dayKey(cfg, d.wake), key);
      assert.equal(dayKey(cfg, d.end - 1), key);
    }
  }
});

test("в новогоднюю ночь она не спит, не на парах и не готовит ужин", () => {
  const cfg = normalizeConfig(base);
  const d = draftDay(cfg, "2026-12-31");
  assert.ok(!d.blocks.some(b => b.what === "на парах"));
  assert.match(blockAt(d, fromLocal("2027-01-01", 0, 0, cfg.tz)).what, /встречает Новый год/);
  assert.notEqual(blockAt(d, fromLocal("2027-01-01", 1, 0, cfg.tz)).phone, "sleep");
  assert.ok(draftDay(cfg, "2027-01-11").blocks.some(b => b.what === "на парах"), "после каникул пары возвращаются");
});

test("план от модели может быть кривым, день всё равно целый", () => {
  const cfg = normalizeConfig(base), draft = draftDay(cfg, "2027-01-12");
  const d = parsePlan(cfg, draft, "вот план:\n25:99-10:00 | free | ерунда\n16:00-17:00 | off | в зале\n16:30-18:00 | free | налезает\n19:00-20:00 | glance | ужинает\n* 16:20 | уронила гантель");
  d.blocks.forEach((b, i) => i && assert.equal(b.from, d.blocks[i - 1]!.to));
  assert.ok(d.blocks.some(b => b.what === "в зале"));
  assert.ok(d.blocks.some(b => b.what === "на парах"), "расписание модель отменить не может");
  assert.equal(d.moments.length, 1);
});

test("на сообщение она смотрит в разумный срок, а ночью после сна", () => {
  const cfg = normalizeConfig(base);
  const day = (at: number) => draftDay(cfg, dayKey(cfg, at));
  const waits: number[] = [];
  for (let i = 0; i < 300; i++) {
    const at = fromLocal(addDays("2027-01-11", i % 50), 17, i % 60, cfg.tz);
    const look = nextLook(cfg, day, at, 1);
    assert.ok(look >= at);
    waits.push(look - at);
  }
  waits.sort((a, b) => a - b);
  assert.ok(waits[150]! < 45 * MIN, `вечером обычно быстрее: ${waits[150]! / MIN}`);
  const night = fromLocal("2027-01-13", 4, 0, cfg.tz);
  assert.ok(nextLook({ ...cfg, nightWakeChance: 0 }, day, night, 1) - night > 2 * HOUR);
  assert.ok(nextLook({ ...cfg, pace: "instant" }, day, night, 1) - night < MIN);
});
