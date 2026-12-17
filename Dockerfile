FROM node:24.11.1-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates gh git python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts ./scripts
COPY bin ./bin
COPY xangi-extension.json XANGI_SETUP.md ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY skills ./skills
RUN mkdir /app/data && chown node:node /app/data
USER node
ENV HOST=0.0.0.0 PORT=3080 DB_PATH=/app/data/workers.sqlite
EXPOSE 3080
CMD ["node", "src/server.ts"]
