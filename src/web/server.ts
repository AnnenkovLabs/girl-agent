import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { DATA_ROOT, normalizeConfig, profileDir, writeFileAtomic, type GirlConfig, type LLMConfig } from "../config.js";
import { OWNER, type Girl } from "../girl.js";
import type { Hub } from "../hub.js";
import { personaOf } from "../hub.js";
import { isLocal, isSmall, listModels, makeLLM } from "../llm.js";
import { CHARACTERS, exportCard, inventPersona } from "../persona.js";
import { COMMUNICATION_PRESETS, findProvider, PROVIDERS, STAGES } from "../presets.js";
import { compactAsk, parseReply, systemPrompt, tidy, turnPrompt } from "../engine/mind.js";
import { imageMime } from "../telegram/bot.js";
import { appKeys, Login } from "../telegram/account.js";
import { formatProxy, parseProxy } from "../telegram/proxy.js";

const LOCAL_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_BODY = 15 * 1024 * 1024;

class HttpProblem extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export interface WebOptions {
  hub: Hub;
  host: string;
  port: number;
  version: string;
  password?: string;
}

/** Интерфейс и его API. Слушает только этот компьютер, а снаружи пускает по паролю. */
export async function startWeb(opts: WebOptions): Promise<{ url: string; password?: string; close: () => Promise<void> }> {
  const { hub } = opts;
  const exposed = !["localhost", "127.0.0.1", "::1"].includes(opts.host);
  const password = opts.password ?? (exposed ? savedPassword() : undefined);
  const cookie = () => createHmac("sha256", password ?? savedPassword()).update("girl-agent-session").digest("hex");
  const logins = new Map<string, Login>();
  const listeners = new Set<ServerResponse>();
  let wrong = { count: 0, at: 0 };

  hub.on("event", (slug, type, data) => {
    const line = `data: ${JSON.stringify({ slug, type, data })}\n\n`;
    for (const res of listeners) res.write(line);
  });
  const heartbeat = setInterval(() => { for (const res of listeners) res.write(": .\n\n"); }, 25_000);

  // чужое имя в Host это либо прокси перед нами, либо DNS rebinding: в обоих случаях нужен пароль
  const needsPassword = (req: IncomingMessage) => !!password || !LOCAL_NAMES.has((req.headers.host ?? "").replace(/:\d+$/, ""));
  const allowed = (req: IncomingMessage) => !needsPassword(req) || safeEqual(req.headers.cookie?.match(/(?:^|;\s*)ga=([a-f0-9]+)/)?.[1] ?? "", cookie());

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
    const route = url.pathname.slice(5).split("/").map(decodeURIComponent);
    const method = req.method ?? "GET";
    const is = (m: string, ...parts: string[]) => method === m && route.length === parts.length && parts.every((p, i) => p === "*" || p === route[i]);

    if (is("GET", "health")) return { ok: true, version: opts.version };
    const origin = req.headers.origin;
    if (method !== "GET" && origin && new URL(origin).host !== req.headers.host) throw new HttpProblem(403, "Запрос с чужого сайта отклонён.");
    if (is("POST", "login")) {
      if (wrong.count >= 8 && Date.now() - wrong.at < 5 * 60_000) throw new HttpProblem(429, "Слишком много попыток. Подожди пять минут.");
      const given = String((await body(req)).password ?? "");
      if (!safeEqual(given, password ?? savedPassword())) {
        wrong = { count: Date.now() - wrong.at > 5 * 60_000 ? 1 : wrong.count + 1, at: Date.now() };
        throw new HttpProblem(401, "Пароль не подошёл.");
      }
      wrong.count = 0;
      const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
      res.setHeader("set-cookie", `ga=${cookie()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure}`);
      return { ok: true };
    }
    if (!allowed(req)) throw new HttpProblem(401, "Нужен пароль.");

    if (is("GET", "state")) {
      return {
        version: opts.version, girls: hub.list().map(card), appKeys: !!appKeys(),
        providers: PROVIDERS, stages: STAGES.map(({ id, num, label }) => ({ id, num, label })), styles: COMMUNICATION_PRESETS,
        characters: CHARACTERS.map(({ id, name, age, tagline, language, speech }) => ({ id, name, age, tagline, language, sample: speech.split("\n").slice(2) })),
        known: hub.knownLLM().map(k => ({ slug: k.slug, presetId: k.llm.presetId, model: k.llm.model }))
      };
    }
    if (is("GET", "events")) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
      res.write("retry: 2000\n\n");
      listeners.add(res);
      req.on("close", () => listeners.delete(res));
      return undefined;
    }
    if (is("POST", "models")) return { models: await listModels(llmFrom(await body(req))) };
    if (is("POST", "check")) return check(llmFrom(await body(req)));
    if (is("POST", "girls")) return create(await body(req));
    if (is("POST", "import")) return importCard(await body(req));
    if (route[0] !== "girls" || !route[1]) throw new HttpProblem(404, "Такого адреса нет.");

    const slug = route[1];
    let girl: Girl;
    try { girl = hub.get(slug); } catch (e) { throw new HttpProblem(404, (e as Error).message); }
    const action = route.slice(2);
    const on = (m: string, ...parts: string[]) => is(m, "girls", slug, ...parts);

    if (on("GET")) return full(girl);
    if (on("PATCH")) { await hub.update(slug, patchFrom(girl.cfg, await body(req))); return full(girl); }
    if (on("DELETE")) { await hub.remove(slug); return { ok: true }; }
    if (on("GET", "messages")) return { messages: girl.store.messages(OWNER, 60, Number(url.searchParams.get("before")) || undefined) };
    if (on("GET", "feed")) return { feed: girl.store.feed(300) };
    if (on("GET", "card")) {
      res.setHeader("content-disposition", `attachment; filename="girl-agent-card.json"`);
      return exportCard(girl.cfg, personaOf(slug));
    }
    if (on("PUT", "persona")) {
      const b = await body(req);
      hub.setPersona(slug, { about: String(b.about ?? ""), speech: String(b.speech ?? ""), bounds: String(b.bounds ?? "") });
      return full(girl);
    }
    if (on("GET", "media", "*")) {
      const file = path.join(profileDir(slug), "media", path.basename(action[1]!));
      if (!existsSync(file)) throw new HttpProblem(404, "Файла нет.");
      res.setHeader("cache-control", "private, max-age=31536000");
      send(res, file);
      return undefined;
    }
    if (on("POST", "say")) {
      if (girl.cfg.mode !== "web") throw new HttpProblem(409, "Она уже в Telegram, пиши ей туда.");
      if (!girl.running) throw new HttpProblem(409, "Сначала включи её.");
      const b = await body(req);
      const text = String(b.text ?? "").trim().slice(0, 8000);
      const data = typeof b.image === "string" ? Buffer.from(b.image.replace(/^data:[^,]*,/, ""), "base64") : undefined;
      const mime = data && imageMime(data);
      if (data && !mime) throw new HttpProblem(400, "Подходят JPEG, PNG, WebP и GIF.");
      if (!text && !data) throw new HttpProblem(400, "Пустое сообщение.");
      return girl.say(OWNER, text, { media: data && girl.keepMedia({ kind: "photo", mime, data }), replyTo: Number(b.replyTo) || undefined });
    }
    if (on("POST", "react")) {
      const b = await body(req);
      girl.reactedTo(Number(b.id), b.emoji ? String(b.emoji) : undefined);
      return { ok: true };
    }
    if (on("POST", "notes")) {
      const b = await body(req);
      const about = b.about === "me" || b.about === "us" ? b.about : "him";
      return { note: girl.store.addNote(about, String(b.text ?? "").slice(0, 400), Date.now()) };
    }
    if (on("PATCH", "notes", "*")) { girl.store.updateNote(Number(action[1]), String((await body(req)).text ?? "").slice(0, 400)); return { ok: true }; }
    if (on("DELETE", "notes", "*")) { girl.store.deleteNote(Number(action[1])); return { ok: true }; }
    if (on("DELETE", "plans", "*")) { girl.store.deletePlan(Number(action[1])); return { ok: true }; }

    if (on("POST", "telegram", "*")) return telegram(girl, action[1]!, await body(req));
    if (method === "POST" && action.length === 1) {
      const b = await body(req);
      switch (action[0]) {
        case "start": await hub.start(slug); break;
        case "stop": await hub.stop(slug); break;
        case "pause": girl.setPaused(true); break;
        case "resume": girl.setPaused(false); break;
        case "wake": girl.wake(); break;
        case "forget": await girl.forget(Math.max(1, Number(b.minutes) || 30)); break;
        case "reset": girl.reset(); break;
        case "stage": girl.setStage(b.stage as Girl["cfg"]["stage"]); break;
        default: throw new HttpProblem(404, "Такого действия нет.");
      }
      return full(girl);
    }
    throw new HttpProblem(404, "Такого адреса нет.");
  }

  function llmFrom(b: Record<string, any>): LLMConfig {
    const saved = b.from ? hub.knownLLM().find(k => k.slug === b.from)?.llm : undefined;
    const cfg = normalizeConfig({ llm: { ...saved, ...b, apiKey: b.apiKey || saved?.apiKey || "" } }).llm;
    if (cfg.baseURL && !/^https?:\/\//.test(cfg.baseURL)) throw new HttpProblem(400, "Адрес сервера должен начинаться с http:// или https://");
    if (findProvider(cfg.presetId)?.custom && !cfg.baseURL) throw new HttpProblem(400, "Укажи адрес сервера.");
    return cfg;
  }

  /** Проверяет не «модель пингуется», а то, ради чего всё затевалось: что она отвечает как человек и за сколько. */
  async function check(llm: LLMConfig) {
    if (!llm.model) throw new HttpProblem(400, "Выбери модель.");
    const c = CHARACTERS[0]!;
    const cfg = normalizeConfig({ ...c, llm, slug: "check" });
    const now = Date.now();
    const { draftDay, dayKey } = await import("../engine/life.js");
    const { newHeart } = await import("../engine/heart.js");
    const hi = { id: 1, chat: OWNER, who: "him" as const, text: "привет) чем занимаешься?", at: now, seen: false };
    const turn = { cfg, now, day: draftDay(cfg, dayKey(cfg, now)), heart: newHeart("met-irl-got-tg", now), portrait: "", recalled: [], facts: [], plans: [], diary: [], history: [hi], fresh: [hi], why: "Ответь ему." };
    const raw = await makeLLM(llm)({ ...(isSmall(llm) ? compactAsk(turn, c) : { system: systemPrompt(cfg, c), user: turnPrompt(turn) }), maxTokens: isSmall(llm) ? 300 : 3000 });
    const text = parseReply(raw, cfg.tz).messages.map(m => tidy(m, { name: c.name, cold: false })).filter(Boolean)[0];
    const seconds = Math.round((Date.now() - now) / 100) / 10;
    if (!text) throw new HttpProblem(422, "Модель отвечает, но не словами. Скорее всего, ей не подходит шаблон чата или она слишком маленькая. Возьми другую.");
    if (!/[а-яё]/i.test(text)) return { ok: true, text, seconds, warn: "Модель ответила не по-русски. Она может путать языки, лучше взять другую." };
    return { ok: true, text, seconds, local: isLocal(llm), warn: seconds > 25 ? `Ответ занял ${Math.round(seconds)} с. Первый раз модель ещё загружается, но если так будет и дальше, возьми поменьше.` : undefined };
  }

  async function create(b: Record<string, any>) {
    const llm = llmFrom(b.llm ?? {});
    if (!llm.model) throw new HttpProblem(400, "Выбери модель.");
    const ready = CHARACTERS.find(c => c.id === b.character);
    const base = { llm, stage: b.stage, pace: b.pace, tz: b.tz, mode: "web" };
    let girl: Girl;
    if (ready) {
      const style = COMMUNICATION_PRESETS.find(p => p.id === ready.style)!.profile;
      girl = hub.create({ ...ready, ...base, tz: ready.tz, name: String(b.name || ready.name), age: b.age || ready.age, communication: style }, ready);
    } else {
      const language = b.language === "uk" || b.language === "en" ? b.language : "ru";
      const nationality = b.nationality === "UA" ? "UA" : "RU";
      const made = await inventPersona(makeLLM(llm), { description: String(b.description ?? "").slice(0, 3000), name: b.name ? String(b.name).slice(0, 40) : undefined, age: Number(b.age) || undefined, language, nationality });
      const style = COMMUNICATION_PRESETS.find(p => p.id === b.style) ?? COMMUNICATION_PRESETS[0]!;
      girl = hub.create({ ...base, ...made, language, nationality, communication: style.profile }, made);
    }
    await hub.start(girl.cfg.slug);
    return full(girl);
  }

  async function importCard(b: Record<string, any>) {
    if (b.card?.format !== "girl-agent-card") throw new HttpProblem(400, "Это не карточка girl-agent.");
    const { about, speech, bounds, name, age, nationality, language, tz, sleepFrom, sleepTo, nightWakeChance, ignoreTendency, communication, busySchedule } = b.card;
    const llm = llmFrom(b.llm ?? {});
    const girl = hub.create({ name, age, nationality, language, tz, sleepFrom, sleepTo, nightWakeChance, ignoreTendency, communication, busySchedule, llm, mode: "web" },
      { about: String(about ?? "").slice(0, 8000), speech: String(speech ?? "").slice(0, 4000), bounds: String(bounds ?? "").slice(0, 2000) });
    await hub.start(girl.cfg.slug);
    return full(girl);
  }

  async function telegram(girl: Girl, step: string, b: Record<string, any>): Promise<unknown> {
    const slug = girl.cfg.slug;
    const tg = { ...girl.cfg.telegram };
    if (typeof b.proxy === "string") tg.proxy = attempt(() => parseProxy(b.proxy));
    if (typeof b.apiRoot === "string") tg.botApi = b.apiRoot ? { apiRoot: b.apiRoot } : undefined;
    if (b.apiId) { tg.apiId = Number(b.apiId); tg.apiHash = String(b.apiHash ?? "").trim(); }

    if (step === "bot") {
      const token = String(b.token ?? "").match(/\d{6,}:[\w-]{30,}/)?.[0];
      if (!token) throw new HttpProblem(400, "Это не похоже на токен. Он выглядит как 123456789:AAF... и приходит от @BotFather.");
      return link({ mode: "bot", telegram: { ...tg, botToken: token } });
    }
    if (step === "off") return link({ mode: "web" });
    if (step === "cancel") { await logins.get(slug)?.cancel(); logins.delete(slug); return { ok: true }; }

    let login = logins.get(slug);
    if (step === "qr" || step === "phone") {
      if (!login || b.fresh) { await login?.cancel(); logins.set(slug, login = new Login(tg)); }
      return finish(step === "qr" ? await login.scan() : await login.sendCode(String(b.phone ?? "")));
    }
    if (!login) throw new HttpProblem(409, "Вход прервался, начни заново.");
    if (step === "code") return finish(await login.code(String(b.code ?? "")));
    if (step === "password") return finish(await login.password(String(b.password ?? "")));
    throw new HttpProblem(404, "Такого шага нет.");

    async function finish(r: Awaited<ReturnType<Login["scan"]>>) {
      if (r.step !== "done") return r;
      const used = logins.get(slug)!.tg;
      logins.delete(slug);
      return link({ mode: "userbot", telegram: { ...used, sessionString: r.session } });
    }
    /** Если с новым подключением не вышло, она остаётся там, где работала. */
    async function link(patch: Record<string, unknown>) {
      const before = { mode: girl.cfg.mode, telegram: girl.cfg.telegram, ownerId: girl.cfg.ownerId };
      try {
        await hub.update(slug, { ...patch, running: true, ...(patch.mode !== before.mode ? { ownerId: undefined } : {}) });
        await hub.start(slug);
      } catch (e) {
        await hub.update(slug, before).catch(() => {});
        throw e;
      }
      return { step: "done", girl: full(girl) };
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("x-frame-options", "DENY");
    res.setHeader("referrer-policy", "no-referrer");
    try {
      if (!url.pathname.startsWith("/api/")) return serveStatic(res, url.pathname);
      const result = await api(req, res, url);
      if (result !== undefined) json(res, 200, result);
    } catch (e) {
      if (!res.headersSent) json(res, e instanceof HttpProblem ? e.status : 400, { error: e instanceof Error ? e.message : String(e) });
      else res.end();
    }
  });
  server.requestTimeout = 0;
  await new Promise<void>((done, fail) => server.once("error", fail).listen(opts.port, opts.host, done));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://${exposed ? "localhost" : opts.host}:${port}`, password,
    close: async () => {
      clearInterval(heartbeat);
      for (const l of logins.values()) await l.cancel();
      for (const l of listeners) l.end();
      server.closeAllConnections();
      await new Promise(done => server.close(done));
    }
  };
}

