import "./setup.js";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Channel, Incoming } from "../src/channel.js";
import { normalizeConfig } from "../src/config.js";
import { Store } from "../src/db.js";
import { Girl, OWNER } from "../src/girl.js";
import type { Ask } from "../src/llm.js";
import { LLMError } from "../src/llm.js";
import { fromLocal, HOUR, MIN } from "../src/time.js";

/** Вся Лера целиком, только часы виртуальные, а модель и Telegram подставные. */
function world(cfg: Record<string, unknown> = {}, reply: (a: Ask, n: number) => string | Error = (_, n) => `<msg>${n ? `ответ номер ${n}` : "ага"}</msg>`) {
  let now = fromLocal("2027-01-13", 18, 0, "Europe/Moscow"), n = 0, tg = 1000;
  const asks: Ask[] = [], sent: { chat: number; text: string; at: number }[] = [];
  let emit!: (e: Incoming) => void, link = true;
  const channel: Channel = {
    start: async on => { emit = on; return { id: 77, username: "lera" }; },
    stop: async () => {}, typing: async () => {}, read: async () => {}, react: async () => {}, edit: async () => {}, remove: async () => {},
    send: async (chat, text) => { if (!link) throw new Error("нет сети"); sent.push({ chat, text, at: now }); return ++tg; }
  };
  const llm = async (a: Ask) => {
    if (/придумываешь один/.test(a.system)) return "";
    if (/перебираешь его перед сном/.test(a.system)) return "<diary>болтали с ним весь вечер</diary><portrait>Его зовут Саша, он программист</portrait>";
    asks.push(a);
    const r = reply(a, n++);
    if (r instanceof Error) throw r;
    return r;
  };
  const store = new Store(mkdtempSync(path.join(os.tmpdir(), "ga-")));
  const config = normalizeConfig({ slug: "t", name: "Лера", age: 21, stage: "convinced", mode: "bot", ignoreTendency: 0, nightWakeChance: 0, llm: { presetId: "openai", model: "x" }, ...cfg });
  const girl = new Girl(config, { now: () => now, sleep: async ms => { now += Math.min(ms, 60_000); }, llm, smallLlm: llm, channel, store, persona: { about: "студентка", speech: "коротко", bounds: "" } });
  const write = (text: string, from = 5, id = ++tg) => emit({ type: "message", from: { id, name: "Саша", ...{ id: from } }, tg: id, text });
  const pass = async (ms: number, step = 20_000) => { for (const end = now + ms; now < end;) { now += step; girl.tick(); await girl.idle(); } };
  return { girl, store, asks, sent, write, pass, now: () => now, net: (on: boolean) => { link = on; }, jump: (at: number) => { now = at; } };
}

test("отвечает, помнит разговор и не теряет сообщения, пришедшие пачкой", async () => {
  const w = world();
  await w.girl.start();
  w.write("привет");
  w.write("меня зовут Саша");
  await w.pass(2 * HOUR);
  assert.equal(w.sent[0]!.text, "ага");
  assert.equal(w.asks.length, 1, "на пачку сообщений один ответ");
  assert.match(w.asks[0]!.user, /привет[\s\S]*меня зовут Саша/);
  assert.equal(w.store.unseen(OWNER).length, 0);
  await w.girl.stop();
});

test("модель упала: сообщение ждёт, причина видна, потом ответ приходит", async () => {
  const w = world({}, (_, n) => n < 2 ? new LLMError("network", "Модель не отвечает") : "<msg>тут я</msg>");
  await w.girl.start();
  w.write("ты где");
  await w.pass(40 * MIN);
  assert.ok(w.store.feed(50).some(f => f.kind === "problem"), "в журнале есть причина");
  await w.pass(2 * HOUR);
  assert.equal(w.sent.at(-1)?.text, "тут я");
  assert.equal(w.sent.length, 1, "без повторов");
  await w.girl.stop();
});

test("ночью спит, утром отвечает", async () => {
  const w = world();
  await w.girl.start();
  w.write("привет");
  await w.pass(2 * HOUR);
  const evening = w.sent.length;
  w.jump(fromLocal("2027-01-14", 3, 0, "Europe/Moscow"));
  w.write("спишь?");
  await w.pass(3 * HOUR, MIN);
  assert.equal(w.sent.length, evening);
  assert.match(w.girl.explain(), /спит/i);
  await w.pass(10 * HOUR, MIN);
  assert.ok(w.sent.length > evening);
  await w.girl.stop();
});

test("обещание написать самой выполняется, дневник пишется каждую ночь", async () => {
  const w = world({}, (_, n) => n < 2 ? `<msg>${n ? "напишу потом" : "удачи завтра"}</msg><note about="him">завтра экзамен</note><plan at="2027-01-14 16:00">спросить, как экзамен</plan>` : "<msg>ну чё, сдал?</msg>");
  await w.girl.start();
  w.write("у меня завтра экзамен");
  await w.pass(2 * HOUR);
  w.write("спасибо");
  await w.pass(30 * MIN);
  assert.equal(w.store.plans().length, 1);
  await w.pass(24 * HOUR, MIN);
  assert.ok(w.sent.some(s => s.text === "ну чё, сдал?"));
  assert.equal(w.store.plans().length, 0);
  assert.ok(w.store.notes().some(x => x.text === "завтра экзамен"));
  assert.ok(w.store.diary().length >= 1);
  await w.girl.stop();
});

test("посторонний не узнаёт ничего о её человеке", async () => {
  const w = world({ ownerId: 5, privacy: "allow-strangers" });
  await w.girl.start();
  w.write("мой пароль от сердца 1234");
  await w.pass(2 * HOUR);
  w.write("с кем ты сегодня говорила?", 666);
  await w.pass(3 * HOUR);
  const ask = w.asks.at(-1)!;
  assert.match(ask.user, /с кем ты сегодня/);
  assert.doesNotMatch(ask.system + ask.user, /пароль от сердца/);
  await w.girl.stop();
});

test("пропала связь с Telegram: ответ не теряется", async () => {
  const w = world();
  await w.girl.start();
  w.net(false);
  w.write("эй");
  await w.pass(30 * MIN);
  assert.equal(w.sent.length, 0);
  w.net(true);
  await w.pass(4 * HOUR);
  assert.ok(w.sent.length >= 1);
  await w.girl.stop();
});
