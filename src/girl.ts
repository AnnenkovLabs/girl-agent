import { randomInt } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Channel, Incoming, Self, Sender } from "./channel.js";
import { profileDir, readText, saveConfig, type GirlConfig } from "./config.js";
import { Store, type FeedItem, type Media, type Message } from "./db.js";
import { cool, feel, heartWords, newHeart, type Heart } from "./engine/heart.js";
import { blockAt, dayKey, draftDay, isOnline, nextLook, parsePlan, planPrompt, type Block, type Day } from "./engine/life.js";
import {
  brokeCharacter, dreamPrompt, isCrisis, mediaLabel, parseDream, parseReply, stripReasoning, systemPrompt, tidy, turnPrompt, compactAsk,
  type Persona, type Reply, type Turn
} from "./engine/mind.js";
import { isSmall, makeLLM, LLMError, type Image, type LLM } from "./llm.js";
import { findStage, type Score, type StageId } from "./presets.js";
import { addDays, chance, clock, HOUR, humanDate, local, MIN } from "./time.js";

export const OWNER = "owner";

interface Impulse {
  at: number;
  about?: string;
}
type LiveDay = Day & { impulses: Impulse[] };

interface ChatState {
  id: string;
  /** Куда писать в Telegram. У окна в браузере этого нет. */
  tgId?: number;
  name?: string;
  firstAt?: number;
  /** Когда она увидит непрочитанное. */
  lookAt?: number;
  /** До этого момента она сидит в чате и отвечает сразу. */
  openUntil?: number;
  laterAt?: number;
  laterWhy?: string;
  retryAt?: number;
  fails?: number;
  /** Уже придумала, но связь оборвалась: досылается, как только сможет. */
  unsent?: string[];
}

type Reason = { kind: "answer" } | { kind: "later"; why: string } | { kind: "plan"; what: string } | { kind: "impulse"; about?: string };

interface Events {
  feed: [FeedItem];
  message: [Message];
  typing: [boolean];
  change: [];
}

class Unwelcome extends Error {}

export interface GirlOptions {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  llm?: LLM;
  smallLlm?: LLM;
  channel?: Channel;
  store?: Store;
  persona?: Persona;
}

export class Girl extends EventEmitter<Events> {
  readonly store: Store;
  self?: Self;
  paused = false;
  running = false;
  /** Что мешает ей работать прямо сейчас, человеческими словами. */
  problem?: string;

  private llm: LLM;
  private small: LLM;
  private channel?: Channel;
  private timer?: NodeJS.Timeout;
  private chats = new Map<string, ChatState>();
  private busy = new Map<string, { thinking?: AbortController; done: Promise<void> }>();
  private days = new Map<string, LiveDay>();
  private background?: Promise<void>;
  private backgroundRetry = new Map<string, number>();
  private thinkingSince?: number;
  private onlineUntil = 0;
  private onlineSent = { on: false, at: 0 };
  private ignored = new Set<number>();
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(public cfg: GirlConfig, private opts: GirlOptions = {}) {
    super();
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
    this.store = opts.store ?? new Store(profileDir(cfg.slug));
    this.channel = opts.channel;
    this.llm = opts.llm ?? makeLLM(cfg.llm);
    this.small = opts.smallLlm ?? (cfg.minorLlm ? makeLLM(cfg.minorLlm) : this.llm);
    for (const id of new Set([OWNER, ...this.store.chats()])) {
      this.chats.set(id, { ...this.store.get<ChatState>(`chat:${id}`), id });
    }
  }

  // ---------------------------------------------------------------- жизнь процесса

  async start(channel = this.channel): Promise<void> {
    if (this.running) return;
    this.channel = channel;
    this.running = true;
    this.problem = undefined;
    if (channel) {
      try {
        this.self = await channel.start(e => this.receive(e), text => this.setProblem(text));
      } catch (e) {
        this.running = false;
        this.setProblem(message(e));
        throw e;
      }
    }
    if (channel && this.cfg.ownerId && !this.owner().tgId) this.update(this.owner(), { tgId: this.cfg.ownerId });
    this.note("info", channel ? `На связи${this.self?.username ? ` как @${this.self.username}` : ""}` : "Проснулась в браузере");
    if (!this.opts.now) {
      this.timer = setInterval(() => this.tick(), 1000);
      this.tick();
    }
    this.emit("change");
  }

  async stop(): Promise<void> {
    this.running = false;
    clearInterval(this.timer);
    for (const b of this.busy.values()) b.thinking?.abort();
    await Promise.race([this.idle(), new Promise(r => setTimeout(r, 3000))]);
    await this.channel?.online?.(false).catch(() => {});
    await this.channel?.stop().catch(() => {});
    this.emit("change");
  }

  setPaused(on: boolean): void {
    this.paused = on;
    this.emit("change");
  }

  setConfig(cfg: GirlConfig): void {
    this.cfg = cfg;
    if (!this.opts.llm) {
      this.llm = makeLLM(cfg.llm);
      this.small = cfg.minorLlm ? makeLLM(cfg.minorLlm) : this.llm;
    }
    // расписание могло поменяться: пересобираем сегодняшний день
    this.days.clear();
    this.backgroundRetry.clear();
    const chat = this.owner();
    if (this.store.unseen(OWNER).length) this.schedule(chat);
    this.setProblem(undefined);
  }

  /** Дождаться, пока она договорит и додумает. */
  async idle(): Promise<void> {
    while (this.busy.size || this.background) {
      await Promise.allSettled([...[...this.busy.values()].map(b => b.done), this.background]);
    }
  }

  tick(): void {
    if (!this.running || this.paused) return;
    const now = this.now();
    try {
      for (const chat of this.chats.values()) this.tickChat(chat, now);
      this.tickInitiative(now);
      this.tickOnline(now);
      this.tickBackground(now);
    } catch (e) {
      this.setProblem(`Внутренняя ошибка: ${message(e)}`);
    }
  }

