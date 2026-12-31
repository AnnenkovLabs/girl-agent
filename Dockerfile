# girl-agent: контейнер для amd64 и arm64.
#
#   docker build -t girl-agent https://github.com/AnnenkovLabs/girl-agent.git
#
# WebUI (открой http://localhost:3000):
#   docker run -d --name girl-agent --restart=unless-stopped \
#     -p 127.0.0.1:3000:3000 -v girl-agent-data:/data \
#     girl-agent
#   docker logs girl-agent     # здесь пароль от WebUI
#
# Свой пароль вместо сгенерированного: -e GIRL_AGENT_PASSWORD=...
#
# Без WebUI, всё из переменных окружения:
#   docker run -d --name girl-agent --restart=unless-stopped -v girl-agent-data:/data \
#     -e GIRL_AGENT_MODE=bot -e GIRL_AGENT_TOKEN=... -e GIRL_AGENT_API_KEY=... \
#     girl-agent server

# Результат сборки не зависит от архитектуры, поэтому собираем без эмуляции.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Скрипты установки нужны только нативным ускорителям GramJS, у них есть запасной вариант на JS.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
ARG GIRL_AGENT_TG_API_ID
ARG GIRL_AGENT_TG_API_HASH
RUN npm run build

FROM node:24-alpine
LABEL org.opencontainers.image.source="https://github.com/AnnenkovLabs/girl-agent"
LABEL org.opencontainers.image.title="girl-agent"
LABEL org.opencontainers.image.description="Девушка для Telegram и браузера со своей жизнью и памятью"

# Тот же uid, что и в 0.x: иначе старые тома с профилями станут недоступны на запись.
RUN addgroup -S app && adduser -S -G app -h /home/app app

WORKDIR /home/app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force

# package.json лежит рядом с dist: из него читается версия.
COPY --from=build /app/dist ./dist

RUN mkdir -p /data && chown -R app:app /data
ENV GIRL_AGENT_DATA=/data
ENV GIRL_AGENT_HOST=0.0.0.0
VOLUME ["/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.GIRL_AGENT_PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

USER app
ENTRYPOINT ["node", "/home/app/dist/cli.js"]
CMD ["--no-browser"]
