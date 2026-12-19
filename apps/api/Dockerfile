# syntax=docker/dockerfile:1

FROM node:26.15-slim AS base

FROM base AS build

ENV pnpm_config_store_dir=/pnpm/store

WORKDIR /workspace
COPY package.json ./
RUN npm install -g "$(node -p 'require("./package.json").packageManager')"
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/libs/contracts/package.json apps/libs/contracts/
COPY libs/nest/common/package.json libs/nest/common/
COPY libs/nest/testing/package.json libs/nest/testing/
COPY libs/utils/package.json libs/utils/
COPY tools/ tools/
COPY apps/libs/telemetry/package.json apps/libs/telemetry/

RUN --mount=type=cache,id=nest-seed-pnpm,target=$pnpm_config_store_dir,sharing=locked \
    HUSKY=0 pnpm install --frozen-lockfile --filter 'api...' --filter @mannercode/telemetry --fail-if-no-match

COPY apps/libs/telemetry/telemetry.mjs apps/libs/telemetry/
RUN --mount=type=cache,id=nest-seed-pnpm,target=$pnpm_config_store_dir,sharing=locked \
    HUSKY=0 pnpm --filter @mannercode/telemetry --fail-if-no-match deploy --prod --legacy /telemetry

COPY apps/libs/contracts/ apps/libs/contracts/
COPY libs/nest/common/ libs/nest/common/
COPY libs/utils/ libs/utils/
COPY apps/api/nest-cli.json apps/api/rspack.config.cjs apps/api/tsconfig*.json apps/api/
COPY apps/api/src/ apps/api/src/
RUN pnpm --filter './apps/api' --fail-if-no-match build
# pnpm의 node_modules 링크 구조를 유지한 채 API 실행에 필요한 패키지만 배포한다.
RUN --mount=type=cache,id=nest-seed-pnpm,target=$pnpm_config_store_dir,sharing=locked \
    HUSKY=0 pnpm --filter './apps/api' --fail-if-no-match deploy --prod --legacy /workspace/deploy/api

FROM base AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace/apps/api
COPY apps/api/scripts/data/ scripts/data/
COPY --from=build /workspace/deploy/api/package.json ./
COPY --from=build /workspace/deploy/api/node_modules ./node_modules
COPY --from=build /workspace/apps/api/_output/dist/ _output/dist/

COPY --from=build /telemetry/ /telemetry/
RUN ln -s /telemetry/telemetry.mjs telemetry.mjs
USER node

# npm start를 거치면 docker stop의 SIGTERM이 Node에 전달되지 않을 수 있다.
CMD ["node", "--enable-source-maps", "_output/dist/index.js"]
