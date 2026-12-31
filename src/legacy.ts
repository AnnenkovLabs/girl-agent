import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { MIN_AGE, profileDir, readText, writeText, type GirlConfig } from "./config.js";
import type { Store } from "./db.js";
import { newHeart } from "./engine/heart.js";
import { findStage, type Score } from "./presets.js";

const OWNER = "owner";

/** Переносит переписку, память и отношения из файлов 0.x. Сами файлы остаются как были. */
export function importLegacy(cfg: GirlConfig, store: Store): { messages: number; notes: number; days: number } | undefined {
  const dir = profileDir(cfg.slug);
  if (store.get("imported") || !["relationship.md", "log", "memory"].some(f => existsSync(path.join(dir, f)))) return undefined;
  const count = { messages: 0, notes: 0, days: 0 };
  const now = Date.now();
  const rawAge = Number(JSON.parse(readFileSync(path.join(dir, "config.json"), "utf8")).age);

  store.transaction(() => {
    const rel = readText(cfg.slug, "relationship.md");
    const stage = findStage(rel.match(/^stage:\s*(.+)$/m)?.[1]?.trim() ?? cfg.stage);
    store.set("heart", newHeart(stage.id, now, oldScore(rel, stage.start)));

    let last = 0;
    for (const file of list(dir, "log")) {
      let at = Date.parse(`${file.slice(0, 10)}T09:00:00Z`);
      for (const turn of parseLog(readFileSync(path.join(dir, "log", file), "utf8"), cfg.ownerId)) {
        at = Math.max(turn.at ?? at + 5000, last + 1);
        last = at;
        store.addMessage({ chat: turn.chat ? `tg:${turn.chat}` : OWNER, who: turn.who, text: turn.text, at, seen: true });
        count.messages++;
      }
    }
    for (const file of list(dir, "memory/daily")) {
      const text = clean(readText(cfg.slug, `memory/daily/${file}`)).replace(/^#.*$/gm, "").trim();
      if (text) { store.writeDiary(file.slice(0, 10), text.slice(0, 900)); count.days++; }
    }
    for (const name of ["memory/long-term.md", "memory/facts.md"]) {
      for (const line of clean(readText(cfg.slug, name)).split("\n")) {
        const fact = line.replace(/^\s*[-*•]\s*/, "").replace(/^\[?\d{4}-\d\d-\d\d[^\]:]*\]?:?\s*/, "").trim();
        if (/^\s*[-*•]/.test(line) && fact.length > 8 && !/^\(?пуст|^нет данных/i.test(fact) && store.addNote("him", fact.slice(0, 240), now)) count.notes++;
      }
    }
    if (cfg.ownerId) store.set(`chat:${OWNER}`, { id: OWNER, tgId: cfg.ownerId, firstAt: store.messages(OWNER, 1).length ? 1 : undefined });
    store.set("dreamedAt", now);
    store.set("imported", now);
  });

  // раньше возраст можно было поставить любой, а характер писался под него
  if (rawAge < MIN_AGE) {
    writeText(cfg.slug, "persona.old.md", readText(cfg.slug, "persona.md"));
    writeText(cfg.slug, "persona.md", `${cfg.name}, ${cfg.age} лет, взрослая самостоятельная девушка. Снимает квартиру, учится в университете и подрабатывает. Остальное о себе расскажет сама.`);
    cfg.busySchedule = [];
  }
  return count;
}

function list(dir: string, sub: string): string[] {
  const full = path.join(dir, sub);
  return existsSync(full) ? readdirSync(full).filter(f => /^\d{4}-\d\d-\d\d\.md$/.test(f)).sort() : [];
}

function clean(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, "");
}

function oldScore(rel: string, fallback: Score): Score {
  try {
    const old = JSON.parse(rel.match(/<!--score:(.+?)-->/)![1]!) as Partial<Score>;
    const n = (k: keyof Score) => Math.max(0, Math.min(100, Math.round(Number(old[k]) || 0)));
    const score = { interest: n("interest"), trust: n("trust"), attraction: n("attraction"), annoyance: n("annoyance"), cringe: n("cringe") };
    // нули в старых профилях означали "ещё не считали"
    return Object.values(score).every(v => v === 0) ? { ...fallback } : score;
  } catch {
    return { ...fallback };
  }
}

export interface OldTurn {
  who: "him" | "her";
  text: string;
  at?: number;
  /** Чат постороннего, если это не владелец. */
  chat?: number;
}

export function parseLog(raw: string, ownerId?: number): OldTurn[] {
  const turns: OldTurn[] = [];
  let open: OldTurn | undefined;
  for (const line of raw.split("\n")) {
    const from = Number(line.match(/<!--from:(\d+)-->/)?.[1]) || undefined;
    const text = clean(line).trimEnd();
    const him = text.match(/^\[(\d{4}-\d\d-\d\dT[\d:.]+Z)\]\s*(он|другой)\((\d+)\):\s*(.*)$/);
    const her = text.match(/^\s*->\s*она[^:]*:\s*(.*)$/);
    if (him) open = { who: "him", text: him[4]!, at: Date.parse(him[1]!), chat: him[2] === "другой" || (ownerId && Number(him[3]) !== ownerId) ? Number(him[3]) : undefined };
    else if (her) open = { who: "her", text: her[1]!, chat: from && ownerId && from !== ownerId ? from : undefined };
    else if (!text.trim() || /^\s*(->|~|\[)/.test(text)) { open = undefined; continue; }
    else if (open) { open.text += `\n${text}`; continue; }
    else continue;
    turns.push(open);
  }
  return turns.map(t => ({ ...t, text: t.text.trim() })).filter(t => t.text);
}
