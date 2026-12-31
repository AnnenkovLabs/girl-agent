import type { Media } from "./db.js";

/** Всё, что может прийти снаружи. Telegram и окно в браузере говорят с движком одинаково. */
export type Incoming =
  | { type: "message"; from: Sender; tg?: number; text: string; media?: Omit<Media, "file"> & { data?: Buffer }; replyTg?: number; forwardedFrom?: string; at?: number }
  | { type: "edit"; from: Sender; tg: number; text: string }
  | { type: "delete"; tg: number[]; chatId?: number }
  | { type: "reaction"; from: Sender; tg: number; emoji?: string }
  | { type: "typing"; from: Sender }
  | { type: "sticker-learned"; from: Sender; emoji: string; fileId: string };

export interface Sender {
  id: number;
  name?: string;
}

export interface Self {
  id: number;
  username?: string;
  name?: string;
}

export interface Channel {
  start(onEvent: (e: Incoming) => void, onProblem: (text: string | undefined) => void): Promise<Self>;
  stop(): Promise<void>;
  send(chatId: number, text: string, replyTg?: number): Promise<number>;
  typing(chatId: number): Promise<void>;
  read(chatId: number, upToTg?: number): Promise<void>;
  react(chatId: number, tg: number, emoji: string): Promise<void>;
  edit(chatId: number, tg: number, text: string): Promise<void>;
  remove(chatId: number, tg: number[]): Promise<void>;
  /** Есть только у настоящего аккаунта: у ботов нет "был в сети" и чёрного списка. */
  online?(on: boolean): Promise<void>;
  block?(chatId: number): Promise<void>;
  sticker?(chatId: number, fileId: string): Promise<number>;
}
