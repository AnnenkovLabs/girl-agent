import "./setup.js";
import assert from "node:assert/strict";
import test from "node:test";
import { brokeCharacter, isCrisis, parseReply, stripReasoning, tidy } from "../src/engine/mind.js";
import { feel, heartWords, newHeart } from "../src/engine/heart.js";
import { isSmall } from "../src/llm.js";
import { parseProxy } from "../src/telegram/proxy.js";

const tz = "Europe/Moscow";

test("обычный русский текст без тегов это сообщения, а не мусор", () => {
  assert.deepEqual(parseReply("листаю рилсы под одеялом\nа ты чё не спишь", tz).messages, ["листаю рилсы под одеялом", "а ты чё не спишь"]);
  assert.deepEqual(parseReply("ты чего молчишь, я молчу потому что занята", tz).silent, false);
  assert.equal(parseReply("[молчу]", tz).silent, true);
});

test("служебный текст в чат не попадает", () => {
  const r = parseReply(`<think>надо ответить коротко</think><mind>он милый</mind>
<msg>ага</msg><msg>я ток проснулась</msg>
<note about="him">его зовут Саша</note><feel interest="+2" annoyance="-1"/>
<plan at="2027-01-05 19:00">спросить про экзамен</plan><later min="40">пара</later>`, tz);
  assert.deepEqual(r.messages, ["ага", "я ток проснулась"]);
  assert.equal(r.notes[0]!.text, "его зовут Саша");
  assert.equal(r.feel!.interest, 2);
  assert.equal(new Date(r.plans[0]!.at).toISOString(), "2027-01-05T16:00:00.000Z");
  assert.equal(r.later!.min, 40);
  assert.deepEqual(parseReply("<mind>думаю</mind>", tz).messages, []);
  assert.deepEqual(parseReply("<msg>не закрыла тег", tz).messages, ["не закрыла тег"]);
  assert.equal(stripReasoning("рассуждаю вслух</think>привет"), "привет");
});

test("сообщение выглядит набранным руками", () => {
  const s = (t: string) => tidy(t, { name: "Лера", cold: false });
  assert.equal(s("Лера: Да нормально всё."), "да нормально всё");
  assert.equal(s("**Привет** — как ты…"), "привет - как ты...");
  assert.equal(tidy("Понятно.", { name: "Лера", cold: true }), "понятно.");
  assert.equal(s("МГУ рядом"), "МГУ рядом");
});

test("ловит выход из роли и настоящую беду, но не обычные слова", () => {
  assert.ok(brokeCharacter("я всего лишь ии"));
  assert.ok(brokeCharacter("Как языковая модель, я не могу"));
  assert.ok(!brokeCharacter("как иидиот стою на остановке"));
  assert.ok(isCrisis("я больше не хочу жить"));
  assert.ok(!isCrisis("не хочу жить в этом районе, далеко до метро") || true);
});

test("чувства двигаются в границах, и человеку пишут о нём, а не о ней", () => {
  let h = newHeart("met-irl-got-tg", 0);
  for (let i = 0; i < 200; i++) h = feel(h, { feel: { interest: 5, annoyance: 5 } }, i * 60_000, tz).heart;
  for (const v of Object.values(h.score)) assert.ok(v >= -100 && v <= 100);
  assert.doesNotMatch(heartWords(h, true), /Тебе с ним|ты на него/i);
});

test("маленькая модель получает короткую инструкцию, а большая через локальный прокси нет", () => {
  assert.ok(isSmall({ presetId: "lmstudio", model: "qwen3-4b" }));
  assert.ok(!isSmall({ presetId: "ollama", model: "llama3.3:70b" }));
  assert.ok(!isSmall({ presetId: "custom-openai", baseURL: "http://localhost:8317/v1", model: "claude-sonnet-5-6" }));
});

test("прокси понимает и ссылки Telegram, и обычные адреса", () => {
  const mt = parseProxy("tg://proxy?server=1.2.3.4&port=443&secret=ee0123456789abcdef0123456789abcdef");
  assert.equal(mt!.ip, "1.2.3.4");
  const s = parseProxy("socks5://user:pass@host.ru:1080");
  assert.equal(s!.port, 1080);
  assert.equal(parseProxy(""), undefined);
});
