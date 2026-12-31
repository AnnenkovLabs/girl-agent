import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import type { LLMConfig } from "./config.js";
import { findProvider } from "./presets.js";

export interface Image {
  mime: string;
  base64: string;
}

export interface Ask {
  /** Не меняется от хода к ходу, поэтому кэшируется провайдером. */
  system: string;
  user: string;
  /** Прошлые реплики настоящими ролями: маленьким моделям так понятнее, чем стенограмма. */
  history?: { role: "user" | "assistant"; text: string }[];
  images?: Image[];
  maxTokens?: number;
  signal?: AbortSignal;
}

export type LLM = (ask: Ask) => Promise<string>;

/** Ошибка, которую можно показать человеку как есть. */
export class LLMError extends Error {
  constructor(message: string, readonly kind: "key" | "money" | "model" | "limit" | "network" | "refusal" | "other") {
    super(message);
  }
}

const TIMEOUT = 10 * 60_000;
/** Сколько контекста просим у локальной модели. По умолчанию Ollama даёт 4096 и молча выкидывает начало разговора. */
const LOCAL_CONTEXT = 8192;

export function isLocal(cfg: Pick<LLMConfig, "presetId" | "baseURL">): boolean {
  return !!findProvider(cfg.presetId)?.local || /\/\/(localhost|127\.|0\.0\.0\.0|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|host\.docker\.internal)/.test(cfg.baseURL ?? "");
}

/** Модели до 14 миллиардов параметров тонут в длинной инструкции, им нужна короткая. */
export function isSmall(cfg: Pick<LLMConfig, "presetId" | "baseURL" | "model">): boolean {
  const size = cfg.model.match(/(?:^|[^\d.])(\d+(?:\.\d+)?)\s*b(?![a-z])/i)?.[1];
  // на localhost часто стоит прокси к большой облачной модели, ей короткая инструкция только мешает
  return size ? Number(size) <= 14 : isLocal(cfg) && !/claude|gpt-[4-9]|gemini-\d|grok|deepseek-(chat|v\d|r\d)|kimi|glm-[4-9]/i.test(cfg.model);
}

export function makeLLM(cfg: LLMConfig): LLM {
  const call = cfg.presetId === "ollama" ? ollama(cfg) : cfg.proto === "anthropic" ? anthropic(cfg) : openai(cfg);
  return async ask => {
    let text: string;
    try {
      text = await call(ask);
    } catch (e) {
      if (ask.signal?.aborted) throw e;
      throw humanError(e, cfg);
    }
    if (!text.trim()) throw new LLMError("Модель вернула пустой ответ. Попробуй другую модель.", "other");
    return text;
  };
}

function anthropic(cfg: LLMConfig): LLM {
  const client = new Anthropic({
    apiKey: cfg.apiKey || "none",
    baseURL: cfg.baseURL,
    timeout: TIMEOUT,
    // прокси с Messages API обычно знают только исходную версию протокола
    defaultHeaders: cfg.baseURL ? { "anthropic-version": "2023-06-01" } : undefined
  });
  let extras = true;
  return async ({ system, user, history = [], images = [], maxTokens = 4000, signal }) => {
    const create = () => client.messages.stream({
      model: cfg.model,
      max_tokens: maxTokens,
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages: [...history.map(h => ({ role: h.role, content: h.text })), {
        role: "user",
        content: [
          ...images.map(i => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mime as "image/jpeg", data: i.base64 } })),
          { type: "text" as const, text: user }
        ]
      }],
      ...(extras && knowsEffort(cfg.model) ? { output_config: { effort: "low" as const } } : {})
    }, { signal }).finalMessage();
    let msg: Anthropic.Message;
    try {
      msg = await create();
    } catch (e) {
      if (!extras || !(e instanceof Anthropic.BadRequestError)) throw e;
      extras = false;
      msg = await create();
    }
    if (msg.stop_reason === "refusal") throw new LLMError("Модель отказалась отвечать на это сообщение.", "refusal");
    return msg.content.map(b => b.type === "text" ? b.text : "").join("");
  };
}

function knowsEffort(model: string): boolean {
  return /fable|mythos|(opus|sonnet|haiku)-5|opus-4[-.][5-8]|sonnet-4[-.]6/.test(model);
}

