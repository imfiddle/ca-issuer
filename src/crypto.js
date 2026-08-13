// =============================================
// crypto.js —— 密钥派生与对称加解密
//
// 设计要点（对比旧版的关键改进）：
// 1. 密钥派生用 scrypt（比旧版 PBKDF2 更抗 GPU 暴力破解，Node 内置）
// 2. 对称加密用 AES-256-GCM（认证加密：密文被篡改会立刻报错，旧版 CBC 做不到）
// 3. 文件格式带"魔数 + 版本号"，将来算法升级能自动识别旧格式
// 4. 解密失败只抛异常，绝不自动重建密钥（旧版"解密失败就换新主密钥"
//    导致历史私钥全部作废的自毁 bug，在这里被彻底修复）
// =============================================

import { scrypt as scryptCb, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scryptCb);

// ---- 文件格式（二进制布局）----
// [魔数 4B "CAK1"][版本 1B][scrypt盐 16B][IV 12B][GCM认证标签 16B][密文...]
const MAGIC = Buffer.from('CAK1', 'utf8');
const VERSION = 1;
const SALT_LEN = 16;
const IV_LEN = 12;   // GCM 推荐 12 字节
const TAG_LEN = 16;
const KEY_LEN = 32;  // AES-256 密钥 32 字节
const HEADER_LEN = 4 + 1 + SALT_LEN + IV_LEN + TAG_LEN;

// scrypt 参数：N=16384, r=8 → 内存约 16MB，单次派生几十毫秒
// 参数越大越难暴力破解，但每次解密也越慢，这是"故意的慢"
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 };

/**
 * 用主密码加密一段文本（如 PEM 私钥）
 * @param {string} plaintext 明文
 * @param {string} password  主密码
 * @returns {Buffer} 自包含的密文（含盐/IV/认证标签/版本）
 */
export async function encryptSecret(plaintext, password) {
  const salt = randomBytes(SALT_LEN);
  const key = await scryptAsync(password, salt, KEY_LEN, SCRYPT_OPTS);
  const iv = randomBytes(IV_LEN);

  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag(); // GCM 认证标签：解密时校验完整性

  return Buffer.concat([MAGIC, Buffer.from([VERSION]), salt, iv, tag, ciphertext]);
}

/**
 * 用主密码解密（encryptSecret 的逆操作）
 * @param {Buffer} buffer   密文
 * @param {string} password 主密码
 * @returns {Buffer} 明文
 * @throws 密码错误 / 格式非法 / 密文被篡改时抛错（绝不静默处理）
 */
export async function decryptSecret(buffer, password) {
  // 1. 校验魔数：防止把无关文件当成密文来解
  if (buffer.length < HEADER_LEN || !buffer.subarray(0, 4).equals(MAGIC)) {
    throw new Error('不是有效的加密文件（魔数不匹配）');
  }

  // 2. 校验版本：为将来的算法升级留后路
  const version = buffer[4];
  if (version !== VERSION) {
    throw new Error(`不支持的加密格式版本: ${version}`);
  }

  // 3. 按布局拆出各部分
  const salt = buffer.subarray(5, 5 + SALT_LEN);
  const iv = buffer.subarray(5 + SALT_LEN, 5 + SALT_LEN + IV_LEN);
  const tag = buffer.subarray(5 + SALT_LEN + IV_LEN, HEADER_LEN);
  const ciphertext = buffer.subarray(HEADER_LEN);

  // 4. 派生密钥并解密（GCM 校验：密码错 / 篡改都会在这里抛错）
  const key = await scryptAsync(password, salt, KEY_LEN, SCRYPT_OPTS);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);

  // 解密失败会抛出异常，由上层处理（这里绝不做任何"自动修复"）
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
