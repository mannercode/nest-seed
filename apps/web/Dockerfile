# syntax=docker/dockerfile:1
FROM node:26.15-slim AS base

FROM base AS build

ENV pnpm_config_store_dir=/pnpm/store

WORKDIR /workspace
COPY package.json ./
RUN npm install -g "$(node -p 'require("./package.json").packageManager')"
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
COPY libs/utils/package.json libs/utils/
COPY tools/ tools/
COPY apps/libs/telemetry/package.json apps/libs/telemetry/

# 웹에서 사용하는 api/dtos의 의존성만 설치한다.
RUN --mount=type=cache,id=nest-seed-pnpm,target=$pnpm_config_store_dir,sharing=locked \
    pnpm install --frozen-lockfile --ignore-scripts --filter web --filter 'api>zod' --filter 'api>@mannercode/utils' \
        --filter @mannercode/utils --filter @mannercode/tools --filter @mannercode/telemetry --fail-if-no-match

COPY apps/libs/telemetry/telemetry.mjs apps/libs/telemetry/
RUN --mount=type=cache,id=nest-seed-pnpm,target=$pnpm_config_store_dir,sharing=locked \
    HUSKY=0 pnpm --filter @mannercode/telemetry --fail-if-no-match deploy --prod --legacy /telemetry

COPY apps/api/src/dtos/ apps/api/src/dtos/
COPY libs/utils/ libs/utils/
COPY apps/web/ apps/web/
ARG WEB_COVERAGE
RUN pnpm --filter './apps/web' --fail-if-no-match build

FROM base AS runtime

ENV HOSTNAME=0.0.0.0 \
    NODE_ENV=production \
    PORT=3200

WORKDIR /workspace
COPY --from=build --chown=node:node /workspace/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /workspace/apps/web/.next/static ./apps/web/.next/static

COPY --from=build /telemetry/ /telemetry/
RUN ln -s /telemetry/telemetry.mjs telemetry.mjs
USER node

EXPOSE 3200
CMD ["node", "apps/web/server.js"]
