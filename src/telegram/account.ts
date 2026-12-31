import { Api, TelegramClient } from "telegram";
import { NewMessage, Raw, type NewMessageEvent } from "telegram/events/index.js";
import { EditedMessage, type EditedMessageEvent } from "telegram/events/EditedMessage.js";
import { LogLevel } from "telegram/extensions/Logger.js";
import type { ProxyInterface } from "telegram/network/connection/TCPMTProxy.js";
import { RPCError } from "telegram/errors/index.js";
import { computeCheck } from "telegram/Password.js";
import { StringSession } from "telegram/sessions/index.js";
import type { Channel, Incoming, Self, Sender } from "../channel.js";
import type { GirlConfig } from "../config.js";
import type { Media } from "../db.js";
import { imageMime } from "./bot.js";
import { findLocalProxy, NoLink } from "./proxy.js";

type TgConfig = GirlConfig["telegram"];

/** Настоящий аккаунт Telegram через MTProto. */
export class AccountChannel implements Channel {
  private client!: TelegramClient;
  private tg: TgConfig;
  private peers = new Map<number, Api.TypeInputPeer>();
  private me = 0;
  private watchdog?: NodeJS.Timeout;

  constructor(cfg: GirlConfig) {
    if (!cfg.telegram.sessionString) throw new Error("Аккаунт не подключён. На вкладке «День» нажми «Изменить» рядом со словом «Связь» и войди заново.");
    this.tg = cfg.telegram;
  }

  async start(onEvent: (e: Incoming) => void, onProblem: (text: string | undefined) => void): Promise<Self> {
    let me: Api.User;
    try {
      this.client = await connectAny(this.tg, this.tg.sessionString!);
      me = await within(this.client.getMe(), 20_000) as Api.User;
    } catch (e) {
      await this.client?.destroy().catch(() => {});
      throw e instanceof NoLink ? e : new Error(humanTg(e));
    }
    this.me = Number(me.id);

    this.client.addEventHandler(async (event: NewMessageEvent) => {
      const m = event.message;
      if (m.out || !(m.peerId instanceof Api.PeerUser)) return;
      const from = await this.sender(m);
      if (!from) return;
      const media = await this.media(m);
      if (media?.kind === "sticker" && media.emoji && m.document) {
        onEvent({ type: "sticker-learned", from, emoji: media.emoji, fileId: packSticker(m.document) });
      }
      if (!m.message && !media) return;
      onEvent({
        type: "message", from, tg: m.id, text: m.message ?? "", media,
        replyTg: m.replyToMsgId, forwardedFrom: m.fwdFrom ? m.fwdFrom.fromName ?? "кого-то" : undefined
      });
    }, new NewMessage({ incoming: true }));

    this.client.addEventHandler(async (event: EditedMessageEvent) => {
      const m = event.message;
      if (m.out || !(m.peerId instanceof Api.PeerUser)) return;
      const from = await this.sender(m);
      if (from) onEvent({ type: "edit", from, tg: m.id, text: m.message ?? "" });
    }, new EditedMessage({ incoming: true }));

    this.client.addEventHandler((u: Api.TypeUpdate) => {
      if (u instanceof Api.UpdateDeleteMessages) onEvent({ type: "delete", tg: u.messages });
      else if (u instanceof Api.UpdateUserTyping && u.action instanceof Api.SendMessageTypingAction) onEvent({ type: "typing", from: { id: Number(u.userId) } });
      else if (u instanceof Api.UpdateMessageReactions && u.peer instanceof Api.PeerUser) {
        const theirs = u.reactions.recentReactions?.filter(r => r.peerId instanceof Api.PeerUser && Number(r.peerId.userId) !== this.me).at(-1);
        onEvent({ type: "reaction", from: { id: Number(u.peer.userId) }, tg: u.msgId, emoji: theirs?.reaction instanceof Api.ReactionEmoji ? theirs.reaction.emoticon : undefined });
      }
    }, new Raw({}));

    // GramJS иногда теряет соединение молча: раз в минуту проверяем, что нас слышат
    let failed = 0;
    this.watchdog = setInterval(async () => {
      try {
        await within(this.client.invoke(new Api.updates.GetState()), 20_000);
        if (failed) onProblem(undefined);
        failed = 0;
      } catch (e) {
        if (++failed < 2) return;
        onProblem(humanTg(e));
        await this.client.disconnect().catch(() => {});
        await within(this.client.connect(), 40_000).catch(() => {});
      }
    }, 60_000);
    return { id: this.me, username: me.username ?? undefined, name: [me.firstName, me.lastName].filter(Boolean).join(" ") };
  }

