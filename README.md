<div align="center">

![girl-agent banner](https://oss.girl-agent.com/og-image.png)

# girl-agent

**ИИ-девушка, которая живёт своей жизнью, а не ждёт твоего сообщения.**

[Сайт](https://girl-agent.com) · [Документация](https://docs.girl-agent.com) · [Канал](https://t.me/GirlAgentNews) · [Сообщество](https://t.me/GirlAgentChat) · [Автор: Felxon](https://t.me/felxon)

[![License](https://img.shields.io/badge/license-source--available-blue)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.13-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Telegram](https://img.shields.io/badge/Telegram-Bot%20%2B%20Userbot-26A5E4?logo=telegram&logoColor=white)](https://t.me/GirlAgentAI)
[![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)](#docker)

</div>

![Лера гуляет, в её окне темно, а переписка идёт](./assets/chat.jpg)

Ты пишешь ей в час ночи под Новый год, что переписываешь старый проект и хочешь выложить его в полночь. А она отвечает:

> щас выползла пройтись и пристаю к чужим собакам
>
> в полночь уже прошло если чё, выложил?)

Она гуляла, потому что так сложился её день. В окне на экране темно, потому что её нет дома. Через неделю она спросит, чем кончилось с проектом, если для неё это было важно.

## Запустить

Windows, macOS и Linux. Нужен [Node.js 22.13+](https://nodejs.org):

```sh
npm install -g https://github.com/AnnenkovLabs/girl-agent/releases/latest/download/girl-agent.tgz
girl-agent
```

Без Node, одной командой на Linux, macOS, WSL и Termux:

```sh
curl -fsSL https://raw.githubusercontent.com/TheSashaDev/girl-agent/master/scripts/install.sh | sh
```

Откроется браузер. Выбираешь, с кем познакомиться, выбираешь модель и пишешь ей. Telegram подключается потом, если захочется.

## Что в ней особенного

- **У неё есть день.** Подъём, пары или работа, дорога, спортзал, сон. От этого зависит, когда она увидит сообщение, сколько будет отвечать и что расскажет.
- **Она может не ответить.** Прочитать и промолчать, поставить реакцию, написать «потом» и правда вернуться. Почему она молчит, всегда видно в интерфейсе.
- **Она помнит.** Записывает важное, ведёт дневник, сама вспоминает про твой экзамен. Память открыта: любую запись можно поправить или стереть.
- **Отношения двигаются.** Девять стадий от первого знакомства до расставания, и обиду не лечит сообщение «ну прости».
- **Она пишет как человек.** Коротко, сообщениями вразнобой, иногда с опечаткой, которую сама же исправит.

## На чём она думает

| | Что нужно |
|---|---|
| **Облако** | Ключ ClaudeHub, OpenRouter, Anthropic, OpenAI, Gemini, DeepSeek, Grok, Groq, Mistral и других. Лучше всего играют Claude Sonnet и модели его уровня |
| **Свой компьютер** | Ollama или LM Studio. Если они запущены, girl-agent найдёт их сама. От 4B уже связно, но чем больше модель, тем живее разговор |
| **Свой сервер** | Любой адрес в формате OpenAI или Anthropic |

Перед стартом girl-agent показывает настоящий ответ модели и сколько секунд он занял, поэтому сразу понятно, потянет ли её твой компьютер.

## Telegram

- **Бот** готов за минуту: токен от [@BotFather](https://t.me/BotFather) и всё.
- **Живой аккаунт** неотличим от человека: статус «в сети», прочитано, реакции. Вход по QR с телефона, код ждать не нужно. Возьми для неё отдельный номер.

Если Telegram заблокирован, girl-agent попробует выйти через включённый VPN, а ещё понимает прокси SOCKS5 и MTProto.

## Сервер

```sh
girl-agent server --print-config > bot.json   # впиши ключ и токен
girl-agent server --config bot.json
```

Заготовки для systemd и Docker: `girl-agent server --print-systemd` и `--print-docker`.

### Docker

```sh
docker build -t girl-agent https://github.com/AnnenkovLabs/girl-agent.git
docker run -d --name girl-agent --restart=unless-stopped \
  -p 127.0.0.1:3000:3000 -v girl-agent-data:/data \
  girl-agent
docker logs girl-agent   # здесь пароль от интерфейса
```

## Переезд с 0.4

Запусти новую версию там же, где работала старая. Профили, переписка, память и отношения подхватятся сами, старые файлы останутся на месте. Перенесённые девушки сначала выключены: загляни к каждой и нажми «Включить».

## Безопасность

Переписка, память и ключи лежат только у тебя: `girl-agent --list` покажет папку. Наружу уходят запросы к выбранной модели и в Telegram. Интерфейс доступен только с этого компьютера, а если открыть его в сеть, потребует пароль. Как сообщить об уязвимости: [SECURITY.md](./SECURITY.md).

## Участвовать

Как запустить из исходников и где что лежит: [CONTRIBUTING.md](./CONTRIBUTING.md). Что изменилось: [CHANGELOG.md](./CHANGELOG.md). Баги: [Issues](https://github.com/TheSashaDev/girl-agent/issues).

## Лицензия

📄 **Source-available** — исходный код открыт для личного тестирования, оценки и вкладов.

| Разрешено | Запрещено без письменного разрешения |
|-----------|--------------------------------------|
| ✅ Клонировать и запускать локально | ❌ Коммерческое использование |
| ✅ Создавать issues и PR-ы | ❌ Платный хостинг |
| ✅ Изучать код и экспериментировать | ❌ Перепродажа |
| | ❌ Публичные конкурирующие клоны |
| | ❌ Использование кода в коммерческих продуктах |

📜 Полный текст: [LICENSE](./LICENSE).