/** Родной API Ollama: только он позволяет задать размер контекста и отключить размышления. */
function ollama(cfg: LLMConfig): LLM {
  const base = (cfg.baseURL ?? "http://localhost:11434").replace(/\/+$/, "").replace(/\/v1$/, "");
  let think: { think?: boolean } = { think: false };
  return async ({ system, user, history = [], images = [], maxTokens = 1500, signal }) => {
    const send = () => fetch(`${base}/api/chat`, {
      method: "POST", signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT), ...(signal ? [signal] : [])]),
      headers: { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
      body: JSON.stringify({
        model: cfg.model, stream: true, keep_alive: "30m", ...think,
        options: { num_ctx: LOCAL_CONTEXT, num_predict: maxTokens, ...(cfg.temperature === undefined ? {} : { temperature: cfg.temperature }) },
        messages: [
          { role: "system", content: system },
          ...history.map(h => ({ role: h.role, content: h.text })),
          { role: "user", content: user, ...(images.length ? { images: images.map(i => i.base64) } : {}) }
        ]
      })
    });
    let res = await send();
    if (res.status === 400 && "think" in think) { think = {}; res = await send(); }
    if (!res.ok || !res.body) throw Object.assign(new Error((await res.text()).slice(0, 300)), { status: res.status });
    let text = "", rest = "";
    const decoder = new TextDecoder();
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        const e = JSON.parse(line) as { message?: { content?: string }; error?: string };
        if (e.error) throw new Error(e.error);
        text += e.message?.content ?? "";
      }
    }
    return text;
  };
}

/** LM Studio сам загружает модель с маленьким окном: просим побольше один раз, до первого вопроса. */
async function widenLmStudio(cfg: LLMConfig): Promise<void> {
  const base = (cfg.baseURL ?? "http://localhost:1234/v1").replace(/\/+$/, "").replace(/\/v1$/, "");
  const headers = { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) };
  type Info = { key: string; max_context_length?: number; loaded_instances?: { id: string; config?: { context_length?: number } }[] };
  const res = await fetch(`${base}/api/v1/models`, { headers, signal: AbortSignal.timeout(5000) });
  const { models = [] } = await res.json() as { models?: Info[] };
  const m = models.find(x => x.key === cfg.model || x.loaded_instances?.some(i => i.id === cfg.model));
  const want = Math.min(LOCAL_CONTEXT, m?.max_context_length ?? LOCAL_CONTEXT);
  if (!m || m.loaded_instances?.some(i => (i.config?.context_length ?? 0) >= want)) return;
  for (const i of m.loaded_instances ?? []) {
    await fetch(`${base}/api/v1/models/unload`, { method: "POST", headers, body: JSON.stringify({ instance_id: i.id }), signal: AbortSignal.timeout(30_000) });
  }
  await fetch(`${base}/api/v1/models/load`, { method: "POST", headers, body: JSON.stringify({ model: m.key, context_length: want }), signal: AbortSignal.timeout(180_000) });
}

function openai(cfg: LLMConfig): LLM {
  const client = new OpenAI({ apiKey: cfg.apiKey || "none", baseURL: cfg.baseURL, timeout: TIMEOUT });
  // OpenAI требует max_completion_tokens, остальные знают только max_tokens
  let limitKey: "max_tokens" | "max_completion_tokens" = cfg.presetId === "openai" ? "max_completion_tokens" : "max_tokens";
  let temperature = cfg.temperature;
  // llama.cpp и vLLM так отключают размышления: в переписке они только съедают минуты
  let extra: Record<string, unknown> = isLocal(cfg) ? { chat_template_kwargs: { enable_thinking: false } } : {};
  let widen = cfg.presetId === "lmstudio";
  return async ({ system, user, history = [], images = [], maxTokens = 4000, signal }) => {
    if (widen) {
      widen = false;
      await widenLmStudio(cfg).catch(() => { /* старый LM Studio без этого API работает как раньше */ });
    }
    const create = async (): Promise<string> => {
      const body = {
        model: cfg.model,
        [limitKey]: maxTokens,
        ...(temperature === undefined ? {} : { temperature }),
        ...extra,
        messages: [
          { role: "system", content: system },
          ...history.map(h => ({ role: h.role, content: h.text })),
          {
            role: "user",
            content: images.length
              ? [...images.map(i => ({ type: "image_url" as const, image_url: { url: `data:${i.mime};base64,${i.base64}` } })), { type: "text" as const, text: user }]
              : user
          }
        ]
      } satisfies Omit<OpenAI.ChatCompletionCreateParams, "stream">;
      let text = "", chunks = 0;
      for await (const chunk of await client.chat.completions.create({ ...body, stream: true }, { signal })) {
        chunks++;
        text += chunk.choices?.[0]?.delta?.content ?? "";
      }
      // часть самодельных серверов и прокси не умеет stream и отвечает целиком
      return chunks ? text : (await client.chat.completions.create({ ...body, stream: false }, { signal })).choices?.[0]?.message?.content ?? "";
    };
    try {
      return await create();
    } catch (e) {
      if (!(e instanceof OpenAI.BadRequestError)) throw e;
      const why = e.message;
      if (/temperature/.test(why) && temperature !== undefined) temperature = undefined;
      else if (/max_(completion_)?tokens/.test(why)) limitKey = limitKey === "max_tokens" ? "max_completion_tokens" : "max_tokens";
      else if (Object.keys(extra).length) extra = {};
      else throw e;
      return create();
    }
  };
}

