import type { GirlConfig } from "../config.js";
import { findStage, type Score, type StageId } from "../presets.js";
import { chance, DAY, HOUR, local } from "../time.js";

export interface Hurt {
  level: 1 | 2 | 3;
  why: string;
  at: number;
}

export interface Heart {
  stage: StageId;
  stageAt: number;
  score: Score;
  hurt?: Hurt;
  mood: string;
  moodAt: number;
  /** Дни, в которые вы реально разговаривали на этой стадии. */
  days: string[];
  updated: number;
}

export type LoveEvent = "date" | "couple" | "breakup";

export interface HeartChange {
  feel?: Partial<Score>;
  mood?: string;
  hurt?: { level: number; why: string };
  forgive?: boolean;
  event?: LoveEvent;
}

export function newHeart(stage: StageId, now: number, score?: Score): Heart {
  return { stage, stageAt: now, score: { ...(score ?? findStage(stage).start) }, mood: "", moodAt: now, days: [], updated: now };
}

const KEYS: (keyof Score)[] = ["interest", "trust", "attraction", "annoyance", "cringe"];

/** Злость остывает за часы, неловкость за день, обида за время, которое зависит от её силы. */
export function cool(h: Heart, now: number): Heart {
  const dt = Math.max(0, now - h.updated);
  if (dt < 60_000) return h;
  const calm = findStage(h.stage).start.annoyance;
  const fade = (v: number, floor: number, half: number) => v <= floor ? v : floor + (v - floor) * 0.5 ** (dt / half);
  const hurt = h.hurt && now - h.hurt.at > [0, 8, 30, 96][h.hurt.level]! * HOUR ? undefined : h.hurt;
  return {
    ...h, hurt, updated: now,
    score: { ...h.score, annoyance: fade(h.score.annoyance, calm, 10 * HOUR), cringe: fade(h.score.cringe, 0, 22 * HOUR) }
  };
}

/** Применяет то, что почувствовала модель, и сама решает, изменилось ли что-то между вами. */
export function feel(h: Heart, change: HeartChange, now: number, tz: string): { heart: Heart; news?: string } {
  const next = cool(h, now);
  const score = { ...next.score };
  for (const k of KEYS) {
    const d = Math.max(-6, Math.min(6, Number(change.feel?.[k]) || 0));
    // чем ближе к краю, тем труднее сдвинуть
    const room = d > 0 ? (100 - score[k]) / 60 : score[k] / 40;
    score[k] = Math.max(0, Math.min(100, score[k] + d * Math.min(1, room)));
  }
  const day = local(now, tz).date;
  const heart: Heart = {
    ...next, score, updated: now,
    days: next.days.includes(day) ? next.days : [...next.days.slice(-400), day]
  };
  if (change.mood) { heart.mood = change.mood; heart.moodAt = now; }
  if (change.forgive) heart.hurt = undefined;
  else if (change.hurt) {
    const level = Math.max(heart.hurt?.level ?? 0, Math.min(3, Math.max(1, Math.round(change.hurt.level)))) as Hurt["level"];
    heart.hurt = { level, why: change.hurt.why, at: now };
    score.annoyance = Math.max(score.annoyance, level * 22);
  }
  const stage = nextStage(heart, change.event, now);
  if (stage === heart.stage) return { heart };
  return {
    heart: { ...heart, stage, stageAt: now, days: [], hurt: stage === "dumped" ? undefined : heart.hurt },
    news: `${findStage(h.stage).label} → ${findStage(stage).label}`
  };
}