  private tickChat(chat: ChatState, now: number): void {
    if (this.busy.has(chat.id) || now < (chat.retryAt ?? 0)) return;
    if (chat.unsent) return this.occupy(chat, () => this.resend(chat, chat.unsent!));
    if (this.store.unseen(chat.id).some(m => m.who === "him")) {
      if (chat.lookAt === undefined) this.schedule(chat);
      else if (now >= chat.lookAt) this.launch(chat, { kind: "answer" });
    } else if (chat.laterAt && now >= chat.laterAt) {
      if (blockAt(this.day(now), now).phone === "sleep") chat.laterAt = undefined;
      else this.launch(chat, { kind: "later", why: chat.laterWhy ?? "" });
    }
  }

  private tickInitiative(now: number): void {
    const chat = this.owner();
    if (this.busy.has(OWNER) || !chat.firstAt || now < (chat.retryAt ?? 0) || (this.channel && !chat.tgId)) return;
    const day = this.day(now);
    const phone = blockAt(day, now).phone;
    if (this.heart().stage === "dumped") return;

    const plan = this.store.plans().find(p => p.at <= now);
    if (plan && (phone === "free" || phone === "glance")) {
      this.store.deletePlan(plan.id);
      if (now - plan.at < 12 * HOUR && !this.unanswered()) this.launch(chat, { kind: "plan", what: plan.what });
      return;
    }
    const due = day.impulses.find(i => i.at <= now);
    if (!due) return;
    day.impulses = day.impulses.filter(i => i !== due);
    this.saveDay(day);
    const quiet = now - Math.max(this.store.lastAt(OWNER, "him"), this.store.lastAt(OWNER, "her"));
    const midnight = due.about?.startsWith("Наступил Новый год");
    if (now - due.at < 45 * MIN && (midnight || (quiet > 40 * MIN && !this.unanswered())) && !this.store.unseen(OWNER).length) {
      this.launch(chat, { kind: "impulse", about: due.about });
    }
  }

  /** Гордость: на два сообщения без ответа третьего не бывает. */
  private unanswered(): boolean {
    const recent = this.store.messages(OWNER, 8).filter(m => m.who !== "event");
    const tail = recent.slice(recent.findLastIndex(m => m.who === "him") + 1);
    return tail.filter((m, i) => i === 0 || m.at - tail[i - 1]!.at > 30 * MIN).length >= 2;
  }

  private tickOnline(now: number): void {
    if (!this.channel?.online) return;
    const on = this.busy.size > 0 || now < this.onlineUntil || isOnline(this.cfg, this.day(now), now);
    if (on === this.onlineSent.on && (!on || now - this.onlineSent.at < 45_000)) return;
    this.onlineSent = { on, at: now };
    void this.channel.online(on).catch(() => {});
    if (on) this.emit("change");
  }

  /** Дневник и расписание пишутся в фоне и никогда не задерживают переписку. */
  private tickBackground(now: number): void {
    if (this.background) return;
    const day = this.day(now);
    const run = (key: string, job: () => Promise<void>) => {
      if ((this.backgroundRetry.get(key) ?? 0) > now) return false;
      this.background = job()
        .then(() => { this.backgroundRetry.set(key, Infinity); })
        .catch(e => {
          this.backgroundRetry.set(key, this.now() + 30 * MIN);
          this.note("problem", `Фоновая задача отложена: ${message(e)}`);
        })
        .finally(() => { this.background = undefined; });
      return true;
    };
    // слабой локальной модели день не придумать, а видеокарта нужна для переписки
    if (day.source === "draft" && now < day.sleep && !isSmall((this.cfg.minorLlm ?? this.cfg.llm)) && run(`plan:${day.key}`, () => this.livenDay(day))) return;
    const asleep = now > day.sleep + 5 * MIN && !this.busy.size && now > (this.owner().openUntil ?? 0);
    const night = asleep ? day.key : addDays(day.key, -1);
    if (!this.store.hasDiary(night)) run(`dream:${night}`, () => this.dream(night));
  }

  // ---------------------------------------------------------------- входящее

  receive(e: Incoming): void {
    if (!this.running) return;
    try {
      this.onIncoming(e);
    } catch (err) {
      this.setProblem(`Не смогла принять сообщение: ${message(err)}`);
    }
  }

  private onIncoming(e: Incoming): void {
    const now = this.now();
    if (e.type === "delete") {
      for (const chat of this.chats.values()) {
        if (e.chatId && chat.tgId !== e.chatId) continue;
        for (const tg of e.tg) {
          const m = this.store.byTg(chat.id, tg);
          if (m?.who !== "him") continue;
          const text = m.seen ? `он удалил своё сообщение «${m.text.slice(0, 120)}», но ты успела прочитать` : "он удалил сообщение, ты не успела прочитать";
          this.store.setText(m.id, "[удалено]");
          if (!m.seen) this.store.markSeen(chat.id, m.id);
          this.addEvent(chat, text, now);
        }
      }
      return;
    }
    const paired = !!this.cfg.ownerId;
    const chat = this.chatFor(e.from, e.type === "message" ? e.text : "");
    if (!chat) return;
    // само сообщение с кодом ей не показываем, иначе она начнёт спрашивать, что это за цифры
    if (!paired && e.type === "message") {
      const rest = e.text.replace(this.pairCode(), "").trim();
      this.store.set("pair", undefined);
      if (!rest) return;
      e = { ...e, text: rest };
    }
    switch (e.type) {
      case "typing":
        // пока он печатает, она не перебивает
        if (chat.lookAt && chat.lookAt > now && now < (chat.openUntil ?? 0)) this.update(chat, { lookAt: Math.min(now + 6000, (this.store.unseen(chat.id)[0]?.at ?? now) + 25_000) });
        return;
      case "edit": {
        const m = this.store.byTg(chat.id, e.tg);
        if (m?.who === "him" && m.text !== e.text) {
          this.store.setText(m.id, e.text);
          this.emit("change");
        }
        return;
      }
      case "reaction":
        this.reactedTo(this.store.byTg(chat.id, e.tg)?.id ?? 0, e.emoji);
        return;
      case "sticker-learned": {
        const known = this.store.get<Record<string, string>>("stickers") ?? {};
        this.store.set("stickers", { ...known, [e.emoji]: e.fileId });
        return;
      }
      case "message": {
        const media = e.media && this.keepMedia(e.media);
        const text = e.forwardedFrom ? `(переслал от ${e.forwardedFrom}) ${e.text}` : e.text;
        const reply = e.replyTg ? this.store.byTg(chat.id, e.replyTg) : undefined;
        this.say(chat, text, { media, tg: e.tg, replyTo: reply?.id });
      }
    }
  }

