// =============================================
// config.js —— 环境变量集中解析
// 所有配置都从这里读取，避免散落在各个模块里
// =============================================

import { SERVER_ALGORITHM_NAMES } from './algorithms.js';
import { isIP } from 'node:net';
import fs from 'node:fs';

function exactPort(value) {
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error(`PORT 必须是 1-65535 的整数: ${value}`);
  }
  return Number(value);
}

export function loadConfig() {
  const defaultAlgorithm = process.env.DEFAULT_ALGORITHM ?? 'ecdsa-p256';
  if (!SERVER_ALGORITHM_NAMES.includes(defaultAlgorithm)) {
    throw new Error(`DEFAULT_ALGORITHM 不受支持: ${defaultAlgorithm}`);
  }
  const trustedProxies = (process.env.TRUSTED_PROXIES || '').trim();
  if (process.env.TRUST_PROXY === 'true' && !trustedProxies) {
    throw new Error('TRUST_PROXY=true 已停用；请用 TRUSTED_PROXIES 明确填写可信代理 IP 或 CIDR');
  }
  // 容器未显式配置时监听所有网卡；直接运行未配置时仅监听本机。
  const defaultBindHost = fs.existsSync('/.dockerenv') ? '0.0.0.0' : '127.0.0.1';
  const bindHost = process.env.BIND_HOST || defaultBindHost;
  if (isIP(bindHost) === 0) throw new Error(`BIND_HOST 必须是 IPv4 或 IPv6 地址: ${bindHost}`);
  return {
    // Web 服务端口（容器内默认 9527，宿主端口由 docker-compose 映射）
    port: exactPort(process.env.PORT ?? '9527'),
    bindHost,

    // 数据目录（容器内 /data，宿主机挂载卷，重启不丢数据）
    dataDir: process.env.DATA_DIR || '/data',

    // 主密码：用于加密/解密根私钥（必填，缺失则启动失败）
    // 注意：这不是"登录密码"，而是加密密钥的种子，类似保险箱密码
    masterPassword: process.env.MASTER_PASSWORD || '',

    // IP 白名单：all 或 逗号分隔的 单IP/CIDR/地址段
    allowedIps: process.env.ALLOWED_IPS ?? 'all',

    // 默认 TLS 服务器证书算法：ecdsa-p256 | rsa-2048
    defaultAlgorithm,

    // 明确信任的反向代理地址（逗号分隔 IP/CIDR）；为空时不信任 X-Forwarded-For
    trustedProxies,
  };
}
