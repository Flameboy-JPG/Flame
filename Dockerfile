FROM oven/bun:1.3.11

RUN apt-get update \
 && apt-get install -y --no-install-recommends caddy nodejs ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . .

RUN bun install && bun run build

ENV MODE=PROD \
    HOST=127.0.0.1 \
    BACKEND_PORT=7001 \
    RSS_LIMIT_MB=400

ENV PORT=7860
EXPOSE 7860
CMD ["sh", "start-render.sh"]
