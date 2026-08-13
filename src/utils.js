// =============================================
// utils.js —— 通用小工具
// PEM 转换 / 序列号生成 / CN 类型识别 / 输入校验
// =============================================

import crypto from 'node:crypto';
import { isIP } from 'node:net';

/**
 * DER 二进制 → PEM 文本（按 64 字符一行换行）
 * @param {Uint8Array|Buffer} der
 * @param {string} label 如 'PRIVATE KEY' / 'CERTIFICATE'
 */
export function derToPem(der, label) {
  const b64 = Buffer.from(der).toString('base64');
  const lines = b64.match(/.{1,64}/g).join('\n');
  return `-----BEGIN ${label}-----\n${lines}\n-----END ${label}-----\n`;
}

/**
 * PEM 文本 → DER 二进制
 * 从 PEM 中提取 base64 主体并解码，兼容 \r\n 换行
 */
export function pemToDer(pem) {
  const b64 = pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  return Buffer.from(b64, 'base64');
}

/**
 * 生成证书序列号（16 位随机 hex）
 * 关键细节：把最高位置 0，保证 DER INTEGER 被解析为正数（避免浏览器拒绝）
 */
export function randomSerial() {
  const buf = crypto.randomBytes(8);
  buf[0] &= 0x7f; // 最高位置 0 → 正数
  if (buf[0] === 0) buf[0] = 1; // 避免全 0（序列号 0 非法）
  return buf.toString('hex');
}

/**
 * 证书到期日的硬上限：9999-12-31
 * ASN.1 GeneralizedTime 可表示任意年份，但 X.509 惯例以 9999-12-31 为界。
 * 不做固定天数上限（如 100 年），只约束"到期日不能超过这一天"。
 */
export const MAX_NOT_AFTER = new Date('9999-12-31T23:59:59.999Z');

/**
 * 校验有效期天数（正整数），并确保到期日不晚于 9999-12-31
 * @param {number|string} days 用户输入的天数
 * @returns {{ok: boolean, days?: number, notAfter?: Date, error?: string}}
 */
export function checkDays(days) {
  if ((typeof days !== 'number' && typeof days !== 'string') ||
      (typeof days === 'string' && !/^\d+$/.test(days.trim()))) {
    return { ok: false, error: '有效期需为不小于 1 的整数天' };
  }
  const d = Number(days);
  if (!Number.isSafeInteger(d) || d < 1) {
    return { ok: false, error: '有效期需为不小于 1 的整数天' };
  }
  const notAfter = new Date(Date.now() + d * 86400000);
  // 注意：天数过大可能超出 JS Date 可表示范围（约 ±27 万年）变成 Invalid Date，
  // 此时 NaN 比较会静默通过，必须显式校验有效性
  if (Number.isNaN(notAfter.getTime()) || notAfter > MAX_NOT_AFTER) {
    return { ok: false, error: `有效期过长：到期日不能晚于 ${MAX_NOT_AFTER.toISOString().slice(0, 10)}` };
  }
  return { ok: true, days: d, notAfter };
}

/** 生成 N 位随机 hex ID（用于证书文件名） */
export function randomId(len = 8) {
  return crypto.randomBytes(Math.ceil(len / 2)).toString('hex').slice(0, len);
}

/**
 * 生成证书 ID（文件名前缀）：20260807_133000_my_host_ab12cd34
 * @param {string} cn 通用名称
 */
export function makeCertId(cn) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const safeCn = cn.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 40); // 非法字符转下划线，防路径穿越
  return `${ts}_${safeCn}_${randomId(8)}`;
}

/**
 * 判断通用名称的类型：IPv4 / IPv6 / 域名
 * 用途：决定把 CN 写入 SAN 的 IP: 条目还是 DNS: 条目
 * （浏览器只认 SAN，CN 里写什么都无效，所以类型判断必须准确）
 */
export function detectNameType(cn) {
  if (isIP(cn) === 4) return 'ip4';
  if (isIP(cn) === 6) return 'ip6';
  return 'dns';
}

/** 校验 DNS 名称（允许局域网单标签主机名和 *. 通配符前缀） */
export function isValidDomain(d) {
  if (typeof d !== 'string' || d.length < 1 || d.length > 253) return false;
  const name = d.startsWith('*.') ? d.slice(2) : d;
  if (!name || name.includes('*') || !/[a-zA-Z]/.test(name)) return false;
  return name.split('.').every((label) =>
    /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label)
  );
}

/** 校验是否为合法 IP（IPv4 或 IPv6） */
export function isValidIp(ip) {
  return isIP(ip) !== 0;
}

/** 二进制内容比较（用于证书与私钥公钥匹配校验） */
export function buffersEqual(a, b) {
  const ba = Buffer.isBuffer(a) ? a : Buffer.from(a);
  const bb = Buffer.isBuffer(b) ? b : Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