function savedPassword(): string {
  const file = path.join(DATA_ROOT, "webui-password");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  const made = randomBytes(9).toString("base64url");
  writeFileAtomic(file, made + "\n");
  return made;
}

function safeEqual(a: string, b: string): boolean {
  const x = createHmac("sha256", "eq").update(a).digest();
  const y = createHmac("sha256", "eq").update(b).digest();
  return timingSafeEqual(x, y);
}

function attempt<T>(fn: () => T): T {
  try { return fn(); } catch (e) { throw new HttpProblem(400, (e as Error).message); }
}

function card(g: Girl) {
  const s = g.status();
  return { slug: g.cfg.slug, name: g.cfg.name, age: g.cfg.age, mode: g.cfg.mode, running: s.running, doing: s.doing, asleep: s.asleep, online: s.online, problem: s.problem, last: g.store.messages(OWNER, 1)[0] };
}

function full(g: Girl) {
  return {
    ...card(g), status: g.status(), config: redact(g.cfg), persona: personaOf(g.cfg.slug),
    messages: g.store.messages(OWNER, 60), notes: g.store.notes(), portrait: g.store.get<string>("portrait") ?? "",
    diary: g.store.diary(60).reverse(), plans: g.store.plans(), feed: g.store.feed(120)
  };
}

