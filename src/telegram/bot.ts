import http from "node:http";
import https from "node:https";
import { Bot, GrammyError, HttpError, type BotConfig, type Context } from "grammy";
import type { Message as TgMessage, ReactionTypeEmoji } from "grammy/types";
import { SocksProxyAgent } from "socks-proxy-agent";
import type { Channel, Incoming, Self } from "../channel.js";
import type { GirlConfig } from "../config.js";
import type { Media } from "../db.js";
import { NoLink } from "./proxy.js";

const MAX_IMAGE = 8 * 1024 * 1024;

export class BotChannel implements Channel {
  private bot: Bot;
  private stopped = false;
  private root: string;

  constructor(private cfg: GirlConfig) {
    const token = cfg.telegram.botToken;
    if (!token) throw new Error("Не указан токен бота. Его выдаёт @BotFather.");
    this.root = (cfg.telegram.botApi?.apiRoot || "https://api.telegram.org").replace(/\/+$/, "");
    this.bot = new Bot(token, { client: { apiRoot: this.root, baseFetchConfig: this.fetchConfig() } } as BotConfig<Context>);
  }

  private fetchConfig(): Record<string, unknown> {
    const p = this.cfg.telegram.proxy;
    if (!p) return {};
    if (p.MTProxy) throw new Error("Боту нужен SOCKS5-прокси: MTProto-прокси работает только с обычным аккаунтом.");
    const auth = p.username ? `${encodeURIComponent(p.username)}:${encodeURIComponent(p.password ?? "")}@` : "";
    return { agent: new SocksProxyAgent(`socks${p.socksType === 4 ? "4a" : "5h"}://${auth}${p.ip}:${p.port}`), compress: true };
  }

  async start(onEvent: (e: Incoming) => void, onProblem: (text: string | undefined) => void): Promise<Self> {
    const from = (u: { id: number; first_name: string; last_name?: string }) =>
      ({ id: u.id, name: [u.first_name, u.last_name].filter(Boolean).join(" ") });

    this.bot.on("message", async ctx => {
      const m = ctx.message;
      if (ctx.chat.type !== "private" || !ctx.from || ctx.from.is_bot) return;
      const text = m.text ?? m.caption ?? "";
      if (/^\/start\b/.test(text)) {
        // человек нажал кнопку, а не написал ей: пусть чат начнётся с его слов
        onEvent({ type: "typing", from: from(ctx.from) });
        return;
      }
      const media = await this.media(m);
      if (m.sticker?.emoji) onEvent({ type: "sticker-learned", from: from(ctx.from), emoji: m.sticker.emoji, fileId: m.sticker.file_id });
      if (!text && !media) return;
      onEvent({
        type: "message", from: from(ctx.from), tg: m.message_id, text, media,
        replyTg: m.reply_to_message?.message_id, forwardedFrom: forwardedFrom(m)
      });
    });
    this.bot.on("edited_message", ctx => {
      const m = ctx.editedMessage;
      if (ctx.chat.type === "private" && ctx.from) onEvent({ type: "edit", from: from(ctx.from), tg: m.message_id, text: m.text ?? m.caption ?? "" });
    });
    this.bot.on("message_reaction", ctx => {
      const r = ctx.messageReaction;
      if (r.chat.type !== "private" || !r.user) return;
      const emoji = r.new_reaction.find(x => x.type === "emoji") as ReactionTypeEmoji | undefined;
      onEvent({ type: "reaction", from: from(r.user), tg: r.message_id, emoji: emoji?.emoji });
    });
    this.bot.catch(e => onProblem(`Telegram: ${human(e.error)}`));

    try {
      await this.bot.init();
    } catch (e) {
      throw e instanceof HttpError ? new NoLink(human(e)) : new Error(human(e));
    }
    void this.poll(onProblem);
    return { id: this.bot.botInfo.id, username: this.bot.botInfo.username, name: this.bot.botInfo.first_name };
  }

  /** Связь может пропасть на час: поднимаемся сами, а не ждём, что человек заметит. */
  private async poll(onProblem: (text: string | undefined) => void): Promise<void> {
    for (let wait = 3000; !this.stopped; wait = Math.min(wait * 2, 60_000)) {
      try {
        await this.bot.start({
          allowed_updates: ["message", "edited_message", "message_reaction"],
          onStart: () => { wait = 3000; onProblem(undefined); }
        });
        return;
      } catch (e) {
        if (this.stopped) return;
        onProblem(human(e));
        await new Promise(r => setTimeout(r, wait));
      }
    }
  }

