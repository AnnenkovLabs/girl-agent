import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import mri from "mri";
import { DATA_ROOT, listProfiles, normalizeConfig, profileDir, readConfig, saveConfig, type GirlConfig } from "./config.js";
import type { Girl } from "./girl.js";
import { runHeadless } from "./headless.js";
import { Hub } from "./hub.js";
import { COMMUNICATION_PRESETS, findProvider } from "./presets.js";
import { parseProxy } from "./telegram/proxy.js";
import { clock } from "./time.js";
import { startWeb } from "./web/server.js";

const HELP = `girl-agent: девушка с характером для Telegram и браузера

  girl-agent                         открыть интерфейс в браузере
  girl-agent server [флаги]          то же для сервера: без браузера, профиль из файла или переменных

  --port=3000  --host=127.0.0.1      где слушает интерфейс
  --password=...                     пароль на интерфейс (снаружи обязателен, иначе придумается сам)
  --no-browser                       не открывать браузер
  --profile=<имя>                    запустить только её
  --json-events                      события строками JSON, команды из stdin
  --list                             список профилей и папка с данными

server:
  --config bot.json                  взять профиль из файла
  --print-config                     пример bot.json
  --print-systemd  --print-docker    готовые заготовки

Без файла профиль собирается из переменных GIRL_AGENT_TOKEN, GIRL_AGENT_API_KEY, GIRL_AGENT_NAME и других:
https://docs.girl-agent.com
`;

const fail = (text: string): never => {
  process.stderr.write(`${text}\n`);
  process.exit(1);
};

const env = (name: string): string | undefined => process.env[`GIRL_AGENT_${name}`]?.trim() || undefined;

async function main(): Promise<void> {
  const argv = mri(process.argv.slice(2), {
    boolean: ["help", "version", "browser", "json-events", "headless", "list", "print-config", "print-systemd", "print-docker"],
    string: ["port", "host", "password", "profile", "config"], alias: { h: "help", v: "version" }, default: { browser: true }
  });
  const version = String(JSON.parse(readFileSync(path.join(import.meta.dirname, "../package.json"), "utf8")).version);
  const server = argv._[0] === "server";
  if (argv.version) return void console.log(version);
  if (argv.help) return void console.log(HELP);
  if (argv["print-config"]) return void console.log(JSON.stringify(configExample(), null, 2));
  if (argv["print-systemd"]) return void console.log(systemd());
  if (argv["print-docker"]) return void console.log(docker());
  if (argv.list) return void console.log(`${listProfiles().join("\n") || "профилей пока нет"}\n\nданные: ${DATA_ROOT}`);
  if (argv._[0] && !server) fail(`Не знаю команду «${argv._[0]}».\n\n${HELP}`);

  const only = argv.profile || (server ? provision(argv.config) : undefined);
  if (only && !readConfig(only)) fail(`Профиль «${only}» не найден. Есть: ${listProfiles().join(", ") || "ни одного"}.\nДанные лежат в ${DATA_ROOT}`);

  const hub = new Hub();
  const json = !!argv["json-events"];
  const web = !json || !!argv.port;
  let ui: Awaited<ReturnType<typeof startWeb>> | undefined;
  if (web) {
    const wanted = Number(argv.port || env("PORT") || 3000);
    const host = argv.host || env("HOST") || "127.0.0.1";
    ui = await openWeb({ hub, host, version, password: argv.password || env("PASSWORD") }, wanted, !!(argv.port || env("PORT") || server));
    if (!json) {
      console.log(`\n  girl-agent ${version}\n  ${ui.url}${ui.password ? `\n  пароль: ${ui.password}` : ""}\n  данные: ${DATA_ROOT}\n`);
      hub.on("event", (slug, type, data) => {
        const f = data as { at: number; text: string };
        if (type === "feed") console.log(`${clock(f.at, Intl.DateTimeFormat().resolvedOptions().timeZone)} ${slug}: ${f.text}`);
      });
    }
  }
  if (json) {
    if (!only) fail("Для --json-events нужен --profile=<имя>.");
    const girl: Girl = hub.get(only!);
    return runHeadless(girl, () => hub.start(only!));
  }

  // явно названную запускаем, даже если раньше её выключили
  if (only) saveConfig({ ...readConfig(only)!, running: true });
  hub.boot(only);
  if (argv.browser && !server && process.stdout.isTTY) openBrowser(ui!.url);

  let closing = false;
  const quit = async () => {
    if (closing) process.exit(1);
    closing = true;
    await Promise.race([Promise.all([hub.close(), ui?.close()]), new Promise(r => setTimeout(r, 5000))]);
    process.exit(0);
  };
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
}

/** Порт заняли: если его не просили явно, берём следующий, а не падаем. */
async function openWeb(opts: Omit<Parameters<typeof startWeb>[0], "port">, port: number, strict: boolean): ReturnType<typeof startWeb> {
  for (let p = port; ; p++) {
    try {
      return await startWeb({ ...opts, port: p });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
      if (strict || p >= port + 20) fail(`Порт ${p} занят. Возможно, girl-agent уже запущен: http://localhost:${p}\nИли выбери другой: --port=${p + 1}`);
    }
  }
}

function openBrowser(url: string): void {
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] as const : process.platform === "darwin" ? ["open", [url]] as const : ["xdg-open", [url]] as const;
  spawn(cmd, [...args], { stdio: "ignore", detached: true }).on("error", () => { /* адрес уже напечатан */ }).unref();
}

