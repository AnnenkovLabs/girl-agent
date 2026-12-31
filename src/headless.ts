import readline from "node:readline";
import { personaOf } from "./hub.js";
import type { Girl } from "./girl.js";
import { OWNER, messagePreview } from "./girl.js";
import { findStage, STAGES } from "./presets.js";
import { clock } from "./time.js";

/** Команды для терминала и десктопного приложения. Ответ всегда текст. */
export async function command(girl: Girl, line: string): Promise<string> {
  const [head = "", ...args] = line.replace(/^:/, "").trim().split(/\s+/);
  const s = girl.status();
  switch (head) {
    case "status": return `${girl.cfg.name}: ${s.why} Стадия: ${s.stage.label}.${s.mood ? ` Настроение: ${s.mood}.` : ""}`;
    case "why": return s.why;
    case "model":
      if (args[0]) girl.setConfig({ ...girl.cfg, llm: { ...girl.cfg.llm, model: args[0] } });
      return `модель: ${girl.cfg.llm.model}`;
    case "stage": {
      if (!args[0]) return STAGES.map(x => `${x.num}. ${x.label} (${x.id})${x.id === s.stage.id ? " *" : ""}`).join("\n");
      const stage = STAGES.find(x => x.id === args[0] || String(x.num) === args[0]);
      if (!stage) throw new Error("нет такой стадии, список: :stage");
      girl.setStage(stage.id);
      return `стадия: ${stage.label}`;
    }
    case "wake": return girl.wake();
    case "pause": girl.setPaused(true); return "пауза";
    case "resume": girl.setPaused(false); return "продолжаем";
    case "amnesia": return `забыла сообщений: ${await girl.forget(Number(args[0]) || 30)}`;
    case "reset": girl.reset(); return "начали с чистого листа, характер остался";
    case "relationship": case "cringe": return `${findStage(s.stage.id).label}. ${JSON.stringify(s.score)}. ${s.words}`;
    case "persona": return personaOf(girl.cfg.slug).about;
    case "log": return girl.store.messages(OWNER, Number(args[0]) || 30).map(m => `${clock(m.at, girl.cfg.tz)} ${m.who === "her" ? girl.cfg.name : m.who === "him" ? "он" : "*"}: ${messagePreview(m)}`).join("\n") || "переписки ещё нет";
    case "debug": return girl.store.feed(Number(args[0]) || 20).map(f => `${clock(f.at, girl.cfg.tz)} ${f.text}`).join("\n");
    case "help": return ":status :why :model :stage :wake :pause :resume :amnesia :reset :relationship :persona :log :debug :snapshot :quit";
    default: throw new Error(`неизвестная команда: ${head}, список: :help`);
  }
}

/** Протокол для girl-agent-desktop: события строками JSON в stdout, команды из stdin. */
export async function runHeadless(girl: Girl, start: () => Promise<void>): Promise<void> {
  const out = (o: Record<string, unknown>) => process.stdout.write(`${JSON.stringify({ ...o, t: Date.now() })}\n`);
  const profile = () => {
    const { slug, name, age, mode, nationality, tz } = girl.cfg;
    const { id, num, label } = girl.status().stage;
    return { slug, name, age, mode, nationality, tz, stage: { id, num, label } };
  };
  out({ type: "ready", profile: profile() });
  girl.on("message", m => m.who === "event" ? out({ type: "info", text: m.text }) : out({ type: m.who === "him" ? "incoming" : "outgoing", text: messagePreview(m) }));
  girl.on("feed", f => {
    if (f.kind === "problem") out({ type: "error", text: f.text });
    else if (f.kind === "skip") out({ type: "ignored", reason: f.text });
    else if (!f.text.startsWith("Он написал")) out({ type: "info", text: f.text });
  });
  let last = "";
  const score = () => {
    const now = JSON.stringify(girl.status().score);
    if (now !== last) out({ type: "score", score: JSON.parse(last = now) });
  };
  girl.on("change", score);
  score();

  const quit = async () => {
    await girl.stop();
    out({ type: "stopped" });
    process.exit(0);
  };
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
  readline.createInterface({ input: process.stdin, terminal: false }).on("line", async raw => {
    const line = raw.trim();
    if (!line) return;
    if (/^:(quit|exit)$/.test(line)) { out({ type: "response", ok: true, text: "пока" }); return quit(); }
    if (line === ":snapshot") {
      const { score, stage } = girl.status();
      return out({ type: "snapshot", paused: girl.paused, profile: profile(), stage: { id: stage.id, num: stage.num, label: stage.label }, score });
    }
    try {
      if (!line.startsWith(":")) throw new Error("команды начинаются с двоеточия, список: :help");
      const text = await command(girl, line);
      out({ type: "response", ok: true, text, paused: girl.paused });
    } catch (e) {
      out({ type: "response", ok: false, text: (e as Error).message });
    }
  });
  await start().catch(() => { /* причина уже ушла событием error, повтор запланирован */ });
  await new Promise<void>(() => { /* живём, пока не остановят */ });
}