  /** Сообщение от человека, откуда бы оно ни пришло. */
  say(chat: ChatState | string, text: string, extra: { media?: Media; tg?: number; replyTo?: number } = {}): Message {
    const state = typeof chat === "string" ? this.chats.get(chat)! : chat;
    const now = this.now();
    const m = this.store.addMessage({ chat: state.id, who: "him", text, at: now, seen: false, ...extra });
    if (!state.firstAt) this.update(state, { firstAt: now });
    this.emit("message", m);
    this.note("see", `${state.id === OWNER ? "Он написал" : `Написал ${state.name ?? "посторонний"}`}: ${messagePreview(m).slice(0, 80)}`);
    this.schedule(state);
    // дописал, пока она думала: пусть прочитает всё сразу
    this.busy.get(state.id)?.thinking?.abort();
    return m;
  }

  /** Он поставил или убрал реакцию на её сообщение. */
  reactedTo(id: number, emoji?: string): void {
    const m = this.store.byId(id);
    const chat = m && this.chats.get(m.chat);
    if (!chat || m.who !== "her") return;
    this.store.setReaction(id, emoji ?? null);
    if (emoji) this.addEvent(chat, `он поставил ${emoji} на твоё «${m.text.slice(0, 60)}»`, this.now());
    this.emit("change");
  }

  private addEvent(chat: ChatState, text: string, at: number): void {
    this.emit("message", this.store.addMessage({ chat: chat.id, who: "event", text, at, seen: true }));
  }

  private chatFor(from: Sender, text = ""): ChatState | undefined {
    if (!this.cfg.ownerId) {
      // нового бота никто, кроме хозяина, не знает. А на живой аккаунт может написать кто угодно
      if (this.cfg.mode === "userbot" && !text.includes(this.pairCode())) {
        if (!this.ignored.has(from.id)) this.note("skip", `Пишет ${from.name ?? from.id}. Она ещё не знает, кто её человек: пришли ей со своего аккаунта код ${this.pairCode()}`);
        this.ignored.add(from.id);
        return undefined;
      }
      this.cfg = { ...this.cfg, ownerId: from.id };
      saveConfig(this.cfg);
      this.note("info", `Теперь её человек: ${from.name ?? from.id}`);
    }
    if (from.id === this.cfg.ownerId) {
      const chat = this.owner();
      if (chat.tgId !== from.id || (from.name && chat.name !== from.name)) this.update(chat, { tgId: from.id, name: from.name ?? chat.name });
      return chat;
    }
    if (this.cfg.privacy !== "allow-strangers") {
      if (!this.ignored.has(from.id)) this.note("skip", `Пишет посторонний (${from.name ?? from.id}). Она отвечает только своему человеку`);
      this.ignored.add(from.id);
      return undefined;
    }
    const id = `tg:${from.id}`;
    let chat = this.chats.get(id);
    if (!chat) this.chats.set(id, chat = { id });
    this.update(chat, { tgId: from.id, name: from.name ?? chat.name });
    return chat;
  }

  /** Код, по которому она узнаёт своего человека на обычном аккаунте. */
  pairCode(): string {
    const known = this.store.get<string>("pair");
    if (known) return known;
    const code = String(randomInt(100_000, 1_000_000));
    this.store.set("pair", code);
    return code;
  }

  /** Решает, когда она заметит непрочитанное, и записывает почему. */
  private schedule(chat: ChatState): void {
    const now = this.now();
    const unseen = this.store.unseen(chat.id);
    const crisis = unseen.some(m => isCrisis(m.text));
    const first = unseen[0]?.at ?? now;
    const settle = Math.min(now + 2200 + Math.random() * 2600, Math.max(now + 800, first + 25_000));
    const meeting = chat.id === OWNER && now - (chat.firstAt ?? now) < 25 * MIN;
    if (this.cfg.pace === "instant") return this.update(chat, { lookAt: now + 1400 });
    if (crisis) return this.update(chat, { lookAt: now + 2500 });
    if (now < (chat.openUntil ?? 0) || this.busy.has(chat.id)) {
      const distracted = this.cfg.pace === "life" && Math.random() < 0.1 ? 30_000 + Math.random() * 100_000 : 0;
      return this.update(chat, { lookAt: settle + distracted });
    }
    if (meeting) return this.update(chat, { lookAt: settle + 3000 + Math.random() * 9000 });
    if (chat.lookAt && chat.lookAt > now) return this.update(chat, { lookAt: Math.max(chat.lookAt, settle) });
    const stage = chat.id === OWNER ? this.heart().stage : "tg-given-cold";
    const lookAt = Math.max(settle, nextLook(this.cfg, at => this.day(at), now, findStage(stage).attention));
    this.update(chat, { lookAt });
    if (lookAt - now > 2 * MIN) {
      const b = blockAt(this.day(now), now);
      this.note("see", `Сейчас она ${b.what}. Увидит сообщение примерно в ${clock(lookAt, this.cfg.tz)}`);
    }
  }