/** Профиль из файла или переменных. Повторный запуск обновляет тот же профиль, а не плодит новые. */
function provision(file: string | undefined): string | undefined {
  let raw: Record<string, any> | undefined;
  if (file) {
    try {
      raw = JSON.parse(readFileSync(path.resolve(file), "utf8"));
    } catch (e) {
      return fail(`Не получилось прочитать ${file}: ${(e as Error).message}`);
    }
  } else if (env("TOKEN") || env("API_KEY") || env("TG_SESSION")) raw = fromEnv();
  if (!raw) return undefined;
  if (JSON.stringify(raw).includes("REPLACE_ME")) return fail("В конфиге остались REPLACE_ME: впиши туда свой ключ и токен.");
  if (raw.age !== undefined && Number(raw.age) < 18) return fail("Возраст должен быть от 18.");
  const slug = String(raw.slug || String(raw.name ?? "girl").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-"));
  const old = existsSync(path.join(profileDir(slug), "config.json")) ? readConfig(slug) : undefined;
  const given = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined));
  const cfg = normalizeConfig({ ...old, ...given, telegram: { ...old?.telegram, ...given.telegram }, ownerId: given.ownerId ?? old?.ownerId, slug, running: true });
  if (!cfg.llm.model) return fail("Не выбрана модель: укажи llm.model или GIRL_AGENT_MODEL.");
  saveConfig(cfg);
  return slug;
}

function fromEnv(): Record<string, any> {
  const preset = findProvider(env("API_PRESET") ?? "claudehub") ?? fail(`Не знаю провайдера «${env("API_PRESET")}».`);
  const num = (name: string) => env(name) === undefined ? undefined : Number(env(name));
  return {
    name: env("NAME") ?? "Аня", age: num("AGE"), nationality: env("NATIONALITY"), language: env("LANGUAGE"), tz: env("TZ"), stage: env("STAGE"),
    mode: env("MODE") ?? (env("TOKEN") ? "bot" : env("TG_SESSION") ? "userbot" : "web"),
    llm: { presetId: preset!.id, proto: preset!.proto, baseURL: env("BASE_URL") ?? preset!.baseURL, apiKey: env("API_KEY") ?? "", model: env("MODEL") ?? preset!.defaultModel },
    telegram: Object.fromEntries(Object.entries({
      botToken: env("TOKEN"), apiId: num("TG_API_ID"), apiHash: env("TG_API_HASH"), sessionString: env("TG_SESSION"),
      proxy: parseProxy(env("PROXY") ?? env("TG_PROXY") ?? ""), botApi: env("BOT_API") && { apiRoot: env("BOT_API") }
    }).filter(([, v]) => v !== undefined)),
    ownerId: num("OWNER_ID"), sleepFrom: num("SLEEP_FROM"), sleepTo: num("SLEEP_TO"), nightWakeChance: num("NIGHT_WAKE"),
    ignoreTendency: num("IGNORE_TENDENCY"), personaNotes: env("PERSONA"),
    communication: COMMUNICATION_PRESETS.find(p => p.id === env("COMM_PRESET"))?.profile
  };
}

function configExample(): Partial<GirlConfig> {
  return {
    slug: "anya", name: "Аня", age: 22, nationality: "RU", language: "ru", tz: "Europe/Moscow", mode: "bot", stage: "met-irl-got-tg", pace: "life",
    personaNotes: "Учится на архитектора, обожает собак, саркастичная, но добрая",
    llm: { presetId: "claudehub", proto: "anthropic", baseURL: "https://api.claudehub.fun", apiKey: "REPLACE_ME", model: "claude-sonnet-5-6" },
    telegram: { botToken: "REPLACE_ME" }, sleepFrom: 0, sleepTo: 8, ignoreTendency: 35,
    communication: COMMUNICATION_PRESETS[0]!.profile,
    busySchedule: [{ label: "на парах", from: "09:00", to: "15:00", days: ["mon", "tue", "wed", "thu", "fri"] }]
  };
}

function systemd(): string {
  return `# /etc/systemd/system/girl-agent.service
# sudo systemctl daemon-reload && sudo systemctl enable --now girl-agent
[Unit]
Description=girl-agent
After=network-online.target
Wants=network-online.target

[Service]
User=${os.userInfo().username}
WorkingDirectory=${os.homedir()}
ExecStart=${process.execPath} ${path.resolve(process.argv[1] ?? "")} server --config ${os.homedir()}/.config/girl-agent/bot.json
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target`;
}

function docker(): string {
  return `docker build -t girl-agent https://github.com/AnnenkovLabs/girl-agent.git

# Интерфейс на http://localhost:3000, пароль покажет docker logs girl-agent
docker run -d --name girl-agent --restart=unless-stopped \\
  -p 127.0.0.1:3000:3000 -v girl-agent-data:/data \\
  girl-agent

# Сразу с готовым ботом, без интерфейса
docker run -d --name girl-agent --restart=unless-stopped \\
  -v girl-agent-data:/data \\
  -e GIRL_AGENT_TOKEN=... -e GIRL_AGENT_API_KEY=... -e GIRL_AGENT_NAME=Аня \\
  girl-agent server`;
}

// один сбой сети в недрах библиотеки не должен уронить всех сразу
process.on("unhandledRejection", e => process.stderr.write(`Необработанная ошибка: ${e instanceof Error ? e.stack : e}\n`));

main().catch(e => fail(e instanceof Error ? e.message : String(e)));
