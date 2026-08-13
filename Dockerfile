# ===== 阶段一：构建 Vue3 前端 =====
FROM node:22-alpine AS frontend-build
WORKDIR /build/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# ===== 阶段二：后端运行时（最终镜像，单容器） =====
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app

# 后端依赖（纯 JS 包，无编译）
COPY package*.json ./
RUN npm ci --omit=dev

# 拷贝后端源码
COPY src/ ./src/

# 拷贝前端构建产物（由 Express 静态托管）
COPY --from=frontend-build /build/frontend/dist ./public

EXPOSE 9527

# --experimental-sqlite: 启用 Node 内置 SQLite（无需安装任何数据库）
CMD ["node", "--experimental-sqlite", "src/index.js"]