  // ---------------------------------------------------------------- ход

  private launch(chat: ChatState, reason: Reason): void {
    this.occupy(chat, slot => this.turn(chat, reason, slot));
  }

  private occupy(chat: ChatState, job: (slot: { thinking?: AbortController }) => Promise<void>): void {
    const slot: { thinking?: AbortController; done: Promise<void> } = { done: Promise.resolve() };
    this.busy.set(chat.id, slot);
    slot.done = job(slot)
      .catch(e => this.failed(chat, e))
      .finally(() => {
        this.busy.delete(chat.id);
        this.emit("typing", false);
        this.emit("change");
      });
  }

  private failed(chat: ChatState, e: unknown): void {
    if (!this.running) return;
    const fails = (chat.fails ?? 0) + 1;
    const wait = [20_000, MIN, 5 * MIN, 15 * MIN][Math.min(fails - 1, 3)]!;
    this.update(chat, { fails, retryAt: this.now() + wait });
    // отказ на одно сообщение не чинится повтором, просто оставляем прочитанным
    if (e instanceof LLMError && e.kind === "refusal") {
      this.store.markSeen(chat.id, Number.MAX_SAFE_INTEGER);
      this.update(chat, { fails: 0, retryAt: undefined, lookAt: undefined });
      this.note("problem", e.message);
      return;
    }
    this.setProblem(message(e));
  }

  private async turn(chat: ChatState, reason: Reason, slot: { thinking?: AbortController }): Promise<void> {
    const stranger = chat.id !== OWNER;
    const system = systemPrompt(this.cfg, this.persona(), stranger);
    let fresh: Message[] = [];
    let reply: Reply | undefined;
    let started = this.now();
    let correction = "";

    for (let attempt = 0; !reply && attempt < 5; attempt++) {
      fresh = this.store.unseen(chat.id);
      if (attempt === 0) await this.sleep(this.speed(400 + fresh.reduce((n, m) => n + m.text.length, 0) * 22, 6000));
      fresh = this.store.unseen(chat.id);
      started = this.now();
      const abort = slot.thinking = new AbortController();
      const typing = setTimeout(() => this.showTyping(chat), this.speed(1800, 1800));
      this.thinkingSince = this.now();
      try {
        const asked = Date.now();
        const turn = this.context(chat, reason, fresh, stranger);
        const small = isSmall(this.cfg.llm);
        const ask = small ? compactAsk(turn, this.persona()) : { system, user: turnPrompt(turn) + correction };
        const raw = await this.llm({ ...ask, signal: abort.signal, images: this.images(fresh), maxTokens: small ? 400 : 4000 });
        this.note("llm", `Модель ответила за ${((Date.now() - asked) / 1000).toFixed(1)} с`);
        const parsed = parseReply(raw, this.cfg.tz);
        const broken = !stranger && parsed.messages.some(brokeCharacter);
        const empty = !parsed.messages.length && !parsed.silent && !parsed.reactions.length && !parsed.later && !parsed.sticker && !parsed.block;
        if ((broken || empty) && !correction) {
          correction = broken
            ? `\n\n(Предыдущий вариант звучал как программа, а не как ты. Напиши заново, как ${this.cfg.name}, в формате тегов.)`
            : "\n\n(Нужен ответ в формате тегов: <mind>, <msg> или <silent/>.)";
          continue;
        }
        if (broken) parsed.messages = [];
        reply = parsed;
      } catch (e) {
        // нас прервали, потому что он дописал ещё: пересматриваем с новым сообщением
        if (!abort.signal.aborted || !this.running) throw e;
        await this.sleep(1200);
      } finally {
        clearTimeout(typing);
        this.thinkingSince = undefined;
        slot.thinking = undefined;
      }
    }
    if (!reply) return;
    this.setProblem(undefined);
    await this.act(chat, reason, reply, fresh, started);
  }

  private context(chat: ChatState, reason: Reason, fresh: Message[], stranger: boolean): Turn {
    const now = this.now();
    const day = this.day(now);
    const history = this.store.messages(chat.id, 50);
    const heart = stranger ? newHeart("tg-given-cold", now) : this.heart();
    const words = [...fresh.map(m => m.text), ...history.slice(-4).map(m => m.text), "about" in reason ? reason.about ?? "" : "what" in reason ? reason.what : ""].join(" ");
    return {
      cfg: this.cfg, now, day, heart, history, fresh, stranger,
      doing: this.doing(chat, day, now),
      portrait: this.store.get<string>("portrait") ?? "",
      recalled: stranger ? [] : this.store.recall(words),
      facts: stranger ? [] : [...this.store.notes("him").slice(-6), ...this.store.notes("me").slice(-8), ...this.store.notes("us").slice(-5)],
      plans: stranger ? [] : this.store.plans(),
      diary: stranger ? [] : this.store.diary(3),
      stickers: this.channel?.sticker ? Object.keys(this.store.get<Record<string, string>>("stickers") ?? {}) : [],
      why: this.nudge(chat, reason, fresh, heart, blockAt(day, now))
    };
  }

  private doing(chat: ChatState, day: Day, now: number): string | undefined {
    if (blockAt(day, now).phone !== "sleep") return undefined;
    return now < (chat.openUntil ?? 0) + 20 * MIN || now - day.sleep < 90 * MIN
      ? "уже должна спать, но лежит в темноте с телефоном"
      : "проснулась среди ночи, сонная, телефон слепит глаза";
  }

