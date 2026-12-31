# contributing

```bash
git clone https://github.com/AnnenkovLabs/girl-agent && cd girl-agent
npm install
npm run dev          # сервер из исходников
npm run dev:webui    # интерфейс (webui/) с горячей перезагрузкой
```

нужен node.js 22.13+.

перед pr: `npm run typecheck`, `npm test` и `npm run build`. не коммить `data/`, `dist/`, `.env`.

перед каждой публичной обновой:

1. обнови версию через `npm version patch|minor|major --no-git-tag-version`;
2. проверь, что версия изменилась в `package.json` и `package-lock.json`;
3. добавь запись в `CHANGELOG.md` с датой и кратким списком изменений;
4. после merge создай и запушь тег той же версии: `git tag vX.Y.Z && git push origin vX.Y.Z`.

публикация в npm запускается GitHub Actions workflow `Publish to npm` по тегу `v*`. В репозитории должен быть Actions secret `NPM_TOKEN`.

где что лежит:

- `src/girl.ts`: движок одной девушки
- `src/engine/`: её день (`life.ts`), чувства и стадии (`heart.ts`), промпт и разбор ответа (`mind.ts`)
- `src/presets.ts`: провайдеры, стадии, стили общения
- `src/db.ts`, `src/llm.ts`, `src/config.ts`: память, модели, настройки
- `src/telegram/`, `src/web/`, `webui/`: telegram и интерфейс
- `apps/docs/`: документация (`npm install && npm run dev`)

nsfw не принимается. векторные бд и rag не принимаются. крупный рефакторинг: сначала issue.

pr идёт под mit.
