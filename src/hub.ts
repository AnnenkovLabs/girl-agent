import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import path from "node:path";
import type { Channel } from "./channel.js";
import {
  freeSlug, listProfiles, normalizeConfig, profileDir, readConfig, readText, saveConfig, trashProfile, writeText,
  type GirlConfig, type LLMConfig
} from "./config.js";
import { Store } from "./db.js";
import type { Persona } from "./engine/mind.js";
import { Girl } from "./girl.js";
import { importLegacy } from "./legacy.js";
import { makeLLM } from "./llm.js";
import { inventPersona } from "./persona.js";
import { AccountChannel } from "./telegram/account.js";
import { BotChannel } from "./telegram/bot.js";
import { findLocalProxy, NoLink } from "./telegram/proxy.js";

/** Все девушки этого компьютера. */
export class Hub extends EventEmitter<{ event: [slug: string, type: string, data?: unknown] }> {
  private girls = new Map<string, Girl>();
  private retry = new Map<string, NodeJS.Timeout>();

  constructor(private opts: { channel?: (cfg: GirlConfig) => Channel | undefined } = {}) {
    super();
  }

  /** Поднимает всех, кто был включён. Ошибка у одной не мешает остальным. */
  boot(only?: string): void {
    for (const slug of only ? [only] : listProfiles()) {
      try {
        const girl = this.get(slug);
        if (girl.cfg.running) void this.start(slug).catch(() => { /* причина уже в журнале, повтор запланирован */ });
      } catch (e) {
        console.error(`Не получилось открыть профиль ${slug}: ${(e as Error).message}`);
      }
    }
  }

  list(): Girl[] {
    return listProfiles().flatMap(slug => { try { return [this.get(slug)]; } catch { return []; } });
  }

  get(slug: string): Girl {
    const known = this.girls.get(slug);
    if (known) return known;
    const cfg = readConfig(slug);
    if (!cfg) throw new Error("Такого профиля нет.");
    const fresh = !existsSync(path.join(profileDir(slug), "girl.db"));
    const store = new Store(profileDir(slug));
    if (fresh) {
      const moved = importLegacy(cfg, store);
      if (moved) {
        // старая могла быть выключена: пусть человек сам решит, когда ей ожить
        cfg.running = false;
        saveConfig(cfg);
        store.log(Date.now(), "info", `Переехала из старой версии: ${moved.messages} сообщений, ${moved.notes} воспоминаний, ${moved.days} дней дневника`);
      }
    }
    return this.adopt(new Girl(cfg, { store }));
  }

  private adopt(girl: Girl): Girl {
    const slug = girl.cfg.slug;
    girl.on("message", m => this.emit("event", slug, "message", m));
    girl.on("feed", f => this.emit("event", slug, "feed", f));
    girl.on("typing", on => this.emit("event", slug, "typing", on));
    girl.on("change", () => this.emit("event", slug, "change"));
    this.girls.set(slug, girl);
    return girl;
  }

  create(raw: Record<string, unknown>, persona: Persona): Girl {
    const slug = freeSlug(String(raw.name ?? ""));
    const cfg = normalizeConfig({ ...raw, slug, createdAt: new Date().toISOString() });
    saveConfig(cfg);
    this.setPersona(slug, persona);
    return this.get(slug);
  }

  setPersona(slug: string, p: Persona): void {
    writeText(slug, "persona.md", p.about.trim() + "\n");
    writeText(slug, "speech.md", p.speech.trim() + "\n");
    writeText(slug, "communication.md", p.bounds.trim() + "\n");
  }

  async start(slug: string): Promise<void> {
    clearTimeout(this.retry.get(slug));
    const girl = this.get(slug);
    if (girl.running) return;
    if (!girl.cfg.running) this.save(girl, { ...girl.cfg, running: true });
    await this.fillPersona(girl);
    try {
      await this.connect(girl);
    } catch (e) {
      // интернет вернётся, прокси включат: пробуем дальше сами
      this.retry.set(slug, setTimeout(() => void this.start(slug).catch(() => {}), 60_000));
      throw e;
    }
  }

  /** Профиль из файла или установщика приходит без характера: придумываем его один раз. */
  private async fillPersona(girl: Girl): Promise<void> {
    const { slug, name, age, language, nationality, personaNotes = "" } = girl.cfg;
    if (readText(slug, "persona.md").trim()) return;
    try {
      const made = await inventPersona(makeLLM(girl.cfg.llm), { description: personaNotes, name, age, language, nationality });
      this.setPersona(slug, made);
      if (!girl.cfg.busySchedule.length) this.save(girl, { ...girl.cfg, busySchedule: made.busySchedule });
      girl.tell("Придумался характер, он лежит в persona.md");
    } catch (e) {
      girl.tell(`Характер пока не придумался: ${(e as Error).message}`);
    }
  }

  private async connect(girl: Girl): Promise<void> {
    const make = () => this.opts.channel?.(girl.cfg) ?? (girl.cfg.mode === "bot" ? new BotChannel(girl.cfg) : girl.cfg.mode === "userbot" ? new AccountChannel(girl.cfg) : undefined);
    try {
      return await girl.start(make());
    } catch (e) {
      const { proxy } = girl.cfg.telegram;
      if (!(e instanceof NoLink) || (proxy && !proxy.auto)) throw e;
      const found = await findLocalProxy();
      if (!found && !proxy) throw e;
      this.save(girl, { ...girl.cfg, telegram: { ...girl.cfg.telegram, proxy: found } });
      await girl.start(make());
      if (found) girl.tell(`Напрямую Telegram не открылся, нашла прокси твоего VPN на порту ${found.port} и подключилась через него`);
    }
  }

  async stop(slug: string): Promise<void> {
    clearTimeout(this.retry.get(slug));
    const girl = this.get(slug);
    this.save(girl, { ...girl.cfg, running: false });
    await girl.stop();
  }

  /** Меняет настройки. Если поменялось подключение, она переподключается сама. */
  async update(slug: string, patch: Record<string, unknown>): Promise<Girl> {
    const girl = this.get(slug);
    const next = normalizeConfig({ ...girl.cfg, ...patch, slug });
    const link = (c: GirlConfig) => JSON.stringify([c.mode, c.telegram]);
    const relink = link(next) !== link(girl.cfg);
    const was = girl.running || (girl.cfg.running && !!girl.problem);
    if (relink && girl.running) await girl.stop();
    this.save(girl, next);
    if (relink && was) await this.start(slug);
    return girl;
  }

  private save(girl: Girl, cfg: GirlConfig): void {
    saveConfig(cfg);
    girl.setConfig(cfg);
  }

  async remove(slug: string): Promise<void> {
    clearTimeout(this.retry.get(slug));
    const girl = this.girls.get(slug);
    if (girl) {
      await girl.stop();
      girl.store.close();
      this.girls.delete(slug);
    }
    trashProfile(slug);
  }

  async close(): Promise<void> {
    for (const t of this.retry.values()) clearTimeout(t);
    await Promise.allSettled([...this.girls.values()].map(async g => { await g.stop(); g.store.close(); }));
  }

  /** Ключ, который уже есть у другой девушки, не нужно вставлять заново. */
  knownLLM(): { slug: string; llm: LLMConfig }[] {
    return this.list().filter(g => g.cfg.llm.model).map(g => ({ slug: g.cfg.slug, llm: g.cfg.llm }));
  }
}

export function personaOf(slug: string): Persona {
  return { about: readText(slug, "persona.md").trim(), speech: readText(slug, "speech.md").trim(), bounds: readText(slug, "communication.md").trim() };
}
