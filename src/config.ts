import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  COMMUNICATION_PRESETS, findProvider, findStage,
  type Communication, type StageId
} from "./presets.js";

export type Mode = "web" | "bot" | "userbot";
export type Language = "ru" | "uk" | "en";
export type Pace = "life" | "quick" | "instant";
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export const WEEKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const MIN_AGE = 18;

export interface BusySlot {
  label: string;
  days?: Weekday[];
  from: string;
  to: string;
}

export interface LLMConfig {
  presetId: string;
  proto: "openai" | "anthropic";
  baseURL?: string;
  apiKey: string;
  model: string;
  temperature?: number;
}

export interface TelegramProxy {
  ip: string;
  port: number;
  socksType?: 4 | 5;
  MTProxy?: true;
  secret?: string;
  username?: string;
  password?: string;
  /** Найден сам, а не указан человеком: если пропадёт, ищем заново. */
  auto?: boolean;
}

/** config.json профиля. Имена полей совпадают с 0.x, поэтому старые профили читаются как есть. */
export interface GirlConfig {
  slug: string;
  name: string;
  age: number;
  nationality: "RU" | "UA";
  language: Language;
  tz: string;
  mode: Mode;
  /** С какой стадии начинаются отношения. Живая стадия лежит в girl.db. */
  stage: StageId;
  llm: LLMConfig;
  /** Модель подешевле для дневника и расписания. Если не задана, работает основная. */
  minorLlm?: LLMConfig & { enabled: boolean };
  telegram: {
    botToken?: string;
    apiId?: number;
    apiHash?: string;
    sessionString?: string;
    phone?: string;
    useWSS?: boolean;
    proxy?: TelegramProxy;
    botApi?: { apiRoot?: string };
  };
  ownerId?: number;
  privacy: "owner-only" | "allow-strangers";
  createdAt: string;
  sleepFrom: number;
  sleepTo: number;
  nightWakeChance: number;
  ignoreTendency: number;
  communication: Communication;
  personaNotes?: string;
  busySchedule: BusySlot[];
  pace: Pace;
  /** Запускать вместе с сервером. */
  running: boolean;
}

export const DATA_ROOT = process.env.GIRL_AGENT_DATA ? path.resolve(process.env.GIRL_AGENT_DATA) : defaultDataRoot();

/** Те же места, что и в 0.x: иначе после обновления люди "теряют" профили (issue #72). */
function defaultDataRoot(): string {
  const cwd = process.cwd();
  let fromSources = false;
  // npx могли запустить внутри чужого проекта: ключам и сессии там не место
  try { fromSources = JSON.parse(readFileSync(path.join(cwd, "package.json"), "utf8")).name === "@thesashadev/girl-agent"; } catch { /* не исходники */ }
  if (fromSources && writable(cwd)) return path.join(cwd, "data");
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "girl-agent", "data");
  }
  if (process.platform === "darwin" && !process.env.XDG_DATA_HOME) {
    return path.join(os.homedir(), "Library", "Application Support", "girl-agent", "data");
  }
  return path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"), "girl-agent", "data");
}

function writable(dir: string): boolean {
  try { accessSync(dir, constants.W_OK); return true; } catch { return false; }
}

export function profileDir(slug: string): string {
  if (!/^[\p{L}\p{N}_-]+$/u.test(slug)) throw new Error(`некорректное имя профиля: ${slug}`);
  return path.join(DATA_ROOT, slug);
}

export function listProfiles(): string[] {
  if (!existsSync(DATA_ROOT)) return [];
  return readdirSync(DATA_ROOT, { withFileTypes: true })
    .filter(e => e.isDirectory() && !e.name.startsWith(".") && existsSync(path.join(DATA_ROOT, e.name, "config.json")))
    .map(e => e.name)
    .sort();
}

export function readConfig(slug: string): GirlConfig | undefined {
  const file = path.join(profileDir(slug), "config.json");
  if (!existsSync(file)) return undefined;
  return normalizeConfig({ ...JSON.parse(readFileSync(file, "utf8")), slug });
}

export function saveConfig(cfg: GirlConfig): void {
  writeFileAtomic(path.join(profileDir(cfg.slug), "config.json"), JSON.stringify(cfg, null, 2) + "\n");
}

/** Обрыв питания посреди записи не должен оставить человека без ключей и сессии. */
export function writeFileAtomic(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, file);
}

/** Профиль уезжает в .trash, а не стирается: внутри месяцы переписки. */
export function trashProfile(slug: string): void {
  const trash = path.join(DATA_ROOT, ".trash");
  mkdirSync(trash, { recursive: true });
  renameSync(profileDir(slug), path.join(trash, `${slug}-${Date.now()}`));
}