  private async media(m: TgMessage): Promise<(Omit<Media, "file"> & { data?: Buffer }) | undefined> {
    if (m.photo) {
      const best = m.photo.filter(p => (p.file_size ?? 0) < MAX_IMAGE).at(-1) ?? m.photo.at(-1)!;
      return { kind: "photo", mime: "image/jpeg", data: await this.download(best.file_id) };
    }
    if (m.sticker) {
      const id = m.sticker.is_animated || m.sticker.is_video ? m.sticker.thumbnail?.file_id : m.sticker.file_id;
      const data = id ? await this.download(id) : undefined;
      return { kind: "sticker", emoji: m.sticker.emoji, mime: data && imageMime(data), data };
    }
    if (m.voice || m.audio) return { kind: "voice" };
    if (m.video_note) return { kind: "video_note" };
    if (m.video || m.animation) return { kind: "video" };
    if (m.document) {
      const image = m.document.mime_type?.startsWith("image/") && (m.document.file_size ?? 0) < MAX_IMAGE;
      return image
        ? { kind: "photo", mime: m.document.mime_type, data: await this.download(m.document.file_id) }
        : { kind: "document" };
    }
    return undefined;
  }

  private async download(fileId: string): Promise<Buffer | undefined> {
    try {
      const f = await this.bot.api.getFile(fileId);
      return await get(`${this.root}/file/bot${this.cfg.telegram.botToken}/${f.file_path}`, this.fetchConfig().agent as SocksProxyAgent | undefined);
    } catch {
      return undefined;
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.bot.isRunning()) await this.bot.stop();
  }

  async send(chatId: number, text: string, replyTg?: number): Promise<number> {
    const m = await this.bot.api.sendMessage(chatId, text, replyTg ? { reply_parameters: { message_id: replyTg, allow_sending_without_reply: true } } : {});
    return m.message_id;
  }

  async typing(chatId: number): Promise<void> {
    await this.bot.api.sendChatAction(chatId, "typing");
  }

  async read(): Promise<void> { /* у ботов нет галочек о прочтении */ }

  async react(chatId: number, tg: number, emoji: string): Promise<void> {
    await this.bot.api.setMessageReaction(chatId, tg, [{ type: "emoji", emoji: emoji.replace(/\uFE0F/g, "") as ReactionTypeEmoji["emoji"] }]);
  }

  async edit(chatId: number, tg: number, text: string): Promise<void> {
    await this.bot.api.editMessageText(chatId, tg, text);
  }

  async remove(chatId: number, tg: number[]): Promise<void> {
    for (let i = 0; i < tg.length; i += 100) await this.bot.api.deleteMessages(chatId, tg.slice(i, i + 100));
  }

  async sticker(chatId: number, fileId: string): Promise<number> {
    return (await this.bot.api.sendSticker(chatId, fileId)).message_id;
  }
}

function get(url: string, agent?: SocksProxyAgent): Promise<Buffer | undefined> {
  return new Promise((done, fail) => {
    (url.startsWith("https:") ? https : http).get(url, { agent, timeout: 30_000 }, res => {
      const parts: Buffer[] = [];
      res.on("data", (d: Buffer) => parts.push(d));
      res.on("end", () => done(res.statusCode === 200 ? Buffer.concat(parts) : undefined));
      res.on("error", fail);
    }).on("error", fail).on("timeout", function (this: http.ClientRequest) { this.destroy(new Error("timeout")); });
  });
}

function forwardedFrom(m: TgMessage): string | undefined {
  const o = m.forward_origin;
  if (!o) return undefined;
  if (o.type === "user") return o.sender_user.first_name;
  if (o.type === "hidden_user") return o.sender_user_name;
  if (o.type === "channel") return o.chat.title;
  return "title" in o.sender_chat ? o.sender_chat.title : "кого-то";
}

export function imageMime(data: Buffer): string | undefined {
  if (data[0] === 0xff && data[1] === 0xd8) return "image/jpeg";
  if (data.subarray(1, 4).toString() === "PNG") return "image/png";
  if (data.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (data.subarray(0, 3).toString() === "GIF") return "image/gif";
  return undefined;
}

function human(e: unknown): string {
  if (e instanceof GrammyError) {
    if (e.error_code === 401 || e.error_code === 404) return "Telegram не принял токен. Скопируй его из @BotFather ещё раз.";
    if (e.error_code === 409) return "Этот бот уже запущен в другом месте. Останови вторую копию.";
    return `Telegram: ${e.description}`;
  }
  if (e instanceof HttpError) return "Нет связи с Telegram. Если он у тебя заблокирован, укажи прокси или свой адрес Bot API в окне подключения.";
  return e instanceof Error ? e.message : String(e);
}