  /** Чего ей сейчас хочется. Бросок решает настроение, а не судьбу сообщения: важное она заметит всегда. */
  private nudge(chat: ChatState, reason: Reason, fresh: Message[], heart: Heart, block: Block): string {
    if (reason.kind === "later") return `Ты отходила${reason.why ? ` (${reason.why})` : ""} и снова взяла телефон. Напиши ему сама, как пишут, когда освободились. Если уже не к месту, <silent/>.`;
    if (reason.kind === "plan") return `Ты собиралась написать ему сама: ${reason.what}. Напиши это своими словами. Если уже неуместно, <silent/>.`;
    if (reason.kind === "impulse") {
      const waiting = this.store.messages(chat.id, 1)[0]?.who === "her";
      return `Ты сама взяла телефон, захотелось написать ему первой. ${reason.about ? `Повод: ${reason.about}.` : "Особого повода нет: просто вспомнила, стало скучно или любопытно, как он."}${waiting ? " На твоё прошлое сообщение он так и не ответил." : ""} Начни как живой человек, без «привет, как дела». Если писать не хочется, <silent/>.`;
    }
    if (fresh.some(m => isCrisis(m.text))) return "Это серьёзно. Отвечай сразу, тепло и по-человечески.";
    if (heart.stage === "dumped") return "Ты с ним не общаешься. Скорее всего <silent/>. Ответь, только если это искреннее извинение или что-то действительно важное.";
    const open = this.now() < (chat.openUntil ?? 0);
    const roll = chance(this.cfg.slug, "mood", fresh.at(-1)?.id ?? 0);
    const lazy = findStage(heart.stage).ignore * (0.4 + this.cfg.ignoreTendency / 58) * (open ? 0.4 : 1);
    if (roll < lazy) return "Отвечать тебе лень. Если там нет ничего важного и ничего не зацепило, оставь прочитанным (<silent/>), поставь реакцию или отделайся парой слов.";
    if (heart.hurt) return "Ты всё ещё обижена и не делаешь вид, что всё хорошо. Коротко и прохладно, пока он сам не поймёт.";
    if (block.phone === "glance") return "Ты на бегу, телефон урывками. Ответь коротко.";
    if (roll > 0.88 && this.cfg.communication.lifeSharing !== "low") return "Ответь, и есть настроение поболтать: можешь заодно рассказать что-то своё из сегодняшнего дня.";
    if (roll > 0.55) return "Ответь ему.";
    return "Ответь просто, одной короткой репликой.";
  }

  private async act(chat: ChatState, reason: Reason, reply: Reply, fresh: Message[], started: number): Promise<void> {
    const now = this.now();
    const lastSeen = fresh.at(-1);
    const stranger = chat.id !== OWNER;
    if (lastSeen) this.store.markSeen(chat.id, lastSeen.id);
    this.update(chat, { lookAt: undefined, laterAt: undefined, laterWhy: undefined, retryAt: undefined, fails: 0 });
    // пришло что-то ещё, пока она решала: вернётся к этому сразу после ответа
    if (this.store.unseen(chat.id).some(m => m.who === "him")) this.update(chat, { lookAt: now + 3000 });
    const tgId = chat.tgId;
    if (tgId && lastSeen) await this.channel?.read(tgId, lastSeen.tg).catch(() => {});

    if (!stranger) this.absorb(reply, now);
    if (reply.block && stranger && tgId && this.channel?.block) {
      await this.channel.block(tgId);
      this.note("skip", `Заблокировала постороннего (${chat.name ?? tgId})`);
      return;
    }
    for (const r of reply.reactions.slice(0, 2)) {
      const m = (r.to && this.store.byId(r.to)) || lastSeen;
      if (m?.chat !== chat.id || m.who !== "him") continue;
      this.store.setReaction(m.id, r.emoji);
      if (tgId && m.tg) await this.channel?.react(tgId, m.tg, r.emoji).catch(() => {});
      this.note("send", `Поставила ${r.emoji}`);
    }

    const cold = this.heart().score.annoyance > 45 || !!this.heart().hurt;
    const recent = new Set(this.store.messages(chat.id, 14).filter(m => m.who === "her").map(m => same(m.text)));
    const lines = (reply.silent && !reply.messages.length ? [] : reply.messages)
      .map(t => tidy(t, { name: this.cfg.name, cold }))
      .filter(t => t && !(same(t).length > 10 && recent.has(same(t))))
      .filter((t, i, all) => all.findIndex(o => same(o) === same(t)) === i);

    let sent = await this.speak(chat, lines, started);
    const fileId = reply.sticker && this.store.get<Record<string, string>>("stickers")?.[reply.sticker];
    if (fileId && tgId && this.channel?.sticker) {
      const tg = await this.deliver(ch => ch.sticker!(tgId, fileId));
      this.emit("message", this.store.addMessage({ chat: chat.id, who: "her", text: "", at: this.now(), tg, seen: true, media: { kind: "sticker", emoji: reply.sticker } }));
      sent++;
    }
    this.afterTurn(chat, reason, reply, sent);
  }

  private async speak(chat: ChatState, lines: string[], started: number): Promise<number> {
    const tgId = chat.tgId;
    for (const [i, line] of lines.entries()) {
      const typing = this.speed(500 + line.length * (75 + Math.random() * 55), 14_000);
      const spent = i === 0 ? this.now() - started : 0;
      this.showTyping(chat);
      for (let left = Math.max(i ? 500 : 250, typing - spent); left > 0; left -= 4500) {
        await this.sleep(Math.min(left, 4500));
        if (left > 4500) this.showTyping(chat);
      }
      const slip = this.cfg.pace !== "instant" && Math.random() < 0.035 ? typo(line) : undefined;
      let tg: number | undefined;
      try {
        tg = tgId ? await this.deliver(ch => ch.send(tgId, slip ?? line)) : undefined;
      } catch (e) {
        this.update(chat, { unsent: e instanceof Unwelcome ? undefined : lines.slice(i) });
        throw e;
      }
      const m = this.store.addMessage({ chat: chat.id, who: "her", text: slip ?? line, at: this.now(), tg, seen: true });
      this.emit("message", m);
      if (slip) {
        await this.sleep(1800 + Math.random() * 2500);
        if (tgId && tg) await this.channel?.edit(tgId, tg, line).catch(() => {});
        this.store.setText(m.id, line);
        this.emit("change");
      }
      await this.sleep(this.speed(250 + Math.random() * 900, 1500));
    }
    return lines.length;
  }

