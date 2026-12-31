import { mkdirSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

export interface Media {
  kind: "photo" | "video" | "voice" | "video_note" | "sticker" | "document";
  emoji?: string;
  mime?: string;
  /** Имя файла в media/, если картинку удалось скачать. */
  file?: string;
}

export interface Message {
  id: number;
  chat: string;
  who: "him" | "her" | "event";
  text: string;
  at: number;
  tg?: number;
  seen: boolean;
  media?: Media;
  /** id нашего сообщения, на которое это ответ. */
  replyTo?: number;
  /** Реакция собеседника на это сообщение. */
  reaction?: string;
}

export interface Note {
  id: number;
  about: "him" | "me" | "us";
  text: string;
  at: number;
}

export interface Plan {
  id: number;
  at: number;
  what: string;
}

export interface DiaryEntry {
  day: string;
  text: string;
}

export interface FeedItem {
  id: number;
  at: number;
  kind: "see" | "skip" | "send" | "plan" | "heart" | "life" | "problem" | "info" | "llm";
  text: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY, chat TEXT NOT NULL, who TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL,
  tg INTEGER, seen INTEGER NOT NULL DEFAULT 0, media TEXT, reply_to INTEGER, reaction TEXT);
CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat, id);
CREATE INDEX IF NOT EXISTS messages_tg ON messages(chat, tg);
CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, about TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_index USING fts5(stems);
CREATE TABLE IF NOT EXISTS diary(day TEXT PRIMARY KEY, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS plans(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, what TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS days(key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS feed(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL);
`;

/** Вся живая память одной девушки в одном файле girl.db. */
export class Store {
  private db: DatabaseSync;

  constructor(dir: string) {
    if (dir !== ":memory:") mkdirSync(dir, { recursive: true });
    this.db = openSqlite(dir === ":memory:" ? dir : path.join(dir, "girl.db"));
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=3000;");
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private all(sql: string, ...args: any[]): any[] {
    return this.db.prepare(sql).all(...args);
  }

  private run(sql: string, ...args: any[]): number {
    return Number(this.db.prepare(sql).run(...args).lastInsertRowid);
  }

  // ---- переписка

  addMessage(m: Omit<Message, "id">): Message {
    const id = this.run("INSERT INTO messages(chat,who,text,at,tg,seen,media,reply_to) VALUES(?,?,?,?,?,?,?,?)",
      m.chat, m.who, m.text, m.at, m.tg ?? null, m.seen ? 1 : 0, m.media ? JSON.stringify(m.media) : null, m.replyTo ?? null);
    return { ...m, id };
  }

  messages(chat: string, limit = 60, beforeId = Number.MAX_SAFE_INTEGER): Message[] {
    return this.all("SELECT * FROM messages WHERE chat=? AND id<? ORDER BY id DESC LIMIT ?", chat, beforeId, limit).map(toMessage).reverse();
  }

  messagesSince(chat: string, at: number): Message[] {
    return this.all("SELECT * FROM messages WHERE chat=? AND at>=? ORDER BY id", chat, at).map(toMessage);
  }

  unseen(chat: string): Message[] {
    return this.all("SELECT * FROM messages WHERE chat=? AND seen=0 AND who!='her' ORDER BY id", chat).map(toMessage);
  }

  markSeen(chat: string, upToId: number): void {
    this.run("UPDATE messages SET seen=1 WHERE chat=? AND id<=?", chat, upToId);
  }

  byTg(chat: string, tg: number): Message | undefined {
    const row = this.all("SELECT * FROM messages WHERE chat=? AND tg=? ORDER BY id DESC LIMIT 1", chat, tg)[0];
    return row && toMessage(row);
  }

  byId(id: number): Message | undefined {
    const row = this.all("SELECT * FROM messages WHERE id=?", id)[0];
    return row && toMessage(row);
  }

  setText(id: number, text: string): void {
    this.run("UPDATE messages SET text=? WHERE id=?", text, id);
  }

  setReaction(id: number, reaction: string | null): void {
    this.run("UPDATE messages SET reaction=? WHERE id=?", reaction, id);
  }

  /** Стирает последние минуты разговора и возвращает стёртое, чтобы убрать его и в Telegram. */
  forgetSince(chat: string, at: number): Message[] {
    const gone = this.messagesSince(chat, at);
    this.run("DELETE FROM messages WHERE chat=? AND at>=?", chat, at);
    return gone;
  }

  clearChat(chat: string): void {
    this.run("DELETE FROM messages WHERE chat=?", chat);
  }

  chats(): string[] {
    return this.all("SELECT DISTINCT chat FROM messages").map(r => r.chat);
  }

  lastAt(chat: string, who: "him" | "her"): number {
    return Number(this.all("SELECT max(at) AS at FROM messages WHERE chat=? AND who=?", chat, who)[0]?.at ?? 0);
  }

  // ---- память

  addNote(about: Note["about"], text: string, at: number): Note | undefined {
    const clean = text.replace(/\s+/g, " ").trim();
    if (clean.length < 4) return undefined;
    const words = new Set(stems(clean));
    // то же самое другими словами второй раз не записываем
    for (const n of this.notes()) {
      const other = new Set(stems(n.text));
      const common = [...words].filter(w => other.has(w)).length;
      if (n.about === about && common / Math.max(1, Math.min(words.size, other.size)) > 0.8 && Math.abs(words.size - other.size) <= 2) return undefined;
    }
    const id = this.run("INSERT INTO notes(about,text,at) VALUES(?,?,?)", about, clean, at);
    this.run("INSERT INTO notes_index(rowid,stems) VALUES(?,?)", id, [...words].join(" "));
    return { id, about, text: clean, at };
  }

  updateNote(id: number, text: string): void {
    this.run("UPDATE notes SET text=? WHERE id=?", text.trim(), id);
    this.run("UPDATE notes_index SET stems=? WHERE rowid=?", stems(text).join(" "), id);
  }

  deleteNote(id: number): void {
    this.run("DELETE FROM notes WHERE id=?", id);
    this.run("DELETE FROM notes_index WHERE rowid=?", id);
  }

  notes(about?: Note["about"]): Note[] {
    return about ? this.all("SELECT * FROM notes WHERE about=? ORDER BY id", about) as Note[] : this.all("SELECT * FROM notes ORDER BY id") as Note[];
  }

  /** Что всплывает в голове от этих слов. */
  recall(text: string, limit = 8): Note[] {
    const words = [...new Set(stems(text))].slice(0, 24);
    if (!words.length) return [];
    return this.all(
      "SELECT n.* FROM notes_index i JOIN notes n ON n.id=i.rowid WHERE notes_index MATCH ? ORDER BY bm25(notes_index) LIMIT ?",
      words.map(w => `"${w}"*`).join(" OR "), limit) as Note[];
  }

  writeDiary(day: string, text: string): void {
    this.run("INSERT INTO diary(day,text) VALUES(?,?) ON CONFLICT(day) DO UPDATE SET text=excluded.text", day, text.trim());
  }

  diary(limit = 100): DiaryEntry[] {
    return (this.all("SELECT * FROM diary ORDER BY day DESC LIMIT ?", limit) as DiaryEntry[]).reverse();
  }

  hasDiary(day: string): boolean {
    return this.all("SELECT 1 FROM diary WHERE day=?", day).length > 0;
  }

  // ---- планы, дни, состояние, журнал

  addPlan(at: number, what: string): Plan {
    return { id: this.run("INSERT INTO plans(at,what) VALUES(?,?)", at, what), at, what };
  }

  plans(): Plan[] {
    return this.all("SELECT * FROM plans ORDER BY at") as Plan[];
  }

  deletePlan(id: number): void {
    this.run("DELETE FROM plans WHERE id=?", id);
  }

  saveDay(key: string, day: unknown): void {
    this.run("INSERT INTO days(key,json) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json", key, JSON.stringify(day));
  }

  day<T>(key: string): T | undefined {
    const row = this.all("SELECT json FROM days WHERE key=?", key)[0];
    return row && JSON.parse(row.json);
  }

  get<T>(key: string): T | undefined {
    const row = this.all("SELECT v FROM kv WHERE k=?", key)[0];
    return row && JSON.parse(row.v);
  }

  set(key: string, value: unknown): void {
    if (value === undefined) this.run("DELETE FROM kv WHERE k=?", key);
    else this.run("INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", key, JSON.stringify(value));
  }

  log(at: number, kind: FeedItem["kind"], text: string): FeedItem {
    const id = this.run("INSERT INTO feed(at,kind,text) VALUES(?,?,?)", at, kind, text);
    if (id % 200 === 0) this.run("DELETE FROM feed WHERE id<?", id - 2000);
    return { id, at, kind, text };
  }

  feed(limit = 100): FeedItem[] {
    return (this.all("SELECT * FROM feed ORDER BY id DESC LIMIT ?", limit) as FeedItem[]).reverse();
  }

  /** Начать сначала: характер остаётся, общая история стирается. */
  wipeHistory(): void {
    this.transaction(() => {
      for (const t of ["messages", "notes", "notes_index", "diary", "plans", "kv", "feed"]) this.db.exec(`DELETE FROM ${t}`);
    });
  }
}

function toMessage(r: any): Message {
  return {
    id: r.id, chat: r.chat, who: r.who, text: r.text, at: r.at,
    tg: r.tg ?? undefined, seen: !!r.seen, media: r.media ? JSON.parse(r.media) : undefined,
    replyTo: r.reply_to ?? undefined, reaction: r.reaction ?? undefined
  };
}

const STOP = new Set("это как что она они его ему мне меня тебя тебе был была было были для при про под над без уже ещё еще или если когда тоже только очень просто там тут так вот все всё есть нет the and you for with that this".split(" "));

/** Грубая основа слова: «собаку», «собакой» и «собака» находят друг друга. Для личной памяти этого хватает. */
export function stems(text: string): string[] {
  return (text.toLowerCase().replace(/ё/g, "е").match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(w => w.length > 2 && !STOP.has(w))
    .map(w => {
      const cut = w.replace(/(иями|ями|ами|ого|его|ому|ему|ыми|ими|ешь|ишь|ает|яет|ают|яют|ила|ала|ить|ать|ять|еть|ой|ей|ом|ем|ам|ям|ах|ях|ую|юю|ая|яя|ое|ее|ые|ие|ый|ий|ов|ев|ет|ит|ут|ют|ат|ят|ла|ли|ло|ть|а|я|о|е|у|ю|ы|и|ь|s)$/u, "");
      return cut.length >= 3 ? cut : w;
    });
}

function openSqlite(file: string): DatabaseSync {
  const emit = process.emitWarning;
  // node:sqlite в Node 22 печатает ExperimentalWarning в терминал человека
  process.emitWarning = ((w: any, ...rest: any[]) => String(w?.message ?? w).includes("SQLite") ? undefined : (emit as any).call(process, w, ...rest)) as typeof emit;
  try {
    const sqlite = process.getBuiltinModule("node:sqlite");
    return new sqlite.DatabaseSync(file);
  } finally {
    process.emitWarning = emit;
  }
}