  private async sender(m: Api.Message): Promise<Sender | undefined> {
    const id = Number((m.peerId as Api.PeerUser).userId);
    // 777000 это служебные сообщения Telegram с кодами входа, их ей видеть нельзя
    if (id === 777000 || id === this.me) return undefined;
    const input = await m.getInputChat().catch(() => undefined);
    if (input) this.peers.set(id, input as unknown as Api.TypeInputPeer);
    const user = await m.getSender().catch(() => undefined);
    if (user instanceof Api.User) {
      if (user.bot) return undefined;
      return { id, name: [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username || undefined };
    }
    return { id };
  }

  private async peer(id: number): Promise<Api.TypeInputPeer> {
    const known = this.peers.get(id);
    if (known) return known;
    let peer: Api.TypeInputPeer;
    try {
      peer = await this.client.getInputEntity(id);
    } catch {
      // после перезапуска GramJS не помнит собеседников, пока не увидит список чатов
      await this.client.getDialogs({ limit: 100 });
      peer = await this.client.getInputEntity(id);
    }
    this.peers.set(id, peer);
    return peer;
  }

  private async media(m: Api.Message): Promise<(Omit<Media, "file"> & { data?: Buffer }) | undefined> {
    if (m.photo) return { kind: "photo", mime: "image/jpeg", data: await this.download(m) };
    if (m.sticker) {
      const emoji = m.sticker.attributes.find((a): a is Api.DocumentAttributeSticker => a instanceof Api.DocumentAttributeSticker)?.alt;
      const data = m.sticker.mimeType === "image/webp" ? await this.download(m) : undefined;
      return { kind: "sticker", emoji, data, mime: data && imageMime(data) };
    }
    if (m.voice || m.audio) return { kind: "voice" };
    if (m.videoNote) return { kind: "video_note" };
    if (m.video || m.gif) return { kind: "video" };
    if (m.document) {
      const image = m.document.mimeType.startsWith("image/") && Number(m.document.size) < 8 * 1024 * 1024;
      return image ? { kind: "photo", mime: m.document.mimeType, data: await this.download(m) } : { kind: "document" };
    }
    return undefined;
  }

  private async download(m: Api.Message): Promise<Buffer | undefined> {
    const data = await within(this.client.downloadMedia(m, {}), 60_000).catch(() => undefined);
    return Buffer.isBuffer(data) ? data : undefined;
  }

  async stop(): Promise<void> {
    clearInterval(this.watchdog);
    await this.client?.destroy();
  }

  async send(chatId: number, text: string, replyTg?: number): Promise<number> {
    return (await this.client.sendMessage(await this.peer(chatId), { message: text, replyTo: replyTg, parseMode: false })).id;
  }

  async typing(chatId: number): Promise<void> {
    await this.client.invoke(new Api.messages.SetTyping({ peer: await this.peer(chatId), action: new Api.SendMessageTypingAction() }));
  }

  async read(chatId: number, upToTg = 0): Promise<void> {
    await this.client.invoke(new Api.messages.ReadHistory({ peer: await this.peer(chatId), maxId: upToTg }));
  }

  async react(chatId: number, tg: number, emoji: string): Promise<void> {
    await this.client.invoke(new Api.messages.SendReaction({
      peer: await this.peer(chatId), msgId: tg, reaction: [new Api.ReactionEmoji({ emoticon: emoji.replace(/\uFE0F/g, "") })]
    }));
  }

  async edit(chatId: number, tg: number, text: string): Promise<void> {
    await this.client.invoke(new Api.messages.EditMessage({ peer: await this.peer(chatId), id: tg, message: text }));
  }

  async remove(chatId: number, tg: number[]): Promise<void> {
    await this.client.deleteMessages(await this.peer(chatId), tg, { revoke: true });
  }

  async online(on: boolean): Promise<void> {
    await this.client.invoke(new Api.account.UpdateStatus({ offline: !on }));
  }

  async block(chatId: number): Promise<void> {
    await this.client.invoke(new Api.contacts.Block({ id: await this.peer(chatId) }));
  }

  async sticker(chatId: number, fileId: string): Promise<number> {
    return (await this.client.sendFile(await this.peer(chatId), { file: unpackSticker(fileId) })).id;
  }
}

function packSticker(d: Api.TypeDocument): string {
  if (!(d instanceof Api.Document)) return "";
  return [d.id, d.accessHash, d.fileReference.toString("base64")].join(":");
}

function unpackSticker(s: string): Api.InputMediaDocument {
  const [id, accessHash, ref] = s.split(":");
  return new Api.InputMediaDocument({
    id: new Api.InputDocument({ id: BigInt(id!) as any, accessHash: BigInt(accessHash!) as any, fileReference: Buffer.from(ref!, "base64") })
  });
}

declare const __TG_API_ID__: string;
declare const __TG_API_HASH__: string;

/** Ключи приложения, вшитые при сборке. Когда они есть, человеку не нужен my.telegram.org. */
export function appKeys(): { apiId: number; apiHash: string } | undefined {
  const apiId = Number(process.env.GIRL_AGENT_TG_API_ID ?? process.env.GIRL_AGENT_OWNER_PROXY_API_ID ?? (typeof __TG_API_ID__ === "string" ? __TG_API_ID__ : ""));
  const apiHash = process.env.GIRL_AGENT_TG_API_HASH ?? process.env.GIRL_AGENT_OWNER_PROXY_API_HASH ?? (typeof __TG_API_HASH__ === "string" ? __TG_API_HASH__ : "");
  return apiId && apiHash ? { apiId, apiHash } : undefined;
}

/** Сначала как настроено, потом другим транспортом: провайдеры режут то WebSocket, то обычный TCP. */
async function connectAny(tg: TgConfig, session: string): Promise<TelegramClient> {
  let last: unknown;
  for (const useWSS of tg.proxy ? [false] : [tg.useWSS !== false, tg.useWSS === false]) {
    const client = makeClient({ ...tg, useWSS }, session);
    try {
      await within(client.connect(), 15_000);
      await within(client.invoke(new Api.help.GetNearestDc()), 10_000);
      return client;
    } catch (e) {
      last = e;
      await client.destroy().catch(() => {});
      // Telegram ответил, значит связь есть и дело в другом
      if (e instanceof RPCError) throw e;
    }
  }
  throw new NoLink(humanTg(last));
}

function makeClient(tg: TgConfig, session: string): TelegramClient {
  const { apiId, apiHash } = tg.apiId && tg.apiHash ? { apiId: tg.apiId, apiHash: tg.apiHash } : appKeys() ?? { apiId: 0, apiHash: "" };
  if (!apiId || !apiHash) throw new Error("Нужны api_id и api_hash с my.telegram.org.");
  const p = tg.proxy;
  const proxy: ProxyInterface | undefined = !p ? undefined
    : p.MTProxy ? { ip: p.ip, port: p.port, MTProxy: true, secret: p.secret ?? "", timeout: 10 }
      : { ip: p.ip, port: p.port, socksType: p.socksType ?? 5, username: p.username, password: p.password, timeout: 10 };
  const client = new TelegramClient(new StringSession(session), apiId, apiHash, {
    connectionRetries: 5, requestRetries: 5, retryDelay: 3000, autoReconnect: true, floodSleepThreshold: 120,
    // GramJS не умеет WebSocket поверх прокси
    useWSS: proxy ? false : tg.useWSS !== false,
    proxy,
    deviceModel: "Desktop", appVersion: "1.0", langCode: "ru"
  });
  client.setLogLevel(LogLevel.NONE);
  client.onError = async () => { /* о потере связи сообщает watchdog */ };
  return client;
}

export type LoginStep =
  | { step: "qr"; url: string }
  | { step: "code"; via: string }
  | { step: "password"; hint?: string }
  | { step: "done"; session: string; self: Self };

/** Вход прямо с этого компьютера: сессия никуда не уходит. По QR не нужен даже код. */
export class Login {
  private client?: TelegramClient;
  private codeHash = "";
  private phone = "";
  private qr?: { url: string; until: number };
  private scanned = false;

