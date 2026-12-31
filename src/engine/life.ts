import type { GirlConfig } from "../config.js";
import { addDays, chance, DAY, dayOff, fromLocal, holiday, HOUR, local, MIN, weekdayOf } from "../time.js";

/** free: телефон в руке; glance: поглядывает; off: занята совсем; sleep: спит. */
export type Phone = "free" | "glance" | "off" | "sleep";

export interface Block {
  from: number;
  to: number;
  what: string;
  phone: Phone;
}

/** Мелочь, которая с ней случилась и которой можно поделиться. */
export interface Moment {
  at: number;
  what: string;
}

/** Её сутки: от пробуждения до следующего пробуждения. */
export interface Day {
  key: string;
  wake: number;
  sleep: number;
  end: number;
  blocks: Block[];
  moments: Moment[];
  holiday?: string;
  /** draft собран из расписания без модели, live дописан моделью. */
  source: "draft" | "live";
}

type LifeConfig = Pick<GirlConfig, "slug" | "tz" | "sleepFrom" | "sleepTo" | "busySchedule" | "nationality" | "nightWakeChance" | "pace" | "communication" | "ignoreTendency">;

/** К какому из её дней относится момент. Час ночи до сна это ещё "сегодня". */
export function dayKey(cfg: LifeConfig, at: number): string {
  const date = local(at, cfg.tz).date;
  return at >= wakeAt(cfg, date) ? date : addDays(date, -1);
}

function busyOn(cfg: LifeConfig, date: string) {
  if (dayOff(date, cfg.nationality)) return [];
  const day = weekdayOf(date);
  return cfg.busySchedule.filter(s => !s.days || s.days.includes(day));
}

function wakeAt(cfg: LifeConfig, date: string): number {
  const base = fromLocal(date, cfg.sleepTo, 0, cfg.tz);
  const lazy = busyOn(cfg, date).length ? 0 : 50;
  const wake = base + (chance(cfg.slug, date, "wake") * 50 - 15 + lazy) * MIN;
  const firstBusy = Math.min(...busyOn(cfg, date).map(s => atClock(s.from, base - 2 * HOUR, cfg.tz)));
  return Math.round(Number.isFinite(firstBusy) && firstBusy > base - 2 * HOUR ? Math.min(wake, Math.max(firstBusy - 50 * MIN, base - 2 * HOUR)) : wake);
}

function sleepAt(cfg: LifeConfig, date: string): number {
  // сон 23→8 начинается тем же вечером, а 01→09 уже следующей датой
  const base = fromLocal(cfg.sleepFrom > cfg.sleepTo ? date : addDays(date, 1), cfg.sleepFrom, 0, cfg.tz);
  const party = date.endsWith("12-31") ? 4 * HOUR : 0;
  return Math.round(base + (chance(cfg.slug, date, "sleep") * 70 - 25) * MIN + party);
}

/** Первый момент не раньше after, когда на её часах hh:mm. */
function atClock(hhmm: string, after: number, tz: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  const date = local(after, tz).date;
  const same = fromLocal(date, h! % 24, m!, tz);
  return same >= after ? same : fromLocal(addDays(date, 1), h! % 24, m!, tz);
}

const IDLE = {
  morning: ["валяется в кровати с телефоном", "собирается, пьёт кофе", "завтракает и листает ленту"],
  day: ["дома, занимается своими делами", "вышла пройтись и за кофе", "разбирает накопившееся", "лежит с телефоном", "обедает"],
  evening: ["дома, смотрит сериал", "готовит ужин", "болтает с подругой", "лежит, листает рилсы", "отдыхает"],
  night: ["лежит в темноте с телефоном", "досматривает серию", "собирается спать, но залипла"],
  party: ["доедает салаты и отвечает на поздравления", "смотрит «Голубой огонёк» вполглаза", "сидит с мандаринами и телефоном", "разбирает подарки"]
};

/** Новогодний вечер у всех одинаковый и ни на какой другой не похож. */
function partyBlocks(key: string, tz: string): Block[] {
  const next = addDays(key, 1);
  return [
    { from: fromLocal(key, 16, 30, tz), to: fromLocal(key, 19, 40, tz), what: "режет салаты и наряжается", phone: "free" },
    { from: fromLocal(key, 21, 30, tz), to: fromLocal(key, 23, 45, tz), what: "сидит за новогодним столом", phone: "glance" },
    { from: fromLocal(key, 23, 45, tz), to: fromLocal(next, 0, 15, tz), what: "встречает Новый год, чокается и кричит", phone: "glance" }
  ];
}

