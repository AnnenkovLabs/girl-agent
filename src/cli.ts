// Отдельный вход: проверить Node и убрать лишние предупреждения надо до загрузки остального
const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  process.stderr.write(`Нужен Node.js 22.13 или новее, а сейчас ${process.versions.node}. Свежий лежит на https://nodejs.org\n`);
  process.exit(1);
}

// node:sqlite и localStorage в Node ещё числятся экспериментальными, человеку это ни о чём не говорит
const warn = process.emitWarning.bind(process) as (...args: unknown[]) => void;
process.emitWarning = ((w: unknown, ...rest: unknown[]) => { if (!/SQLite|localStorage/.test(String(w))) warn(w, ...rest); }) as typeof process.emitWarning;

await import("./main.js");
export {};
