import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const root = process.env.GIRL_AGENT_DATA = mkdtempSync(path.join(os.tmpdir(), "ga-web-"));

// старый профиль 0.4.x кладём до запуска: он должен найтись сам
const old = path.join(root, "nastya");
mkdirSync(path.join(old, "log"), { recursive: true });
writeFileSync(path.join(old, "config.json"), JSON.stringify({ slug: "nastya", name: "Настя", age: 20, mode: "bot", stage: "convinced", ownerId: 42, llm: { presetId: "openai", proto: "openai", apiKey: "sk-secret", model: "gpt-5" }, telegram: { botToken: "123456:secret" } }));
writeFileSync(path.join(old, "persona.md"), "# Настя\nУчится на дизайнера.");

const { Hub } = await import("../src/hub.js");
const { startWeb } = await import("../src/web/server.js");

// подставная модель в формате OpenAI
const model = http.createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.url!.endsWith("/models")) return res.end(JSON.stringify({ data: [{ id: "tiny-4b" }] }));
  res.end(JSON.stringify({ choices: [{ message: { content: "привет, я тут" } }] }));
}).listen(0);
const baseURL = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
const hub = new Hub();
hub.boot();
const web = await startWeb({ hub, host: "127.0.0.1", port: 0, version: "test", password: undefined });
const outside = await startWeb({ hub, host: "0.0.0.0", port: 0, version: "test", password: "мандарин" });
after(async () => { await web.close(); await outside.close(); await hub.close(); model.close(); model.closeAllConnections(); });

const call = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}, base = web.url) => {
  const r = await fetch(`${base}/api/${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json() as any, headers: r.headers };
};

test("старый профиль на месте, а ключи наружу не отдаются", async () => {
  const { data } = await call("GET", "girls/nastya");
  assert.equal(data.name, "Настя");
  assert.equal(data.config.llm.hasKey, true);
  assert.doesNotMatch(JSON.stringify(data), /sk-secret|123456:secret/);
});

test("проверка показывает живой ответ, а создание сразу даёт с ней говорить", async () => {
  const llm = { presetId: "custom-openai", baseURL, model: "tiny-4b" };
  assert.equal((await call("POST", "check", llm)).data.text, "привет, я тут");
  assert.deepEqual((await call("POST", "models", llm)).data.models, ["tiny-4b"]);
  const g = await call("POST", "girls", { character: "lera", pace: "instant", llm });
  assert.equal(g.status, 200);
  const slug = encodeURIComponent(g.data.slug);
  await call("POST", `girls/${slug}/say`, { text: "привет" });
  for (let i = 0; i < 60; i++) {
    const { data } = await call("GET", `girls/${slug}`);
    if (data.messages.some((m: any) => m.who === "her")) return;
    await new Promise(r => setTimeout(r, 250));
  }
  assert.fail("не ответила за 15 секунд");
});

test("ошибки понятные, а не стек", async () => {
  const dead = await call("POST", "check", { presetId: "custom-openai", baseURL: "http://127.0.0.1:1/v1", model: "x" });
  assert.ok(dead.status >= 400);
  assert.match(dead.data.error, /не отвечает/);
  assert.equal((await call("GET", "girls/nobody")).status, 404);
  assert.equal((await call("PATCH", "girls/nastya", { age: 15 })).data.config?.age ?? 18, 18);
});

test("чужой сайт и чужой компьютер без пароля не проходят", async () => {
  assert.equal((await call("POST", "girls", {}, { origin: "http://evil.example" })).status, 403);
  assert.equal((await call("GET", "state", undefined, {}, outside.url)).status, 401);
  assert.equal((await call("GET", "health", undefined, {}, outside.url)).status, 200);
  assert.notEqual((await call("POST", "login", { password: "нет" }, {}, outside.url)).status, 200);
  const ok = await call("POST", "login", { password: "мандарин" }, {}, outside.url);
  const cookie = ok.headers.get("set-cookie")!.split(";")[0]!;
  assert.equal((await call("GET", "state", undefined, { cookie }, outside.url)).status, 200);
});
