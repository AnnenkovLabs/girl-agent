# AGENTS.md

## Project Overview

girl-agent is an AI persona that lives her own life: a planned day, sleep, memory, feelings, relationship stages. She talks in the browser and, optionally, in Telegram as a bot (grammY) or a real account (GramJS).

## Tech Stack

- **Runtime**: Node.js >= 22.13 (`node:sqlite`), TypeScript, ESM
- **Server build**: tsup, entry `dist/cli.js`
- **Web UI**: React + Vite in `webui/`, built into `dist/webui`
- **Telegram**: grammY (bot), GramJS/`telegram` (account)
- **LLM**: Anthropic SDK, OpenAI SDK, native Ollama API
- **Desktop**: Rust/iced in `desktop-rs/`, drives the CLI over NDJSON

## Project Structure

```
src/
  cli.ts            # Node check, then loads main.ts
  main.ts           # Flags, server mode, profile from file or env
  hub.ts            # All profiles: start, stop, reconnect, create, delete
  girl.ts           # One girl: incoming -> when she looks -> one LLM call -> reply
  engine/
    life.ts         # Her day: blocks, sleep, when she picks up the phone
    heart.ts        # Scores, stages, hurts, wording of feelings
    mind.ts         # Prompts (full and compact), reply parser, night diary
  llm.ts            # Model clients, context size for local servers, human errors
  db.ts             # SQLite: messages, notes, diary, plans, journal
  config.ts         # config.json, data folder
  presets.ts        # Stages, styles, providers
  persona.ts        # Ready characters, persona generation, cards
  legacy.ts         # Import of 0.x profiles
  channel.ts        # Interface between the engine and Telegram
  telegram/         # bot.ts, account.ts (QR login), proxy.ts
  web/server.ts     # HTTP API + SSE + static
  headless.ts       # --json-events protocol for the desktop app
webui/src/          # Scene (her window), Chat, Panel, Onboarding, Telegram, Brain
test/               # node:test, virtual clock, fake model and Telegram
```

## Commands

```bash
npm install
npm run dev          # server from source
npm run dev:webui    # web UI with hot reload
npm run typecheck
npm test
npm run build        # dist/cli.js + dist/webui
```

## Data Directory

Profiles live in `$GIRL_AGENT_DATA/<slug>/` (default: the user data folder, `girl-agent --list` prints it):
- `config.json`: settings and secrets, mode 0600
- `persona.md`, `speech.md`, `boundaries.md`: who she is, editable by hand
- `girl.db`: messages, memory, diary, plans, journal
- `media/`: pictures

## Coding Conventions

- Language: TypeScript strict mode, ESM (`"type": "module"`)
- Imports: use `.js` extension in import paths (ESM requirement)
- Comments and user-facing strings: Russian (Cyrillic)
- No default exports; use named exports
- Types live next to the code that owns them; presets in `src/presets.ts`
- No `any` unless wrapping external untyped APIs (e.g., mri argv)
- Run `npm run typecheck` and `npm test` before every commit

## PR Checklist

1. `npm run typecheck` and `npm test` pass
2. `npm run build` produces working `dist/cli.js`
3. No changes to `data/`, `dist/`, `.env`, or secrets
4. Version bump via `npm version patch|minor|major --no-git-tag-version` for releases
5. Changelog entry in `CHANGELOG.md` for releases
6. NSFW content is not accepted
7. No vector DBs or RAG — not accepted per CONTRIBUTING.md

## Key Design Decisions

- **One LLM call per turn.** Mood, notes, plans and the messages come back in one tagged answer. Only text inside `<msg>` is ever sent.
- **The day is code, not a prompt.** `life.ts` always produces a full day without the model; the model may only make it livelier.
- **Small and local models get another prompt.** `isSmall` picks `compactAsk`: short system text, real chat roles, no tags.
- **Cyrillic and regexes**: `\w`, `\W` and `\b` do not know Russian letters. Use `\p{L}` with the `u` flag.
- **Nothing fails silently.** Every problem goes to her journal and to `explain()` in plain words.
- **Strangers never see the owner's chat**, and she is always 18+.

## Adding New Features

- **LLM provider, stage, style**: `src/presets.ts`
- **Ready character**: `CHARACTERS` in `src/persona.ts`
- **New messenger**: implement `Channel` from `src/channel.ts`, wire it in `src/hub.ts`
- **User-facing change**: add it to the current section of `CHANGELOG.md` and `docs/changelogs/<version>/ru.md`
