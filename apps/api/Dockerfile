# SoB API 이미지. 레포 맨 위에서: docker build -f apps/api/Dockerfile -t sob-api .
FROM node:24-alpine AS build
WORKDIR /repo
RUN npm install -g pnpm@12.26.0
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/contract packages/contract
COPY apps/api apps/api
RUN pnpm install --frozen-lockfile --filter @sob/api... \
 && pnpm --filter @sob/contract --filter @sob/api run build \
 && pnpm --filter @sob/api deploy --legacy --prod /out

FROM node:24-alpine
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3400
WORKDIR /app
COPY --from=build /out/node_modules node_modules
COPY --from=build /out/dist dist
COPY --from=build /out/drizzle drizzle
COPY --from=build /out/package.json package.json
USER node
CMD ["node", "--max-old-space-size=96", "dist/main.js"]
