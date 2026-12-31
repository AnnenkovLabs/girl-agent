import { WEEKDAYS, type Weekday } from "./config.js";

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export interface LocalTime {
  /** YYYY-MM-DD */
  date: string;
  hour: number;
  minute: number;
  weekday: Weekday;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

export function local(at: number, tz: string): LocalTime {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, hourCycle: "h23", weekday: "short",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
    });
    formatters.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(at).map(x => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    hour: Number(p.hour),
    minute: Number(p.minute),
    weekday: p.weekday!.toLowerCase().slice(0, 3) as Weekday
  };
}

/** Момент, когда в часовом поясе tz на часах date + hh:mm. */
export function fromLocal(date: string, hour: number, minute: number, tz: string): number {
  const wall = Date.parse(`${date}T${pad(hour)}:${pad(minute)}:00Z`);
  let at = wall;
  // два прохода нужны на границах перевода часов
  for (let i = 0; i < 2; i++) {
    const l = local(at, tz);
    at += wall - Date.parse(`${l.date}T${pad(l.hour)}:${pad(l.minute)}:00Z`);
  }
  return at;
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

export function weekdayOf(date: string): Weekday {
  return WEEKDAYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7]!;
}

export function clock(at: number, tz: string): string {
  const l = local(at, tz);
  return `${pad(l.hour)}:${pad(l.minute)}`;
}

const WEEKDAY_RU: Record<Weekday, string> = {
  mon: "понедельник", tue: "вторник", wed: "среда", thu: "четверг", fri: "пятница", sat: "суббота", sun: "воскресенье"
};
const MONTH_RU = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];

export function humanDate(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${WEEKDAY_RU[weekdayOf(date)]}, ${d} ${MONTH_RU[m! - 1]}`;
}

export function humanGap(ms: number): string {
  const min = Math.round(ms / MIN);
  if (min < 60) return `${Math.max(1, min)} мин`;
  const h = Math.round(min / 60);
  return h < 36 ? `${h} ч` : `${Math.round(h / 24)} дн`;
}

/** Одинаковый ключ всегда даёт одно и то же число: её день не меняется от перезапуска. */
export function chance(...key: (string | number)[]): number {
  let h = 0x811c9dc5;
  for (const c of key.join("|")) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

export function holiday(date: string, nationality: "RU" | "UA"): string | undefined {
  const days: Record<string, string> = {
    "12-31": "сегодня Новый год: ночью бой курантов, салат, все поздравляют друг друга",
    "01-01": "первое января: все сонные, доедают салаты",
    [nationality === "UA" ? "12-25" : "01-07"]: "Рождество",
    "02-14": "День святого Валентина",
    "03-08": "8 Марта",
    "04-01": "1 апреля, все разыгрывают друг друга",
    "10-31": "Хэллоуин"
  };
  return days[date.slice(5)];
}

/** Выходной по календарю: ни пар, ни работы, что бы ни стояло в расписании. */
export function dayOff(date: string, nationality: "RU" | "UA"): boolean {
  const d = date.slice(5);
  return d === "12-31" || d === "01-01" || (nationality === "UA" ? d === "12-25" : d > "01-01" && d <= "01-08");
}

export function pad(n: number): string {
  return String(n).padStart(2, "0");
}
