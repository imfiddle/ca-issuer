// =============================================
// index.js —— 应用入口
//
// 启动流程：
//   1. 校验必填环境变量（MASTER_PASSWORD）
//   2. 初始化 SQLite
//   3. 挂载安全中间件（响应头 / JSON 解析 / IP 白名单）
//   4. 挂载业务路由（/api/*）
//   5. 托管前端构建产物（dist）并支持 SPA 路由回退
// =============================================

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { initDb, migrateLegacyCas, backfillCertCaIds, checkStorageConsistency } from './db.js';
import { createIpMatcher, ipWhitelistMiddleware } from './ip-whitelist.js';
import { getCaStatus } from './ca.js';
import { createCaRouter } from './routes/ca.routes.js';
import { createCertRouter } from './routes/cert.routes.js';
import { createSystemRouter } from './routes/system.routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const config = loadConfig();

// ---- 0. 必填项校验：主密码 ----
// 主密码用于加密/解密根私钥，缺失则无法工作，直接退出
if (!config.masterPassword) {
  console.error('❌ 未设置环境变量 MASTER_PASSWORD（用于加密根私钥）');
  console.error('   生成方式: openssl rand -base64 32');
  process.exit(1);
}

// ---- 1. 初始化数据库（创建目录 + 建表 + 旧版单根 CA 迁移）----
initDb(config.dataDir);
await migrateLegacyCas(config.dataDir);
const caBackfill = backfillCertCaIds(config.dataDir);
if (caBackfill.linked || caBackfill.unknown) {
  console.log(`🔄 历史证书 CA 归属回填: ${caBackfill.linked} 已确认, ${caBackfill.unknown} 未确认`);
}
for (const issue of checkStorageConsistency(config.dataDir)) console.warn(`⚠️ 存储一致性: ${issue}`);

const app = express();

// 当部署在反向代理之后时，正确识别客户端真实 IP（配合 X-Forwarded-For）
if (config.trustedProxies) {
  app.set('trust proxy', config.trustedProxies.split(',').map((item) => item.trim()));
}
app.disable('x-powered-by'); // 隐藏框架标识

// ---- 2. 基础安全响应头（轻量版 helmet）----
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// 请求体解析（JSON，限制 5MB 足够上传证书/私钥）
app.use(express.json({ limit: '5mb' }));

// ---- 3. IP 白名单门禁 ----
// 整个系统的"门禁"：白名单之外的来源一律 403。
// 注意：express 的 req.ip 默认取 TCP 连接来源；启用 trust proxy 后取 XFF
const ipMatch = createIpMatcher(config.allowedIps);
app.use('/api', ipWhitelistMiddleware(ipMatch));

// ---- 4. 业务路由 ----
// ctx: 传给各路由的共享上下文
const ctx = {
  dataDir: config.dataDir,
  masterPassword: config.masterPassword,
  allowedIps: config.allowedIps,
  defaultAlgorithm: config.defaultAlgorithm,
};
app.use('/api/ca', createCaRouter(ctx));
app.use('/api/certs', createCertRouter(ctx));
app.use('/api', createSystemRouter(ctx));

// 健康检查（不经过白名单，供容器探活）
app.get('/health', (req, res) => res.json({ status: 'ok', ts: new Date().toISOString() }));

// ---- 5. 托管前端（Vue3 构建产物）----
// 支持两种位置：
//   - 容器内 /app/public（Dockerfile 把 frontend/dist 拷贝到这里）
//   - 本地开发 frontend/dist（Vite 构建产物）
// 两种情况都不存在时跳过（纯后端开发模式）
const publicDir = [
  path.resolve(__dirname, '../public'),
  path.resolve(__dirname, '../frontend/dist'),
].find((dir) => fs.existsSync(dir));

if (publicDir) {
  app.use(express.static(publicDir));
  // SPA 回退：未匹配 /api 与静态文件的请求一律返回 index.html，
  // 让 vue-router 的 history 模式接管（如刷新 /init 页面）
  app.use((req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });
}

// ---- 6. 启动 ----
app.listen(config.port, config.bindHost, () => {
  const st = getCaStatus(config.dataDir);
  console.log(`🚀 CA 签发系统已启动: http://${config.bindHost}:${config.port}`);
  console.log(`   根 CA 状态: ${st.ready ? '✅ 已就绪' : `❌ ${st.message}`}`);
  console.log(`   IP 白名单: ${config.allowedIps === 'all' ? '不限制 (all)' : config.allowedIps}`);
});