/** День без единого запроса к модели: по расписанию, сну и зерну. Всегда есть, всегда сходится. */
export function draftDay(cfg: LifeConfig, key: string): Day {
  const wake = wakeAt(cfg, key);
  const end = wakeAt(cfg, addDays(key, 1));
  const sleep = Math.min(Math.max(sleepAt(cfg, key), wake + 8 * HOUR), end - 3 * HOUR);
  const busy = busyOn(cfg, key)
    .map(s => {
      const from = atClock(s.from, wake, cfg.tz);
      return { from, to: atClock(s.to, from + 1, cfg.tz), what: s.label, phone: "glance" as Phone };
    })
    .filter(b => b.from < sleep)
    .map(b => ({ ...b, to: Math.min(b.to, sleep) }));
  if (key.endsWith("12-31")) busy.push(...partyBlocks(key, cfg.tz));
  return finishDay(cfg, { key, wake, sleep, end, blocks: busy, moments: [], holiday: holiday(key, cfg.nationality), source: "draft" });
}

/** Убирает наложения, закрывает дыры и приклеивает ночь. */
function finishDay(cfg: LifeConfig, day: Day): Day {
  const out: Block[] = [];
  let at = day.wake;
  const midnight = day.key.endsWith("12-31") ? fromLocal(addDays(day.key, 1), 0, 0, cfg.tz) : Infinity;
  const idle = (from: number, to: number) => {
    for (let t = from; to - t > 5 * MIN;) {
      const next = Math.min(to, t + (70 + chance(cfg.slug, day.key, t, "len") * 80) * MIN);
      const h = local(t, cfg.tz).hour;
      const pool = t - day.wake < 90 * MIN ? IDLE.morning : day.sleep - t < 100 * MIN ? IDLE.night : t >= midnight ? IDLE.party : h >= 17 || h < 4 ? IDLE.evening : IDLE.day;
      const stop = to - next < 25 * MIN ? to : next;
      out.push({ from: t, to: stop, what: pool[Math.floor(chance(cfg.slug, day.key, t) * pool.length)]!, phone: "free" });
      t = stop;
    }
  };
  for (const b of [...day.blocks].sort((a, c) => a.from - c.from)) {
    const from = Math.max(b.from, at);
    const to = Math.min(b.to, day.sleep);
    if (to - from < 5 * MIN) continue;
    idle(at, from);
    if (out.length && out.at(-1)!.to < from) out.at(-1)!.to = from;
    out.push({ ...b, from, to });
    at = to;
  }
  idle(at, day.sleep);
  if (out.length) out.at(-1)!.to = day.sleep;
  out.push({ from: day.sleep, to: day.end, what: "спит", phone: "sleep" });
  return { ...day, blocks: out };
}

export function planPrompt(cfg: GirlConfig, draft: Day, about: string, yesterday: string): { system: string; user: string } {
  const fmt = (at: number) => { const l = local(at, cfg.tz); return `${String(l.hour).padStart(2, "0")}:${String(l.minute).padStart(2, "0")}`; };
  const busy = draft.blocks.filter(b => b.phone === "glance").map(b => `${fmt(b.from)}-${fmt(b.to)} ${b.what}`);
  return {
    system: `Ты придумываешь один обычный день живого человека. Без драмы и без рекламы: быт, дорога, еда, учёба или работа, лень, мелкие неурядицы. Каждый день чем-то отличается от вчерашнего.

Формат, строго построчно, без пояснений:
HH:MM-HH:MM | free | что делает
HH:MM-HH:MM | glance | что делает
HH:MM-HH:MM | off | что делает
* HH:MM | мелочь, которая случилась

free: телефон в руке. glance: поглядывает урывками. off: совсем не до телефона (зал, душ, экзамен, кино).
6-10 строк дня подряд от подъёма до сна и 3-4 строки со звёздочкой. Что делает: до 8 слов, в третьем лице настоящего времени, без имени. Мелочи: конкретные, как из её личного чата с подругой, до 15 слов, от первого лица.`,
    user: `Кто она:
${about.slice(0, 2500)}

День: ${weekdayRu(draft.key)}, ${draft.key}.${draft.holiday ? ` Повод: ${draft.holiday}.` : ""}
Встаёт в ${fmt(draft.wake)}, ложится в ${fmt(draft.sleep)}.
${busy.length ? `Обязательно по расписанию, время не менять:\n${busy.join("\n")}` : "Обязательных дел сегодня нет."}
${yesterday ? `Вчера было: ${yesterday}` : ""}`
  };
}