  /** tg может обзавестись прокси по дороге: его надо сохранить вместе с сессией. */
  constructor(public tg: TgConfig) {}

  private async connect(): Promise<TelegramClient> {
    if (this.client) return this.client;
    try {
      this.client = await connectAny(this.tg, "");
    } catch (e) {
      const proxy = e instanceof NoLink && !this.tg.proxy ? await findLocalProxy() : undefined;
      if (!proxy) throw e instanceof NoLink ? e : new Error(humanTg(e));
      this.tg = { ...this.tg, proxy };
      this.client = await connectAny(this.tg, "").catch(e2 => { throw new Error(humanTg(e2)); });
    }
    this.client.addEventHandler((u: Api.TypeUpdate) => { if (u instanceof Api.UpdateLoginToken) this.scanned = true; }, new Raw({}));
    return this.client;
  }

  /** Вызывается раз в пару секунд, пока на экране висит QR. */
  async scan(): Promise<LoginStep> {
    const client = await this.connect();
    if (this.qr && !this.scanned && Date.now() < this.qr.until) return { step: "qr", url: this.qr.url };
    try {
      let r = await within(client.invoke(new Api.auth.ExportLoginToken({ apiId: client.apiId, apiHash: client.apiHash, exceptIds: [] })), 20_000);
      if (r instanceof Api.auth.LoginTokenMigrateTo) {
        await client._switchDC(r.dcId);
        r = await within(client.invoke(new Api.auth.ImportLoginToken({ token: r.token })), 20_000);
      }
      if (r instanceof Api.auth.LoginTokenSuccess) return await this.finish();
      const { token, expires } = r as Api.auth.LoginToken;
      this.scanned = false;
      this.qr = { url: `tg://login?token=${token.toString("base64url")}`, until: Math.min(expires * 1000, Date.now() + 25_000) - 3000 };
      return { step: "qr", url: this.qr.url };
    } catch (e) {
      return this.needsPassword(e);
    }
  }