function humanError(e: unknown, cfg: LLMConfig): Error {
  if (e instanceof LLMError) return e;
  const status = (e as { status?: number }).status;
  const raw = e instanceof Error ? e.message : String(e);
  const name = findProvider(cfg.presetId)?.name ?? "Провайдер";
  if (status === 401 || status === 403) return new LLMError(`${name} не принял ключ. Проверь, что он скопирован целиком и не отозван.`, "key");
  if (status === 402 || /insufficient|balance|quota|credit/i.test(raw)) return new LLMError(`На счету ${name} закончились деньги или лимит.`, "money");
  if (status === 404 || /model.*(not found|does not exist|not exist)/i.test(raw)) return new LLMError(`${name} не знает модель «${cfg.model}». Выбери другую из списка.`, "model");
  if (status === 429) return new LLMError(`${name} просит подождать: слишком много запросов.`, "limit");
  if (/context (length|size|window)|n_ctx|exceed.*context|too many tokens/i.test(raw)) return new LLMError(`Модели «${cfg.model}» не хватило контекста. Поставь ей в настройках сервера хотя бы ${LOCAL_CONTEXT} токенов.`, "other");
  if (/timeout|timed out/i.test(raw)) return new LLMError(isLocal(cfg) ? `«${cfg.model}» думала больше ${TIMEOUT / 60_000} минут и не успела. Для этого компьютера нужна модель поменьше.` : `${name} не ответил вовремя.`, "network");
  if (status === undefined) {
    return new LLMError(isLocal(cfg)
      ? `${name} не отвечает на ${cfg.baseURL}. Запусти его, включи сервер и загрузи модель.`
      : `Нет связи с ${name}. Проверь интернет или VPN.`, "network");
  }
  return new LLMError(`${name}: ошибка ${status}. ${raw.replace(/^\d+\s*/, "").slice(0, 200)}`, status >= 500 ? "network" : "other");
}

/** Живой список моделей: хардкод устаревает быстрее, чем выходят релизы. */
export async function listModels(cfg: Pick<LLMConfig, "proto" | "baseURL" | "apiKey" | "presetId">): Promise<string[]> {
  if (cfg.presetId === "ollama") {
    try {
      const res = await fetch(`${(cfg.baseURL ?? "http://localhost:11434").replace(/\/+$/, "").replace(/\/v1$/, "")}/api/tags`, { signal: AbortSignal.timeout(8000) });
      return ((await res.json()) as { models?: { name: string }[] }).models?.map(m => m.name).filter(n => !/embed/.test(n)).sort() ?? [];
    } catch (e) {
      throw humanError(e, { ...cfg, model: "" });
    }
  }
  const base = cfg.baseURL?.replace(/\/+$/, "")
    ?? (cfg.proto === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com/v1");
  const url = cfg.proto === "anthropic" ? `${base.replace(/\/v1$/, "")}/v1/models?limit=200` : `${base}/models`;
  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(15_000),
      headers: cfg.proto === "anthropic"
        ? { "x-api-key": cfg.apiKey, "anthropic-version": "2023-06-01" }
        : { authorization: `Bearer ${cfg.apiKey || "none"}` }
    });
  } catch (e) {
    throw humanError(e, { ...cfg, model: "" });
  }
  if (!res.ok) throw humanError(Object.assign(new Error(await res.text()), { status: res.status }), { ...cfg, model: "" });
  const body = await res.json().catch(() => undefined) as { data?: { id?: string }[] } | undefined;
  const ids = (body?.data ?? []).map(m => String(m.id ?? "").replace(/^models\//, "")).filter(Boolean);
  // модели, с которыми нельзя переписываться, только мешают выбирать
  return ids.filter(id => !/embed|whisper|tts|audio|image|imagine|flux|dall-e|moderation|rerank|seedream|kling|sora|veo|realtime|transcribe|banana/i.test(id)).sort();
}