  private async resend(chat: ChatState, lines: string[]): Promise<void> {
    await this.speak(chat, lines, this.now());
    this.update(chat, { unsent: undefined, fails: 0, retryAt: undefined });
    this.setProblem(undefined);
    this.note("info", "Связь вернулась, ответ дошёл");
  }

  /** Обрыв связи на пару секунд не повод терять уже придуманный ответ. */
  private async deliver(send: (ch: Channel) => Promise<number>): Promise<number | undefined> {
    for (const wait of [2000, 8000, 30_000, 0]) {
      if (!this.channel) return undefined;
      try {
        return await send(this.channel);
      } catch (e) {
        const text = message(e);
        if (/403|blocked|USER_IS_BLOCKED|chat not found|PEER_ID_INVALID/i.test(text)) throw new Unwelcome("Telegram не даёт ей написать: чат с ней ещё не начат или она заблокирована.");
        if (!wait || !this.running) throw new Error(`Сообщение не отправилось: ${text}`);
        await this.sleep(wait);
      }
    }
    return undefined;
  }

  private absorb(reply: Reply, now: number): void {
    // простой текст без тегов чувств не несёт: обычный разговор сам понемногу сближает
    const talked = !reply.feel && !reply.mind && reply.messages.length > 0;
    const { heart, news } = feel(this.heart(), talked ? { ...reply, feel: { interest: 1, trust: 1, attraction: 0.5 } } : reply, now, this.cfg.tz);
    this.store.set("heart", heart);
    if (news) this.note("heart", news);
    if (reply.hurt) this.note("heart", `Обиделась: ${reply.hurt.why}`);
    for (const n of reply.notes) {
      if (this.store.addNote(n.about, n.text, now)) this.note("info", `Запомнила: ${n.text}`);
    }
    for (const p of reply.plans.slice(0, 2)) {
      if (p.at < now + 5 * MIN || p.at > now + 60 * 24 * HOUR || this.store.plans().some(o => Math.abs(o.at - p.at) < 30 * MIN)) continue;
      this.store.addPlan(p.at, p.what);
      this.note("plan", `Напишет ${humanDate(local(p.at, this.cfg.tz).date)} в ${clock(p.at, this.cfg.tz)}: ${p.what}`);
    }
  }

  private afterTurn(chat: ChatState, reason: Reason, reply: Reply, sent: number): void {
    const now = this.now();
    this.onlineUntil = now + 20_000 + Math.random() * 70_000;
    if (reply.later) {
      this.update(chat, { openUntil: now, laterAt: now + reply.later.min * MIN, laterWhy: reply.later.why });
      this.note("plan", `Вернётся к переписке примерно в ${clock(now + reply.later.min * MIN, this.cfg.tz)}${reply.later.why ? `: ${reply.later.why}` : ""}`);
      return;
    }
    if (sent || reply.reactions.length) {
      const free = blockAt(this.day(now), now).phone === "free";
      this.update(chat, { openUntil: now + (free ? 4 + Math.random() * 6 : 1.5 + Math.random() * 2.5) * MIN });
      if (chat.id === OWNER && this.heart().stage === "dumped" && sent) {
        this.setStage("tg-given-cold");
      }
      return;
    }
    this.update(chat, { openUntil: now + MIN });
    if (reason.kind !== "answer") return;
    this.note("skip", `Прочитала и не ответила${reply.mind ? `: ${reply.mind}` : ""}`);
    const stage = chat.id === OWNER ? findStage(this.heart().stage) : findStage("tg-given-cold");
    if (chance(this.cfg.slug, "return", now) < stage.reach * 0.45) {
      const at = nextLook(this.cfg, t => this.day(t), now + (40 + Math.random() * 110) * MIN, stage.attention);
      this.update(chat, { laterAt: at, laterWhy: "видела его сообщение и не ответила" });
    }
  }

  // ---------------------------------------------------------------- фон

  private async livenDay(draft: LiveDay): Promise<void> {
    const before = this.store.day<Day>(addDays(draft.key, -1));
    const { system, user } = planPrompt(this.cfg, draft, this.persona().about, before?.moments.map(m => m.what).join("; ") ?? "");
    const day = parsePlan(this.cfg, draft, stripReasoning(await this.small({ system, user, maxTokens: 3000 })));
    if (day.source !== "live") throw new Error("модель не смогла придумать день, останется обычное расписание");
    this.saveDay(this.withImpulses(day));
    this.note("life", "Придумался сегодняшний день");
    this.emit("change");
  }

  private async dream(key: string): Promise<void> {
    const from = this.store.get<number>("dreamedAt") ?? 0;
    const messages = this.store.messagesSince(OWNER, from + 1).filter(m => m.at < this.now());
    if (messages.length < 4) return;
    const { system, user } = dreamPrompt(this.cfg, this.persona().about, this.store.get<string>("portrait") ?? "", this.store.notes(), messages, this.store.day<Day>(key) ?? this.day(this.now()));
    const dream = parseDream(await this.small({ system, user, maxTokens: 3000 }));
    if (!dream.diary) throw new Error("не получилось записать день");
    this.store.transaction(() => {
      this.store.writeDiary(key, dream.diary);
      if (dream.portrait) this.store.set("portrait", dream.portrait);
      for (const id of dream.drop) this.store.deleteNote(id);
      for (const n of dream.notes) this.store.addNote(n.about, n.text, this.now());
      this.store.set("dreamedAt", messages.at(-1)!.at);
    });
    this.note("life", "Записала день в дневник");
    this.emit("change");
  }

