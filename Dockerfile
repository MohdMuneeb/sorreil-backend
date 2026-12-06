FROM node:24-bookworm-slim AS migration
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN npm ci
RUN DATABASE_URL=postgresql://build:build@localhost/build npm run db:generate
USER node
CMD ["npm", "run", "db:deploy"]

FROM migration AS runtime-deps
USER root
RUN npm prune --omit=dev --omit=optional \
    && test ! -d node_modules/prisma \
    && node -e "new (require('@prisma/client').PrismaClient)()"

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
COPY --from=runtime-deps /app/node_modules ./node_modules
COPY src ./src
COPY scripts ./scripts
ENV NODE_ENV=production HOST=0.0.0.0 PORT=5000
EXPOSE 5000
USER node
HEALTHCHECK --interval=30s --timeout=5s CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "scripts/start-production.js"]
