---
name: testing-webui
description: Test the girl-agent WebUI end-to-end locally. Use when verifying first-run setup, chat in the browser, memory, diary, relationship, settings, pace and Telegram connection.
---

# girl-agent WebUI Testing

## Secrets

- `CLAUDEHUB_API_KEY`: model key for real conversations (provider `claudehub`, model `claude-sonnet-5-6`).
- `TELEGRAM_BOT_TOKEN`: BotFather token for bot mode.
- `TELEGRAM_USERBOT_PHONE`, `TELEGRAM_USERBOT_API_ID`, `TELEGRAM_USERBOT_API_HASH`, `_2FA_TELEGRAM_USERBOT`: only for a real account login.

Never write real keys, tokens, phone codes or 2FA values into reports, screenshots, commits or skill files.

## Local setup

Needs Node.js 22.13 or newer.

```bash
npm install
npm run typecheck && npm test && npm run build
GIRL_AGENT_DATA="$(mktemp -d)" npm start -- --no-browser --port 3000
```

Open `http://127.0.0.1:3000`. On localhost there is no password. With `--host 0.0.0.0` a password is required: `GIRL_AGENT_PASSWORD`, otherwise it is printed in the log and stored in `<data>/webui-password`.

Smoke check: `curl -fsS http://127.0.0.1:3000/api/health`.

## Primary flow

1. Empty data dir: choose who she is (a preset or your own words), paste a model key, send the first message in the browser. No Telegram involved.
2. Set the pace to instant ("сразу") so replies do not wait for her real-life schedule.
3. Check the main screen: what she is doing now, her day, mood, chat.
4. Memory: edit and delete a note, reload, confirm it persisted.
5. Diary and relationship render with real data.
6. Switch pace back to "как в жизни", send a message while she is busy or asleep: the "почему молчит" answer and the "Разбудить" button must work.
7. Settings survive a restart of the process. Delete a profile: it moves to `<data>/.trash/`.
8. Telegram (only with secrets): connect a bot or an account from the UI, send a message from another account.

Also try: wrong model key, model server offline, reload while she is typing, a narrow mobile viewport. Typed text must never be lost.
