import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/cli.ts"],
  format: ["esm"],
  target: "node22",
  platform: "node",
  outDir: "dist",
  clean: ["dist/*.js"],
  splitting: true,
  // без этого tsup превращает node:sqlite в несуществующий пакет "sqlite"
  removeNodeProtocol: false,
  // ключи приложения Telegram: с ними людям не нужен my.telegram.org
  define: {
    __TG_API_ID__: JSON.stringify(process.env.GIRL_AGENT_TG_API_ID ?? ""),
    __TG_API_HASH__: JSON.stringify(process.env.GIRL_AGENT_TG_API_HASH ?? "")
  },
  banner: { js: "#!/usr/bin/env node" }
});
