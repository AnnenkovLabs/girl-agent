// Старые адреса документации -> новые. Сайт статический, поэтому redirects() из Next тут не работает:
// для каждого старого адреса собирается страница с meta refresh (см. app/docs/[[...slug]]/page.tsx).
const to = {
  "users/quick-start": ["users/installation", "users/setup-wizard", "users/webui"],
  "users/telegram": ["users/telegram-modes"],
  "users/models": ["users/llm-providers", "users/media"],
  "users/personality": ["users/communication-profiles", "users/presence-and-sleep"],
  "users/life-and-relations": ["users/memory", "users/stages", "users/conflict", "users/agenda"],
  "users/server": ["users/commands", "developers/server-mode", "developers/cli-modes"],
  "users/updating": ["users/backup-restore", "developers/migrations"],
  "users/troubleshooting": ["users/faq"],
  "users": ["users/security-privacy", "users/addons"],
  "developers": [
    "developers/addons-dev", "developers/agenda-engine", "developers/architecture", "developers/behavior-layer",
    "developers/conflict-engine", "developers/llm-abstraction", "developers/mcp", "developers/memory-palace",
    "developers/presence-daily-life", "developers/repo-layout", "developers/runtime", "developers/storage",
    "developers/telegram-adapters", "developers/websocket-protocol", "developers/webui-api",
  ],
  "developers/contributing": ["developers/getting-started", "developers/release"],
};

export const moved = Object.fromEntries(Object.entries(to).flatMap(([now, old]) => old.map((o) => [o, now])));
