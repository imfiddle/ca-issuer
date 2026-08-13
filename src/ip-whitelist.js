// =============================================
// ip-whitelist.js —— IP 白名单访问控制
//
// 支持的环境变量格式（逗号分隔多个规则）：
//   all                  不限制任何来源（默认）
//   192.168.1.10         单个 IPv4
//   192.168.0.0/24       CIDR 子网（IPv4 / IPv6 都支持）
//   10.0.0.5-10.0.0.20   IPv4 地址段（含两端）
//
// 设计说明：这是整个系统的"门禁"。白名单之外的来源一律 403，
// 因为签发的证书和私钥是敏感数据，绝不能对无门槛开放。
// =============================================

import { isIP } from 'node:net';

// ---- 基础工具：把 IP 转成可比较的形式 ----

/** IPv4 点分十进制 → 32 位无符号整数 */
function ipv4ToInt(ip) {
  return ip
    .split('.')
    .reduce((acc, oct) => (acc << 8) + parseInt(oct, 10), 0) >>> 0;
}

/**
 * IPv6 文本 → 16 字节 Buffer（支持 :: 压缩写法，如 ::1 或 2001:db8::1）
 * 注意：不支持 ipv4-mapped 地址（::ffff:1.2.3.4），内网场景用不到
 */
function ipv6ToBuf(ip) {
  const [head, tail] = ip.split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = tail ? tail.split(':') : [];
  const missing = 8 - headParts.length - tailParts.length; // :: 代表的 0 组数量
  if (missing < 0) throw new Error(`无效的 IPv6 地址: ${ip}`);
  const parts = [...headParts, ...Array(missing).fill('0'), ...tailParts];

  const buf = Buffer.alloc(16);
  parts.forEach((part, i) => buf.writeUInt16BE(parseInt(part || '0', 16), i * 2));
  return buf;
}

/**
 * IPv6 CIDR 前缀匹配：比较前 prefix 位
 * @param {Buffer} ipBuf   待匹配 IP（16 字节）
 * @param {Buffer} netBuf  网段 IP（16 字节）
 * @param {number} prefix  前缀长度 0-128
 */
function ipv6MatchPrefix(ipBuf, netBuf, prefix) {
  const fullBytes = prefix >> 3;      // 完整比较的字节数
  const remainBits = prefix & 7;      // 剩余不满一字节的位数
  for (let i = 0; i < fullBytes; i++) {
    if (ipBuf[i] !== netBuf[i]) return false;
  }
  if (remainBits > 0) {
    const mask = (0xff << (8 - remainBits)) & 0xff;
    if ((ipBuf[fullBytes] & mask) !== (netBuf[fullBytes] & mask)) return false;
  }
  return true;
}

// ---- 三种规则类型的解析与匹配 ----

/** 单个 IP：IPv4 或 IPv6 精确匹配 */
function parseSingle(text) {
  const kind = isIP(text);
  if (kind === 4) {
    const value = ipv4ToInt(text);
    return (ip) => isIP(ip) === 4 && ipv4ToInt(ip) === value;
  }
  if (kind === 6) {
    const value = ipv6ToBuf(text);
    return (ip) => isIP(ip) === 6 && ipv6ToBuf(ip).equals(value);
  }
  throw new Error(`白名单规则不是有效 IP: ${text}`);
}

/** CIDR 子网：192.168.0.0/24 或 2001:db8::/32 */
function parseCidr(text) {
  const parts = text.split('/');
  if (parts.length !== 2 || !/^\d+$/.test(parts[1])) {
    throw new Error(`无效的 CIDR 前缀: ${text}`);
  }
  const [net, prefixStr] = parts;
  const prefix = Number(prefixStr);
  const kind = isIP(net);
  if (kind === 4) {
    if (prefix < 0 || prefix > 32) throw new Error(`无效的 CIDR 前缀: ${text}`);
    const netInt = ipv4ToInt(net);
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (ip) => isIP(ip) === 4 && (ipv4ToInt(ip) & mask) === (netInt & mask);
  }
  if (kind === 6) {
    if (prefix < 0 || prefix > 128) throw new Error(`无效的 CIDR 前缀: ${text}`);
    const netBuf = ipv6ToBuf(net);
    return (ip) => isIP(ip) === 6 && ipv6MatchPrefix(ipv6ToBuf(ip), netBuf, prefix);
  }
  throw new Error(`CIDR 网段不是有效 IP: ${text}`);
}

/** IPv4 地址段：10.0.0.5-10.0.0.20（含两端） */
function parseRange(text) {
  const parts = text.split('-');
  if (parts.length !== 2 || isIP(parts[0].trim()) !== 4 || isIP(parts[1].trim()) !== 4) {
    throw new Error(`无效的地址段（需为 IPv4 且开始 ≤ 结束）: ${text}`);
  }
  const start = ipv4ToInt(parts[0].trim());
  const end = ipv4ToInt(parts[1].trim());
  if (start > end) throw new Error(`无效的地址段（需为 IPv4 且开始 ≤ 结束）: ${text}`);
  return (ip) => isIP(ip) === 4 && {
    v: ipv4ToInt(ip),
  }.v >= start && {
    v: ipv4ToInt(ip),
  }.v <= end;
}

/**
 * 把 IPv4-mapped IPv6（::ffff:1.2.3.4）归一化为 IPv4。
 * 原因：Node 在双栈监听（默认）时，IPv4 连接会显示为 ::ffff:x.x.x.x，
 * 若不转换，纯 IPv4 规则会误判。内网最常见的来源就是这种形式。
 */
function normalizeIp(ip) {
  const m = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip || '');
  return m ? m[1] : ip;
}

/**
 * 根据配置字符串创建"匹配器"函数
 * @param {string} spec 白名单配置（如 "192.168.0.0/24,192.168.1.10" 或 "all"）
 * @returns {(ip: string) => boolean} 传入 IP 返回是否放行
 */
export function createIpMatcher(spec) {
  const raw = (spec || '').trim();
  if (!raw) throw new Error('IP 白名单不能为空；如需明确允许所有来源，请填写 all');
  if (raw === 'all' || raw === '*') return () => true;

  const rules = [];
  for (const part of raw.split(',')) {
    const item = part.trim();
    if (!item) throw new Error('IP 白名单包含空规则');
    if (item.includes('/')) rules.push(parseCidr(item));
    else if (item.includes('-')) rules.push(parseRange(item));
    else rules.push(parseSingle(item));
  }
  return (ip) => rules.some((rule) => rule(normalizeIp(ip)));
}

/**
 * Express 中间件：白名单校验
 * 注意：req.ip 只有在 app.set('trust proxy', ...) 之后才会取 X-Forwarded-For，
 * 否则取 TCP 连接的真实来源 IP（默认行为，内网直连时正确）
 */
export function ipWhitelistMiddleware(match) {
  return (req, res, next) => {
    if (match(req.ip)) return next();
    res.status(403).json({ error: `访问被拒绝：IP ${req.ip} 不在白名单内` });
  };
}