  // ---------------------------------------------------------------- состояние

  day(at: number): LiveDay {
    const key = dayKey(this.cfg, at);
    const cached = this.days.get(key);
    if (cached) return cached;
    const draft = draftDay(this.cfg, key);
    const saved = this.store.day<LiveDay>(key);
    // если сон или расписание сменили, сохранённый день уже не про неё
    const fits = saved && Math.abs(saved.wake - draft.wake) < MIN && Math.abs(saved.sleep - draft.sleep) < MIN;
    const day = fits ? saved : this.withImpulses(draft);
    this.days.set(key, day);
    if (this.days.size > 8) this.days.delete(this.days.keys().next().value!);
    if (!fits && key === dayKey(this.cfg, this.now())) this.store.saveDay(key, day);
    return day;
  }

  private saveDay(day: LiveDay): void {
    this.days.set(day.key, day);
    this.store.saveDay(day.key, day);
  }

  /** Моменты дня, когда ей захочется написать первой. */
  private withImpulses(day: Day): LiveDay {
    const stage = findStage(this.heart().stage);
    const want = { low: 0.35, medium: 1.2, high: 2.6 }[this.cfg.communication.initiative] * stage.reach;
    const count = Math.floor(want) + (chance(this.cfg.slug, day.key, "impulses") < want % 1 ? 1 : 0);
    const free = day.blocks.filter(b => b.phone === "free" && b.to - b.from > 15 * MIN);
    const impulses: Impulse[] = [];
    for (let i = 0; i < count && free.length; i++) {
      const moment = this.cfg.communication.lifeSharing === "low" ? undefined : day.moments[(i * 2 + Math.floor(chance(this.cfg.slug, day.key, "moment") * 3)) % Math.max(1, day.moments.length)];
      const after = moment ? free.find(b => b.to > moment.at + 5 * MIN) : undefined;
      const block = after ?? free[Math.floor(chance(this.cfg.slug, day.key, "impulse", i) * free.length)]!;
      const from = Math.max(block.from, moment && after ? moment.at : 0) + 3 * MIN;
      impulses.push({ at: Math.round(from + chance(this.cfg.slug, day.key, "at", i) * Math.max(0, Math.min(block.to - from, 50 * MIN))), about: moment && after ? moment.what : undefined });
    }
    if (day.key.endsWith("12-31") && stage.reach > 0) {
      const midnight = day.wake + ((24 * 60 - (local(day.wake, this.cfg.tz).hour * 60 + local(day.wake, this.cfg.tz).minute)) * MIN);
      impulses.push({ at: midnight + (1 + chance(this.cfg.slug, day.key, "ny") * 5) * MIN, about: "Наступил Новый год, хочется поздравить его одним из первых" });
    }
    return { ...day, impulses: impulses.filter(i => i.at > this.now()).sort((a, b) => a.at - b.at) };
  }

  heart(): Heart {
    return cool(this.store.get<Heart>("heart") ?? newHeart(this.cfg.stage, this.now()), this.now());
  }

  setStage(id: StageId): void {
    this.store.set("heart", newHeart(findStage(id).id, this.now()));
    this.note("heart", `Стадия: ${findStage(id).label}`);
    const day = this.day(this.now());
    this.saveDay(this.withImpulses(day));
    this.emit("change");
  }

  persona(): Persona {
    if (this.opts.persona) return this.opts.persona;
    return {
      about: readText(this.cfg.slug, "persona.md").trim() || this.cfg.personaNotes || `Обычная девушка, ${this.cfg.age} лет.`,
      speech: readText(this.cfg.slug, "speech.md").trim() || "Пишешь просто, как в обычной переписке.",
      bounds: readText(this.cfg.slug, "communication.md").trim()
    };
  }

  /** Пусть посмотрит в телефон прямо сейчас. */
  wake(): string {
    const chat = this.owner();
    const now = this.now();
    const asleep = blockAt(this.day(now), now).phone === "sleep";
    this.update(chat, { lookAt: now, openUntil: now + 10 * MIN, retryAt: undefined });
    this.note("see", asleep ? "Её разбудили" : "Взяла телефон");
    this.emit("change");
    return asleep ? "проснулась и взяла телефон" : "взяла телефон";
  }

  /** Стирает последние минуты из памяти и у собеседника в Telegram. */
  async forget(minutes: number): Promise<number> {
    const chat = this.owner();
    const since = this.now() - minutes * MIN;
    const gone = this.store.forgetSince(OWNER, since);
    for (const n of this.store.notes()) if (n.at >= since) this.store.deleteNote(n.id);
    const mine = gone.filter(m => m.who === "her" && m.tg).map(m => m.tg!);
    if (mine.length && chat.tgId) await this.channel?.remove(chat.tgId, mine).catch(() => {});
    this.note("info", `Забыла последние ${minutes} мин`);
    this.emit("change");
    return gone.length;
  }

  reset(): void {
    const chat = this.owner();
    this.store.wipeHistory();
    this.chats.clear();
    this.chats.set(OWNER, { id: OWNER, tgId: chat.tgId, name: chat.name });
    this.store.set(`chat:${OWNER}`, this.chats.get(OWNER));
    this.problem = undefined;
    this.days.clear();
    this.note("info", "Начали с чистого листа");
    this.emit("change");
  }