function nextStage(h: Heart, event: LoveEvent | undefined, now: number): StageId {
  const { interest, trust, attraction, annoyance } = h.score;
  const age = now - h.stageAt;
  const together = h.stage === "dating-early" || h.stage === "dating-stable" || h.stage === "long-term";
  if (h.stage === "dumped") return h.stage;
  if (event === "breakup" && (together || h.stage === "first-date-done")) return "dumped";
  if (annoyance > 88 && interest < (together ? 25 : 15)) return "dumped";
  // свидание и "мы вместе" это события, счётчики их только разрешают
  if (event === "couple" && !together && attraction >= 50 && trust >= 35) return "dating-early";
  if (event === "date" && (h.stage === "convinced" || h.stage === "met-irl-got-tg" || h.stage === "tg-given-warming") && interest >= 35) return "first-date-done";
  if (h.hurt) return h.stage;
  switch (h.stage) {
    case "tg-given-cold":
      return interest >= 26 && annoyance < 40 ? "tg-given-warming" : h.stage;
    case "met-irl-got-tg":
    case "tg-given-warming":
      if (interest < 8) return "tg-given-cold";
      return interest >= 48 && trust >= 28 && h.days.length >= 3 ? "convinced" : h.stage;
    case "convinced":
      return interest < 22 ? "tg-given-warming" : h.stage;
    case "dating-early":
      return age > 21 * DAY && trust >= 72 && h.days.length >= 14 ? "dating-stable" : h.stage;
    case "dating-stable":
      return age > 300 * DAY && trust >= 80 ? "long-term" : h.stage;
    default:
      return h.stage;
  }
}

/** Слова вместо цифр: на "доверие 34" модель не знает, как реагировать. Ей пишем про неё саму, человеку в интерфейсе про него. */
export function heartWords(h: Heart, forHim = false): string {
  const { interest, trust, attraction, annoyance, cringe } = h.score;
  const at = (v: number, words: [number, string, string][]) => words.find(([max]) => v <= max)![forHim ? 2 : 1];
  const lines = [
    at(interest, [[12, "Он тебе почти неинтересен.", "Ты ей почти неинтересен."], [30, "Лёгкое любопытство, не больше.", "Лёгкое любопытство, не больше."], [55, "Тебе с ним интересно.", "Ей с тобой интересно."],
      [78, "Тебе с ним очень хорошо.", "Ей с тобой очень хорошо."], [100, "Ты думаешь о нём постоянно.", "Она думает о тебе постоянно."]]),
    at(trust, [[15, "Личное ему не рассказываешь.", "Личное пока не рассказывает."], [40, "Немного доверяешь, но проверяешь.", "Немного доверяет, но проверяет."],
      [70, "Доверяешь, можешь пожаловаться и открыться.", "Доверяет, может пожаловаться и открыться."], [100, "Доверяешь ему как себе.", "Доверяет тебе как себе."]]),
    at(attraction, [[15, "Как парень он тебя пока не цепляет.", "Романтики пока ноль."], [40, "Есть в нём что-то.", "Что-то её в тебе цепляет."], [70, "Он тебе нравится.", "Ты ей нравишься."], [100, "Тебя к нему сильно тянет.", "Её к тебе сильно тянет."]])
  ];
  if (annoyance > 25) lines.push(at(annoyance, [[50, "Он тебя сейчас подбешивает.", "Сейчас ты её подбешиваешь."], [75, "Ты на него злишься.", "Она на тебя злится."], [100, "Видеть его не хочешь.", "Видеть тебя не хочет."]]));
  if (cringe > 30) lines.push(forHim ? "Недавно ей было за тебя неловко." : cringe > 60 ? "От его последних сообщений тебе стыдно за него." : "Он недавно сморозил что-то неловкое, ты помнишь.");
  if (h.hurt) lines.push(forHim ? `Обижена${h.hurt.level > 1 ? " всерьёз" : ""}: ${h.hurt.why}. Само это не пройдёт, поговори с ней.` : `Ты обижена${h.hurt.level > 1 ? " всерьёз" : ""}: ${h.hurt.why}. Само не прошло, пока он не понял, что не так.`);
  return lines.join(" ");
}

/** Самочувствие на сегодня: свой цикл и своя энергия, одинаковые весь день. */
export function body(cfg: Pick<GirlConfig, "slug">, day: string): string {
  const length = 26 + Math.floor(chance(cfg.slug, "cycle") * 5);
  const n = (Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY) + Math.floor(chance(cfg.slug, "phase") * length)) % length;
  const energy = chance(cfg.slug, day, "energy");
  const tired = energy < 0.25 ? "Не выспалась." : energy > 0.8 ? "Сил много." : "";
  const phase = n < 4 ? "Месячные, тянет живот, хочется чтобы не трогали."
    : n > length - 5 ? "ПМС: всё чуть раздражает, легче обидеться и расплакаться."
      : n >= 11 && n <= 15 ? "Чувствуешь себя красивой, тянет флиртовать."
        : "";
  return [tired, phase].filter(Boolean).join(" ") || "Обычное самочувствие.";
}