function weekdayRu(date: string): string {
  return new Intl.DateTimeFormat("ru-RU", { weekday: "long", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

/** Модель могла ошибиться в чём угодно: берём что разобралось, остальное закрывает черновик. */
export function parsePlan(cfg: LifeConfig, draft: Day, text: string): Day {
  const blocks: Block[] = [];
  const moments: Moment[] = [];
  for (const line of text.split("\n")) {
    const b = line.match(/(\d{1,2}:[0-5]\d)\s*[-–—]\s*(\d{1,2}:[0-5]\d)\s*\|\s*(free|glance|off)\s*\|\s*(.+)/i);
    if (b) {
      const from = atClock(b[1]!, draft.wake - 30 * MIN, cfg.tz);
      const to = atClock(b[2]!, from + 1, cfg.tz);
      if (from < draft.sleep && to - from < 14 * HOUR) {
        blocks.push({ from, to, phone: b[3]!.toLowerCase() as Phone, what: b[4]!.trim().replace(/\.$/, "") });
      }
      continue;
    }
    const m = line.match(/^\s*[*•-]\s*(\d{1,2}:[0-5]\d)\s*\|\s*(.+)/);
    if (m) {
      const at = atClock(m[1]!, draft.wake, cfg.tz);
      if (at < draft.sleep) moments.push({ at, what: m[2]!.trim() });
    }
  }
  if (blocks.length < 3) return draft;
  // пары и работу модель иногда забывает: возвращаем их на место
  const overlap = (a: Block, b: Block) => Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from));
  const lost = draft.blocks.filter(d => (d.phone === "glance" || d.phone === "off")
    && blocks.reduce((sum, b) => sum + (b.phone === "free" ? 0 : overlap(b, d)), 0) < (d.to - d.from) / 2);
  const kept = blocks.filter(b => !lost.some(d => overlap(b, d) > (b.to - b.from) / 2));
  return finishDay(cfg, { ...draft, blocks: [...kept, ...lost], moments: moments.sort((a, b) => a.at - b.at), source: "live" });
}

export function blockAt(day: Day, at: number): Block {
  return day.blocks.find(b => at >= b.from && at < b.to) ?? day.blocks.at(at < day.wake ? 0 : -1)!;
}

const SLOT = 4 * MIN;
const OPENS: Record<Phone, Record<GirlConfig["communication"]["notifications"], number>> = {
  free: { muted: 0.14, normal: 0.26, priority: 0.42 },
  glance: { muted: 0.03, normal: 0.07, priority: 0.12 },
  off: { muted: 0, normal: 0, priority: 0 },
  sleep: { muted: 0, normal: 0, priority: 0 }
};

/** Берёт ли она телефон в этот четырёхминутный отрезок. Один бросок и на "онлайн", и на "заметила его". */
function opens(cfg: LifeConfig, slot: number, phone: Phone, attention: number): boolean {
  return chance(cfg.slug, "slot", slot) < OPENS[phone][cfg.communication.notifications] * attention;
}

export function isOnline(cfg: LifeConfig, day: Day, at: number): boolean {
  const slot = Math.floor(at / SLOT);
  const start = slot * SLOT + chance(cfg.slug, "offset", slot) * 2 * MIN;
  return opens(cfg, slot, blockAt(day, at).phone, 1) && at >= start && at < start + (40 + chance(cfg.slug, "stay", slot) * 80) * 1000;
}

/** Когда она в следующий раз возьмёт телефон и заметит его сообщение. */
export function nextLook(cfg: LifeConfig, dayOf: (at: number) => Day, now: number, stageAttention: number): number {
  if (cfg.pace === "instant") return now + 1500;
  const attention = stageAttention * (1.25 - cfg.ignoreTendency / 140);
  if (cfg.pace === "quick") {
    const b = blockAt(dayOf(now), now);
    return b.phone === "sleep" ? b.to + 5 * MIN : now + (8 + chance(cfg.slug, now) * (b.phone === "off" ? 240 : 60)) * 1000;
  }
  for (let slot = Math.floor(now / SLOT); slot * SLOT < now + 3 * DAY; slot++) {
    const at = Math.max(now + 4000, slot * SLOT + chance(cfg.slug, "offset", slot) * 2 * MIN);
    const day = dayOf(at);
    const block = blockAt(day, at);
    if (block.phone === "sleep") {
      // иногда просыпается среди ночи и смотрит в телефон
      const night = block.from + (block.to - block.from) * (0.2 + 0.6 * chance(cfg.slug, day.key, "night-at"));
      if (chance(cfg.slug, day.key, "night") < cfg.nightWakeChance && night > now) return Math.round(night);
      slot = Math.floor(block.to / SLOT);
      continue;
    }
    // после пробуждения и после занятий телефон берут почти сразу
    const justFreed = block.phone === "free" && at - block.from < 12 * MIN && previousBusy(day, block);
    if (opens(cfg, slot, block.phone, justFreed ? attention * 2.5 : attention)) return Math.round(at);
  }
  return now + 3 * DAY;
}

function previousBusy(day: Day, block: Block): boolean {
  const prev = day.blocks[day.blocks.indexOf(block) - 1];
  return !prev || prev.phone === "off" || prev.phone === "glance";
}