  private async needsPassword(e: unknown): Promise<LoginStep> {
    if (!String((e as Error).message).includes("SESSION_PASSWORD_NEEDED")) throw new Error(humanTg(e));
    const info = await this.need().invoke(new Api.account.GetPassword());
    return { step: "password", hint: info.hint };
  }

  async sendCode(phone: string): Promise<LoginStep> {
    this.phone = phone.replace(/[^\d+]/g, "");
    const client = await this.connect();
    try {
      const r = await within(client.sendCode({ apiId: client.apiId, apiHash: client.apiHash }, this.phone), 30_000);
      this.codeHash = r.phoneCodeHash;
      return { step: "code", via: r.isCodeViaApp ? "app" : "sms" };
    } catch (e) {
      throw new Error(humanTg(e));
    }
  }

  async code(code: string): Promise<LoginStep> {
    const client = this.need();
    try {
      await within(client.invoke(new Api.auth.SignIn({ phoneNumber: this.phone, phoneCodeHash: this.codeHash, phoneCode: code.replace(/\D/g, "") })), 30_000);
    } catch (e) {
      return this.needsPassword(e);
    }
    return this.finish();
  }

  async password(password: string): Promise<LoginStep> {
    const client = this.need();
    try {
      const info = await client.invoke(new Api.account.GetPassword());
      await within(client.invoke(new Api.auth.CheckPassword({ password: await computeCheck(info, password) })), 30_000);
    } catch (e) {
      throw new Error(humanTg(e));
    }
    return this.finish();
  }

  private async finish(): Promise<LoginStep> {
    const client = this.need();
    const me = await client.getMe() as Api.User;
    const session = (client.session as StringSession).save();
    await this.cancel();
    return { step: "done", session, self: { id: Number(me.id), username: me.username ?? undefined, name: me.firstName ?? undefined } };
  }

  async cancel(): Promise<void> {
    const c = this.client;
    this.client = undefined;
    await c?.destroy().catch(() => {});
  }

  private need(): TelegramClient {
    if (!this.client) throw new Error("Вход устарел, запроси код заново.");
    return this.client;
  }
}

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<T>((_, no) => { t = setTimeout(() => no(new Error("TIMEOUT")), ms); })]).finally(() => clearTimeout(t));
}

function humanTg(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  const wait = m.match(/wait of (\d+) seconds|FLOOD_WAIT_(\d+)/);
  if (wait) return `Telegram просит подождать ${Math.ceil(Number(wait[1] ?? wait[2]) / 60)} мин перед следующей попыткой.`;
  const known: [RegExp, string][] = [
    [/API_ID_INVALID|API_ID_PUBLISHED_FLOOD/, "Неверные api_id или api_hash. Скопируй их с my.telegram.org ещё раз."],
    [/PHONE_NUMBER_INVALID/, "Неверный номер. Введи его с плюсом и кодом страны."],
    [/PHONE_NUMBER_BANNED/, "Этот номер заблокирован в Telegram."],
    [/PHONE_NUMBER_UNOCCUPIED/, "На этом номере ещё нет аккаунта Telegram. Сначала зарегистрируй его в приложении."],
    [/PHONE_CODE_INVALID|PHONE_CODE_EMPTY/, "Код не подошёл. Проверь цифры."],
    [/PHONE_CODE_EXPIRED/, "Код устарел. Запроси новый."],
    [/PASSWORD_HASH_INVALID/, "Неверный облачный пароль."],
    [/AUTH_KEY_UNREGISTERED|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|AUTH_KEY_DUPLICATED/, "Telegram завершил эту сессию. Войди в аккаунт заново."],
    [/TIMEOUT|ECONN|ENOTFOUND|ETIMEDOUT|socket|network|connect/i, "Нет связи с Telegram. Если он у тебя заблокирован, укажи прокси."]
  ];
  return known.find(([re]) => re.test(m))?.[1] ?? `Telegram: ${m}`;
}