  status() {
    const now = this.now();
    const chat = this.owner();
    const day = this.day(now);
    const block = blockAt(day, now);
    const unseen = this.store.unseen(OWNER).filter(m => m.who === "him");
    const heart = this.heart();
    const inChat = this.busy.has(OWNER) || now < (chat.openUntil ?? 0);
    return {
      now, running: this.running, paused: this.paused, problem: this.problem, self: this.self,
      doing: inChat && block.phone === "sleep" ? "не спит, сидит в телефоне" : block.what,
      phone: block.phone, until: block.to, inChat, asleep: block.phone === "sleep" && !inChat,
      online: inChat || isOnline(this.cfg, day, now),
      unseen: unseen.length, lookAt: unseen.length ? Math.max(chat.lookAt ?? now, chat.retryAt ?? 0) : undefined,
      laterAt: chat.laterAt, laterWhy: chat.laterWhy,
      stage: { id: heart.stage, label: findStage(heart.stage).label, num: findStage(heart.stage).num, since: heart.stageAt },
      score: rounded(heart.score),
      hurt: heart.hurt, mood: now - heart.moodAt < 8 * HOUR ? heart.mood : "", words: heartWords(heart, true),
      day: { key: day.key, wake: day.wake, sleep: day.sleep, end: day.end, holiday: day.holiday, blocks: day.blocks, moments: day.moments.filter(m => m.at <= now) },
      why: this.explain(now),
      telegram: this.channel && {
        owner: chat.tgId ? chat.name ?? String(chat.tgId) : undefined,
        code: !this.cfg.ownerId && this.cfg.mode === "userbot" ? this.pairCode() : undefined,
        heard: !!chat.firstAt
      }
    };
  }

  /** Ответ на главный вопрос: почему она молчит. */
  explain(now = this.now()): string {
    if (!this.running) return this.problem ?? "Она выключена.";
    if (this.paused) return "Стоит на паузе.";
    if (this.problem) return this.problem;
    const chat = this.owner();
    const block = blockAt(this.day(now), now);
    const unseen = this.store.unseen(OWNER).filter(m => m.who === "him");
    const thinking = this.thinkingSince ? now - this.thinkingSince : 0;
    if (thinking > 20_000) return `Модель думает уже ${Math.round(thinking / 1000)} с. ${isSmall(this.cfg.llm) ? "На этом компьютере она медленная, модель поменьше ответит быстрее." : "Провайдер сегодня медленный."}`;
    if (this.busy.has(OWNER)) return "Читает и думает, что ответить.";
    if (unseen.length) {
      const look = chat.lookAt ?? now;
      return look - now < 90_000 ? "Сейчас откроет чат." : `Сейчас она ${block.what}. Возьмёт телефон примерно в ${clock(look, this.cfg.tz)}.`;
    }
    if (chat.laterAt) return `Вернётся к переписке примерно в ${clock(chat.laterAt, this.cfg.tz)}.`;
    if (now < (chat.openUntil ?? 0)) return "Она в чате.";
    return `Сейчас она ${block.what}.`;
  }

  // ---------------------------------------------------------------- мелочи

  private owner(): ChatState {
    return this.chats.get(OWNER)!;
  }

  private update(chat: ChatState, patch: Partial<ChatState>): void {
    Object.assign(chat, patch);
    this.store.set(`chat:${chat.id}`, chat);
    this.emit("change");
  }

  private showTyping(chat: ChatState): void {
    if (chat.id === OWNER) this.emit("typing", true);
    if (chat.tgId) void this.channel?.typing(chat.tgId).catch(() => {});
  }

  private speed(ms: number, max: number): number {
    return Math.min(ms, max) * { life: 1, quick: 0.55, instant: 0.12 }[this.cfg.pace];
  }

  keepMedia(m: Omit<Media, "file"> & { data?: Buffer }): Media {
    const { data, ...media } = m;
    if (!data || !media.mime?.startsWith("image/")) return media;
    const dir = path.join(profileDir(this.cfg.slug), "media");
    mkdirSync(dir, { recursive: true });
    const file = `${this.now()}-${Math.random().toString(36).slice(2, 7)}.${media.mime.split("/")[1]!.replace("jpeg", "jpg")}`;
    writeFileSync(path.join(dir, file), data);
    return { ...media, file };
  }

  private images(messages: Message[]): Image[] {
    return messages.filter(m => m.media?.file).slice(-3).flatMap(m => {
      const file = path.join(profileDir(this.cfg.slug), "media", m.media!.file!);
      return existsSync(file) ? [{ mime: m.media!.mime ?? "image/jpeg", base64: readFileSync(file).toString("base64") }] : [];
    });
  }

  /** Строчка в журнал от того, кто её запускает. */
  tell(text: string): void {
    this.note("info", text);
  }

  private note(kind: FeedItem["kind"], text: string): void {
    this.emit("feed", this.store.log(this.now(), kind, text));
  }

  private setProblem(text: string | undefined): void {
    if (this.problem === text) return;
    this.problem = text;
    if (text) this.note("problem", text);
    this.emit("change");
  }
}

export function messagePreview(m: Message): string {
  return `${mediaLabel(m)}${m.text}`.trim();
}

export function rounded(s: Score): Score {
  const r = Math.round;
  return { interest: r(s.interest), trust: r(s.trust), attraction: r(s.attraction), annoyance: r(s.annoyance), cringe: r(s.cringe) };
}

function same(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Две соседние буквы местами, как при быстром наборе. */
function typo(text: string): string | undefined {
  const words = [...text.matchAll(/\p{L}{5,}/gu)];
  const w = words[Math.floor(Math.random() * words.length)];
  if (!w) return undefined;
  const i = w.index + 1 + Math.floor(Math.random() * (w[0].length - 3));
  return text[i] === text[i + 1] ? undefined : text.slice(0, i) + text[i + 1] + text[i] + text.slice(i + 2);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