export function readText(slug: string, name: string): string {
  const file = path.join(profileDir(slug), name);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

export function writeText(slug: string, name: string, content: string): void {
  writeFileAtomic(path.join(profileDir(slug), name), content);
}

export function freeSlug(name: string): string {
  const base = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "girl";
  let slug = base;
  for (let i = 2; existsSync(path.join(DATA_ROOT, slug)); i++) slug = `${base}-${i}`;
  return slug;
}

export function normalizeConfig(raw: Record<string, any>): GirlConfig {
  const nationality = raw.nationality === "UA" ? "UA" : "RU";
  const llm = normalizeLLM(raw.llm);
  return {
    slug: String(raw.slug ?? ""),
    name: String(raw.name ?? "").trim() || "Аня",
    age: clampInt(raw.age, MIN_AGE, 60, 21),
    nationality,
    language: raw.language === "en" || raw.language === "uk" ? raw.language : "ru",
    tz: validTz(raw.tz) ? raw.tz : nationality === "UA" ? "Europe/Kyiv" : "Europe/Moscow",
    mode: raw.mode === "bot" || raw.mode === "userbot" ? raw.mode : "web",
    stage: findStage(raw.stage).id,
    llm,
    minorLlm: raw.minorLlm?.enabled && raw.minorLlm.model && !raw.minorLlm.sameAsMain
      ? { ...normalizeLLM(raw.minorLlm), enabled: true }
      : undefined,
    telegram: typeof raw.telegram === "object" && raw.telegram ? raw.telegram : {},
    ownerId: normalizeOwnerId(raw.ownerId),
    privacy: raw.privacy === "allow-strangers" ? "allow-strangers" : "owner-only",
    createdAt: String(raw.createdAt ?? new Date().toISOString()),
    sleepFrom: clampInt(raw.sleepFrom, 0, 23, 0),
    sleepTo: clampInt(raw.sleepTo, 0, 23, 8),
    nightWakeChance: clampNum(raw.nightWakeChance, 0, 1, 0.05),
    ignoreTendency: clampInt(raw.ignoreTendency, 0, 100, 35),
    communication: normalizeCommunication(raw.communication, raw.vibe),
    personaNotes: raw.personaNotes ? String(raw.personaNotes) : undefined,
    busySchedule: Array.isArray(raw.busySchedule) ? raw.busySchedule.filter(validSlot).map(cleanSlot) : [],
    pace: raw.pace === "quick" || raw.pace === "instant" ? raw.pace : "life",
    running: raw.running !== false
  };
}

function normalizeLLM(raw: any): LLMConfig {
  const preset = findProvider(raw?.presetId);
  return {
    presetId: preset?.id ?? "custom-openai",
    proto: raw?.proto === "anthropic" || raw?.proto === "openai" ? raw.proto : preset?.proto ?? "openai",
    baseURL: raw?.baseURL || preset?.baseURL || undefined,
    apiKey: String(raw?.apiKey ?? ""),
    model: String(raw?.model || preset?.defaultModel || ""),
    temperature: typeof raw?.temperature === "number" ? clampNum(raw.temperature, 0, 2, 1) : undefined
  };
}

function normalizeCommunication(raw: any, legacyVibe?: string): Communication {
  const byId = (id: string) => COMMUNICATION_PRESETS.find(p => p.id === id)!.profile;
  const base = legacyVibe === "warm" ? byId("cute") : legacyVibe === "short" ? byId("alt") : byId("normal");
  const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
    allowed.includes(value as T) ? value as T : fallback;
  return {
    notifications: pick(raw?.notifications, ["muted", "normal", "priority"], base.notifications),
    messageStyle: pick(raw?.messageStyle, ["one-liners", "balanced", "bursty", "longform"], base.messageStyle),
    initiative: pick(raw?.initiative, ["low", "medium", "high"], base.initiative),
    lifeSharing: pick(raw?.lifeSharing, ["low", "medium", "high"], base.lifeSharing)
  };
}

export function normalizeOwnerId(value: unknown): number | undefined {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

export function validTz(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; }
}

function validSlot(s: any): boolean {
  return s && /^\d{1,2}:\d{2}$/.test(s.from) && /^\d{1,2}:\d{2}$/.test(s.to) && typeof s.label === "string";
}

function cleanSlot(s: any): BusySlot {
  const days = Array.isArray(s.days) ? s.days.filter((d: Weekday) => WEEKDAYS.includes(d)) : [];
  return { label: s.label.trim(), from: s.from, to: s.to, ...(days.length ? { days } : {}) };
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  return value === undefined || value === null || value === "" || !Number.isFinite(n) ? fallback : Math.min(max, Math.max(min, n));
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  return Math.round(clampNum(value, min, max, fallback));
}