/** Секреты уходят в браузер только в виде "есть или нет". */
function redact(c: GirlConfig) {
  const { botToken, apiHash, sessionString, proxy, ...tg } = c.telegram;
  return {
    ...c,
    llm: { ...c.llm, apiKey: undefined, hasKey: !!c.llm.apiKey },
    minorLlm: c.minorLlm && { ...c.minorLlm, apiKey: undefined, hasKey: !!c.minorLlm.apiKey },
    telegram: { ...tg, proxy: proxy?.password ? formatProxy({ ...proxy, password: "•••" }) : formatProxy(proxy), hasBot: !!botToken, hasAccount: !!sessionString, hasApi: !!(tg.apiId && apiHash) }
  };
}

const EDITABLE = ["name", "age", "language", "nationality", "tz", "privacy", "ownerId", "sleepFrom", "sleepTo", "nightWakeChance", "ignoreTendency", "communication", "busySchedule", "pace"];

function patchFrom(cfg: GirlConfig, b: Record<string, any>): Record<string, unknown> {
  const patch: Record<string, unknown> = Object.fromEntries(EDITABLE.filter(k => k in b).map(k => [k, b[k]]));
  for (const k of ["llm", "minorLlm"] as const) {
    if (!(k in b)) continue;
    if (!b[k]) { patch[k] = undefined; continue; }
    const old = cfg[k] ?? cfg.llm;
    const sameHost = b[k].presetId === old.presetId && (b[k].baseURL || "") === (old.baseURL || "");
    // ключ одного провайдера не должен улететь на чужой адрес
    patch[k] = { ...b[k], apiKey: b[k].apiKey || (sameHost ? old.apiKey : ""), enabled: true };
  }
  if (b.telegram) {
    patch.telegram = { ...cfg.telegram };
    const t = patch.telegram as GirlConfig["telegram"];
    if (typeof b.telegram.proxy === "string" && !b.telegram.proxy.includes("•")) t.proxy = attempt(() => parseProxy(b.telegram.proxy));
    if (typeof b.telegram.apiRoot === "string") t.botApi = b.telegram.apiRoot ? { apiRoot: b.telegram.apiRoot } : undefined;
  }
  return patch;
}

