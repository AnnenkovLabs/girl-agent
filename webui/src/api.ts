export interface Message {
  id: number;
  who: "him" | "her" | "event";
  text: string;
  at: number;
  seen: boolean;
  media?: { kind: string; emoji?: string; file?: string };
  replyTo?: number;
  reaction?: string;
}
export type Phone = "free" | "glance" | "off" | "sleep";
export interface Block { from: number; to: number; what: string; phone: Phone }
export interface Status {
  now: number; running: boolean; paused: boolean; problem?: string; doing: string; phone: Phone; until: number;
  inChat: boolean; asleep: boolean; online: boolean; unseen: number; lookAt?: number; laterAt?: number; laterWhy?: string;
  stage: { id: string; label: string; num: number }; score: Record<"interest" | "trust" | "attraction" | "annoyance" | "cringe", number>;
  hurt?: { level: number; why: string }; mood: string; words: string; why: string;
  day: { key: string; wake: number; sleep: number; end: number; holiday?: string; blocks: Block[]; moments: { at: number; what: string }[] };
  self?: { id: number; username?: string; name?: string };
  telegram?: { owner?: string; code?: string; heard: boolean };
}
export interface LLM { presetId: string; proto: string; baseURL?: string; model: string; hasKey?: boolean; temperature?: number }
export interface Slot { label: string; from: string; to: string; days?: string[] }
export interface Config {
  slug: string; name: string; age: number; language: string; nationality: string; tz: string; mode: "web" | "bot" | "userbot";
  llm: LLM; minorLlm?: LLM; telegram: { proxy: string; botApi?: { apiRoot?: string }; hasBot: boolean; hasAccount: boolean; hasApi: boolean };
  ownerId?: number; privacy: string; sleepFrom: number; sleepTo: number; ignoreTendency: number; pace: "life" | "quick" | "instant";
  communication: Record<string, string>; busySchedule: Slot[];
}
export interface Card { slug: string; name: string; age: number; mode: string; running: boolean; doing: string; asleep: boolean; online: boolean; problem?: string; last?: Message }
export interface Note { id: number; about: "him" | "me" | "us"; text: string; at: number }
export interface Feed { id: number; at: number; kind: string; text: string }
export interface Girl extends Card {
  status: Status; config: Config; persona: { about: string; speech: string; bounds: string }; messages: Message[]; notes: Note[]; portrait: string;
  diary: { day: string; text: string }[]; plans: { id: number; at: number; what: string }[]; feed: Feed[];
}
export interface Provider { id: string; name: string; proto: string; baseURL?: string; defaultModel: string; hint: string; keyUrl?: string; local?: boolean; custom?: boolean }
export interface State {
  version: string; girls: Card[]; appKeys: boolean; providers: Provider[]; stages: { id: string; num: number; label: string }[];
  styles: { id: string; label: string; hint: string; profile: Record<string, string> }[];
  characters: { id: string; name: string; age: number; tagline: string; language: string; sample: string[] }[];
  known: { slug: string; presetId: string; model: string }[];
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function api<T = any>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, { method, signal, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError("Программа не отвечает. Проверь, что окно с girl-agent не закрыто.", 0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error ?? `Ошибка ${res.status}`, res.status);
  return data;
}

export const time = (at: number, tz?: string) => new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: tz }).format(at);
export const hourOf = (at: number, tz?: string) => {
  const [h, m] = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz }).format(at).split(":").map(Number);
  return h + m / 60;
};
export const dayOf = (at: number, tz?: string) => new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", timeZone: tz }).format(at);
