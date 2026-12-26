# AiBAR Cloud 私有化部署 · Dockerfile
#
# 目标：让学校/区教育局能在**内网**里跑起一套 AiBAR 云端，
# 数据（账号、场景库、校本资料、用量）全部留在校内，不出网。
#
# 为什么带 MySQL 而不是用 SQLite：
#   线上这套用的是 MySQL，方言用到 ON DUPLICATE KEY / information_schema / NOW() 等特性，
#   改成 SQLite 意味着要维护一套方言适配层 —— 那是长期负债。
#   与其改代码，不如把 MySQL 一起装进容器：**代码零改动**，部署更简单。
#
# 构建：docker build -t aibar-cloud:fix21 .
# 运行：docker run -d --name aibar-cloud -p 3001:3001 --env-file .env aibar-cloud:fix21

FROM node:22-bookworm-slim

# mysql2 是纯 JS 驱动，但迁移脚本与某些运维操作需要 mysql client
RUN apt-get update \
  && apt-get install -y --no-install-recommends default-mysql-client ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 先装依赖（利用层缓存：只有 package.json 变了才重装）
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY public ./public

# 非 root 运行：容器逃逸时权限面更小
RUN useradd --system --uid 10001 --create-home aibar \
  && chown -R aibar:aibar /app
USER aibar

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# 启动前先跑迁移（幂等，可重复执行）
CMD ["sh", "-c", "node src/migrate.js && node src/server.js"]
