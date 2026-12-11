# Estágio 1: instala as dependências. O better-sqlite3 pode precisar compilar (quando não há
# binário pronto para a máquina), então este estágio tem Python, make e g++.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Estágio 2: imagem final, sem compiladores.
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
# Certificados .p12 da Efí em formato antigo só abrem com o provedor legado do OpenSSL.
ENV NODE_OPTIONS=--openssl-legacy-provider

COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY src ./src
COPY public ./public

RUN mkdir -p /app/data && chown -R node:node /app/data
USER node

ENV PORT=3000 DATABASE_PATH=/app/data/cotafacil.db
EXPOSE 3000
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/saude').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
