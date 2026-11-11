FROM node:22-alpine
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-workspace.yaml ./
COPY apps/frontend/package.json apps/frontend/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN pnpm install --no-frozen-lockfile
COPY tsconfig.base.json ./
COPY apps/frontend apps/frontend
COPY packages/shared packages/shared
EXPOSE 3000
CMD ["pnpm", "--filter", "@e2ecg/frontend", "dev", "--hostname", "0.0.0.0"]
