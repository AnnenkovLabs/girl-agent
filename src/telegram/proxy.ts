import net from "node:net";
import type { TelegramProxy } from "../config.js";

/** До Telegram не достучаться: имеет смысл поискать прокси, а не ругаться на токен. */
export class NoLink extends Error {}

/** Понимает всё, что люди копируют: tg://proxy, t.me/proxy, t.me/socks, socks5://user:pass@host:port и просто host:port. */
export function parseProxy(raw: string): TelegramProxy | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  let u: URL;
  try {
    u = new URL(/^[a-z\d]+:\/\//i.test(s) ? s : /^t\.me\//.test(s) ? `https://${s}` : `socks5://${s}`);
  } catch {
    throw new Error("Не понимаю адрес прокси. Подойдёт ссылка tg://proxy или socks5://логин:пароль@адрес:порт.");
  }
  const kind = u.protocol === "tg:" ? u.hostname : u.hostname === "t.me" ? u.pathname.slice(1) : u.protocol.slice(0, -1);
  const q = (k: string) => u.searchParams.get(k)?.trim() || undefined;
  const socks = kind === "socks4" || kind === "socks5";
  const ip = q("server") ?? (socks ? u.hostname : undefined);
  const port = Number(q("port") ?? u.port);
  if (!ip || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("В адресе прокси не хватает сервера или порта.");
  if (kind === "proxy") {
    const secret = q("secret");
    if (!secret) throw new Error("В ссылке на MTProto-прокси нет secret.");
    return { ip, port, MTProxy: true, secret };
  }
  if (!socks && kind !== "socks") throw new Error("Подходят только SOCKS и MTProto-прокси.");
  return {
    ip, port, socksType: kind === "socks4" ? 4 : 5,
    username: q("user") ?? (u.username ? decodeURIComponent(u.username) : undefined),
    password: q("pass") ?? (u.password ? decodeURIComponent(u.password) : undefined)
  };
}

export function formatProxy(p: TelegramProxy | undefined): string {
  if (!p) return "";
  if (p.MTProxy) return `tg://proxy?${new URLSearchParams({ server: p.ip, port: String(p.port), secret: p.secret ?? "" })}`;
  const auth = p.username ? `${encodeURIComponent(p.username)}:${encodeURIComponent(p.password ?? "")}@` : "";
  return `socks${p.socksType ?? 5}://${auth}${p.ip}:${p.port}`;
}

// Порты, на которых слушают v2rayN, NekoBox, Hiddify, Clash, Happ, Shadowsocks, Tor и обычный SOCKS
const VPN_PORTS = [10808, 2080, 12334, 7890, 7891, 7897, 1080, 10809, 1081, 20170, 9050, 9150];

/** VPN-клиенты в режиме прокси пускают только браузер. Node про них не знает, поэтому ищем их сами. */
export async function findLocalProxy(host = "127.0.0.1", ports = VPN_PORTS): Promise<TelegramProxy | undefined> {
  const found = await Promise.all(ports.map(port => socksReaches(host, port, "api.telegram.org", 443)));
  const port = ports[found.indexOf(true)];
  return port ? { ip: host, port, socksType: 5, auto: true } : undefined;
}

/** Рукопожатие SOCKS5 без пароля и CONNECT до цели: порт может быть открыт, а выхода наружу не быть. */
function socksReaches(proxy: string, port: number, host: string, target: number): Promise<boolean> {
  return new Promise(resolve => {
    const s = net.connect({ host: proxy, port });
    const end = (ok: boolean) => { s.destroy(); resolve(ok); };
    s.setTimeout(6000, () => end(false));
    s.on("error", () => end(false)).on("close", () => resolve(false));
    s.once("connect", () => s.write(Buffer.from([5, 1, 0])));
    s.once("data", hello => {
      if (hello[0] !== 5 || hello[1] !== 0) return end(false);
      s.once("data", answer => end(answer[0] === 5 && answer[1] === 0));
      s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), Buffer.from(host), Buffer.from([target >> 8, target & 255])]));
    });
  });
}