async function body(req: IncomingMessage): Promise<Record<string, any>> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpProblem(413, "Слишком большой файл.");
    parts.push(chunk as Buffer);
  }
  if (!size) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(parts).toString("utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    throw new HttpProblem(400, "Не получилось разобрать запрос.");
  }
}

function json(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript", css: "text/css", svg: "image/svg+xml", ttf: "font/ttf", woff2: "font/woff2",
  png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif", ico: "image/x-icon", json: "application/json"
};
// dist/cli.js лежит рядом с dist/webui, а при запуске из исходников мы в src/web
const ROOT = [path.join(import.meta.dirname, "webui"), path.join(import.meta.dirname, "../../dist/webui")].find(p => existsSync(p)) ?? "";

function serveStatic(res: ServerResponse, pathname: string): void {
  const file = path.join(ROOT, path.normalize(decodeURIComponent(pathname)).replace(/^([/\\]|\.\.)+/, ""));
  const real = file.startsWith(ROOT + path.sep) && existsSync(file) && statSync(file).isFile() ? file : path.join(ROOT, "index.html");
  if (!ROOT || !existsSync(real)) { res.writeHead(503, { "content-type": "text/plain; charset=utf-8" }); res.end("Интерфейс не собран. Запусти npm run build:webui"); return; }
  res.setHeader("cache-control", real.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache");
  send(res, real);
}

function send(res: ServerResponse, file: string): void {
  res.writeHead(200, { "content-type": TYPES[path.extname(file).slice(1)] ?? "application/octet-stream" });
  createReadStream(file).on("error", () => res.end()).pipe(res);
}

