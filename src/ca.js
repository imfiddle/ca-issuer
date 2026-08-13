// =============================================
// ca.js —— 根 CA 生命周期管理（多根 CA 并存）
// 生成新根 CA / 导入已有根 CA / 切换激活 / 删除 / 状态查询
//
// 关键设计：
// - 支持多根 CA 并存（data/cas/{id}.crt + {id}.key.enc），
//   cas 表记录元数据，active=1 为当前"签发用"根 CA
// - 换 CA / 新增 CA 不影响历史证书记录（旧版"覆盖即作废"已废弃）
// - 根私钥用主密码 + scrypt + AES-256-GCM 加密存储
// - 导入时严格校验"证书↔私钥匹配"和"自签名"
// =============================================

import * as x509 from '@peculiar/x509';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createPrivateKey } from 'node:crypto';
import { encryptSecret } from './crypto.js';
import { getAlgorithm, ROOT_ALGORITHM_NAMES } from './algorithms.js';
import { getDb, audit } from './db.js';
import { derToPem, randomSerial, buffersEqual, checkDays, randomId } from './utils.js';
import { publishExclusive, removeIfExists } from './storage.js';

/** 根 CA 文件存储目录（相对 dataDir） */
const CAS_DIR = 'cas';
export const MAX_CA_COUNT = 3;
const MISSING_KEY_USAGE_WARNING = '该根 CA 缺少 Key Usage 扩展，已按旧证书兼容模式导入；建议后续更换为包含 keyCertSign 的规范根 CA。';

function describeKeyAlgorithm(certificatePem, storedAlgorithm) {
  if (storedAlgorithm !== 'imported') {
    return getAlgorithm(storedAlgorithm).label;
  }

  const publicKey = new crypto.X509Certificate(certificatePem).publicKey;
  if (publicKey.asymmetricKeyType === 'rsa') {
    return `RSA ${publicKey.asymmetricKeyDetails?.modulusLength || ''}`.trim();
  }
  if (publicKey.asymmetricKeyType === 'ec') {
    const curveNames = {
      prime256v1: 'P-256',
      secp384r1: 'P-384',
      secp521r1: 'P-521',
    };
    const curve = publicKey.asymmetricKeyDetails?.namedCurve;
    return `ECDSA ${curveNames[curve] || curve || ''}`.trim();
  }
  return publicKey.asymmetricKeyType || '算法未知';
}

/** 某根 CA 的文件路径 */
export function caPaths(dataDir, id) {
  return {
    cert: path.join(dataDir, CAS_DIR, `${id}.crt`),
    keyEnc: path.join(dataDir, CAS_DIR, `${id}.key.enc`),
  };
}

/** 生成新的根 CA ID（128 位随机值，避免碰撞与覆盖） */
function newCaId() {
  return `ca_${randomId(32)}`;
}

function transaction(fn) {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function textField(value, label, max, required = false) {
  if (value == null || value === '') {
    if (required) throw new Error(`${label}不能为空`);
    return '';
  }
  if (typeof value !== 'string') throw new Error(`${label}必须是文本`);
  const result = value.trim();
  if (required && !result) throw new Error(`${label}不能为空`);
  if (result.length > max) throw new Error(`${label}不能超过 ${max} 个字符`);
  return result;
}

function assertCaCapacity() {
  const count = getDb().prepare('SELECT COUNT(*) AS n FROM cas WHERE deleted = 0').get().n;
  if (count >= MAX_CA_COUNT) {
    throw new Error(`根 CA 数量已达到上限（最多 ${MAX_CA_COUNT} 个），请先切换并删除不再使用的 CA`);
  }
}

// ---- cas 表操作 ----

function insertCa(id, { subject, algorithm, notBefore, notAfter }) {
  // 新根 CA 默认激活：先取消其他所有 CA 的激活（保证只有一个 active=1）
  getDb().prepare('UPDATE cas SET active = 0').run();
  getDb()
    .prepare(
      'INSERT INTO cas (id, subject, algorithm, created_at, not_before, not_after, active) VALUES (?, ?, ?, ?, ?, ?, 1)'
    )
    .run(id, subject, algorithm, new Date().toISOString(), notBefore.toISOString(), notAfter.toISOString());
}

/** 把指定根 CA 设为激活（其他全部取消） */
export function setActiveCa(dataDir, id) {
  transaction(() => {
    getDb().prepare('UPDATE cas SET active = 0').run();
    getDb().prepare('UPDATE cas SET active = 1 WHERE id = ? AND deleted = 0').run(id);
  });
}

/** 获取当前激活的根 CA 记录（无则 null） */
export function getActiveCa() {
  return getDb().prepare('SELECT * FROM cas WHERE active = 1 AND deleted = 0').get() || null;
}

/** 根 CA 列表（含剩余天数，按创建时间倒序） */
export function listCas() {
  const rows = getDb().prepare(`
    SELECT cas.*,
      (SELECT COUNT(*) FROM certs WHERE certs.ca_id = cas.id) AS issued_count
    FROM cas
    WHERE deleted = 0
    ORDER BY created_at DESC
  `).all();
  return rows.map((r) => ({
    id: r.id,
    subject: r.subject,
    algorithm: r.algorithm,
    notBefore: r.not_before,
    notAfter: r.not_after,
    active: r.active === 1,
    issuedCount: r.issued_count,
    remainingDays: Math.max(0, Math.floor((new Date(r.not_after).getTime() - Date.now()) / 86400000)),
  }));
}

// ---- 生成 / 导入 ----

/**
 * 生成全新的根 CA（新增并激活）
 * @param {object} input { algorithm, days, commonName, org, country }
 * @param {object} ctx { dataDir, masterPassword }
 */
export async function generateRootCa(input, ctx) {
  const { dataDir, masterPassword } = ctx;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('请求内容格式无效');
  const { days } = input;
  const algorithm = input.algorithm || 'ecdsa-p384';

  assertCaCapacity();
  const cn = textField(input.commonName, '根 CA 名称 (CN)', 64, true);
  const org = textField(input.org, '组织名称 (O)', 128);
  const state = textField(input.state, '省份 (ST)', 128);
  const locality = textField(input.locality, '城市 (L)', 128);
  const country = textField(input.country, '国家 (C)', 2);
  if (country && !/^[A-Za-z]{2}$/.test(country)) throw new Error('国家 (C) 必须是两个英文字母');
  // 有效期校验：正整数天，且到期日不超过 9999-12-31（ASN.1 惯例上限）
  const daysCheck = checkDays(days);
  if (!daysCheck.ok) throw new Error(daysCheck.error);
  const d = daysCheck.days;
  if (!ROOT_ALGORITHM_NAMES.includes(algorithm)) {
    throw new Error('生成根 CA 仅支持 RSA 4096 或 ECDSA P-384');
  }
  const alg = getAlgorithm(algorithm);

  // ---- 1. 生成根密钥对 ----
  const keys = await crypto.subtle.generateKey(alg.generateKey, true, ['sign', 'verify']);

  // ---- 2. 组装主题 DN（按标准顺序：C > ST > L > O > CN）----
  const nameParts = [];
  if (country) nameParts.push({ C: [country.toUpperCase()] });
  if (state) nameParts.push({ ST: [state] });
  if (locality) nameParts.push({ L: [locality] });
  if (org) nameParts.push({ O: [org] });
  nameParts.push({ CN: [cn] });
  const name = new x509.Name(nameParts);
  const dn = name.toString();

  const notBefore = new Date(Date.now() - 5 * 60 * 1000);
  const notAfter = new Date(Date.now() + d * 86400000);

  // ---- 3. 构建自签名根证书 ----
  // createSelfSigned: subject = issuer = name，用同一把密钥对自签
  const rootCert = await x509.X509CertificateGenerator.createSelfSigned({
    name,
    keys,
    serialNumber: randomSerial(),
    notBefore,
    notAfter,
    signingAlgorithm: alg.signAlg, // WebCrypto 算法对象（@peculiar/x509 兼容）
    extensions: [
      // 根 CA：cA=true，critical
      new x509.BasicConstraintsExtension(true, undefined, true),
      // 根 CA 的 KeyUsage：签发证书 + 签发 CRL
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
      // 主题密钥标识（证书链校验用）：SKI = 公钥的 SHA-1 哈希
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });

  const certPem = rootCert.toString('pem');
  const privPem = derToPem(await crypto.subtle.exportKey('pkcs8', keys.privateKey), 'PRIVATE KEY');

  // ---- 4. 写盘：证书明文 + 私钥加密（权限 600）----
  const id = newCaId();
  const paths = caPaths(dataDir, id);
  const encryptedKey = await encryptSecret(privPem, masterPassword);
  let certPublished = false;
  let keyPublished = false;
  try {
    transaction(() => {
      insertCa(id, { subject: dn, algorithm, notBefore, notAfter });
      publishExclusive(paths.cert, certPem, 0o644);
      certPublished = true;
      publishExclusive(paths.keyEnc, encryptedKey, 0o600);
      keyPublished = true;
    });
  } catch (err) {
    if (certPublished) removeIfExists(paths.cert);
    if (keyPublished) removeIfExists(paths.keyEnc);
    throw err;
  }
  audit('generate_ca', cn, ctx.ip, ctx.ua);

  return {
    success: true,
    id,
    privateKeyPem: privPem, // 仅随生成响应一次性交付，后续接口不提供导出
    subject: dn,
    notBefore: notBefore.toISOString(),
    notAfter: notAfter.toISOString(),
    serial: rootCert.serialNumber,
  };
}

/**
 * 导入已有根证书 + 私钥（新增并激活）
 * 校验：证书与私钥匹配、有效自签名、CA 用途、有效期与算法强度
 * @param {object} input { certificate, privateKey }
 * @param {object} ctx { dataDir, masterPassword }
 */
export async function importRootCa(input, ctx) {
  const { dataDir, masterPassword } = ctx;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('请求内容格式无效');
  const { certificate, privateKey } = input;

  if (typeof certificate !== 'string' || typeof privateKey !== 'string' || !certificate.trim() || !privateKey.trim()) {
    throw new Error('请同时提供 PEM 文本格式的根证书与根私钥');
  }
  if (certificate.length > 1024 * 1024 || privateKey.length > 1024 * 1024) throw new Error('根证书或私钥内容过大');
  assertCaCapacity();

  // ---- 1. 解析证书 ----
  let cert;
  try {
    cert = new x509.X509Certificate(certificate.trim());
  } catch {
    throw new Error('根证书格式无效，请提供 PEM 格式证书');
  }

  // ---- 2. 解析私钥（支持 RSA/EC、PKCS8/传统格式）----
  let keyObj;
  try {
    keyObj = createPrivateKey(privateKey.trim());
  } catch {
    throw new Error('根私钥格式无效，请提供 PEM 格式私钥');
  }

  // ---- 3. 公钥匹配校验：证书公钥 vs 私钥派生公钥 ----
  const certPubDer = cert.publicKey.rawData;
  const derivedPub = crypto.createPublicKey(keyObj).export({ type: 'spki', format: 'der' });
  if (!buffersEqual(certPubDer, derivedPub)) {
    throw new Error('根证书与私钥不匹配（公钥不一致）');
  }

  // ---- 4. 密钥与签名算法安全性校验 ----
  const keyType = keyObj.asymmetricKeyType;
  if (keyType === 'rsa') {
    const modulusLength = keyObj.asymmetricKeyDetails?.modulusLength || 0;
    if (modulusLength < 2048) throw new Error('不支持低于 RSA 2048 的根 CA 私钥');
  } else if (keyType === 'ec') {
    const curve = keyObj.asymmetricKeyDetails?.namedCurve;
    if (!['prime256v1', 'secp384r1', 'secp521r1'].includes(curve)) {
      throw new Error(`不支持的根 CA 椭圆曲线: ${curve || 'unknown'}`);
    }
  } else {
    throw new Error(`不支持的根 CA 私钥类型: ${keyType || 'unknown'}`);
  }

  const signatureHash = cert.signatureAlgorithm?.hash?.name?.toUpperCase();
  if (!['SHA-256', 'SHA-384', 'SHA-512'].includes(signatureHash)) {
    throw new Error(`不支持或过弱的根 CA 签名哈希: ${signatureHash || 'unknown'}`);
  }

  // ---- 5. 自签名校验：subject=issuer，且证书签名可由自身公钥验证 ----
  const nativeCert = new crypto.X509Certificate(certificate.trim());
  if (cert.subject.toString() !== cert.issuer.toString() || !nativeCert.verify(nativeCert.publicKey)) {
    throw new Error('该证书不是有效的自签名根 CA 证书');
  }

  // ---- 6. CA 用途校验：必须明确声明 CA:TRUE 与 keyCertSign ----
  const basicConstraints = cert.getExtension(x509.BasicConstraintsExtension);
  if (!basicConstraints?.ca) {
    throw new Error('根 CA 证书必须包含 Basic Constraints: CA=TRUE');
  }
  const keyUsage = cert.getExtension(x509.KeyUsagesExtension);
  if (keyUsage && !(keyUsage.usages & x509.KeyUsageFlags.keyCertSign)) {
    throw new Error('根 CA 证书的 Key Usage 必须包含 keyCertSign');
  }
  const warnings = keyUsage ? [] : [MISSING_KEY_USAGE_WARNING];

  // ---- 7. 有效期校验：不能导入尚未生效或已经过期的 CA ----
  const now = Date.now();
  if (cert.notBefore.getTime() > now) {
    throw new Error(`根 CA 证书尚未生效（生效时间: ${cert.notBefore.toISOString()}）`);
  }
  if (cert.notAfter.getTime() <= now) {
    throw new Error(`根 CA 证书已过期（过期时间: ${cert.notAfter.toISOString()}）`);
  }

  // ---- 8. 写盘（新增，不动其他根 CA 与历史证书）----
  const id = newCaId();
  const paths = caPaths(dataDir, id);
  const encryptedKey = await encryptSecret(privateKey.trim(), masterPassword);
  let certPublished = false;
  let keyPublished = false;
  try {
    transaction(() => {
      insertCa(id, {
        subject: cert.subject.toString(), algorithm: 'imported',
        notBefore: cert.notBefore, notAfter: cert.notAfter,
      });
      publishExclusive(paths.cert, certificate.trim() + '\n', 0o644);
      certPublished = true;
      publishExclusive(paths.keyEnc, encryptedKey, 0o600);
      keyPublished = true;
    });
  } catch (err) {
    if (certPublished) removeIfExists(paths.cert);
    if (keyPublished) removeIfExists(paths.keyEnc);
    throw err;
  }
  audit('import_ca', cert.subject.toString(), ctx.ip, ctx.ua);

  return {
    success: true,
    id,
    subject: cert.subject.toString(),
    notBefore: cert.notBefore.toISOString(),
    notAfter: cert.notAfter.toISOString(),
    serial: cert.serialNumber,
    warnings,
  };
}

// ---- 切换 / 删除 ----

/**
 * 切换当前激活的根 CA（签发将使用该 CA）
 */
export function activateCa(dataDir, id) {
  const row = getDb().prepare('SELECT id FROM cas WHERE id = ? AND deleted = 0').get(id);
  if (!row) throw new Error('根 CA 不存在');
  setActiveCa(dataDir, id);
  audit('activate_ca', id, '', '');
  return { success: true, id };
}

/**
 * 删除根 CA（文件删除，数据库保留隐藏墓碑供历史证书显示签发者）
 * 安全限制：不能删除当前激活的根 CA（需先切换到其他 CA）
 */
export function deleteCa(dataDir, id) {
  const row = getDb().prepare('SELECT * FROM cas WHERE id = ? AND deleted = 0').get(id);
  if (!row) throw new Error('根 CA 不存在');
  if (row.active === 1) throw new Error('不能删除当前激活的根 CA，请先切换到其他根 CA');

  const paths = caPaths(dataDir, id);
  const staged = [];
  try {
    for (const file of [paths.cert, paths.keyEnc]) {
      if (!fs.existsSync(file)) continue;
      const moved = `${file}.deleting-${randomId(16)}`;
      fs.renameSync(file, moved);
      staged.push([file, moved]);
    }
    transaction(() => getDb().prepare('UPDATE cas SET active = 0, deleted = 1 WHERE id = ?').run(id));
  } catch (err) {
    for (const [file, moved] of staged.reverse()) if (fs.existsSync(moved)) fs.renameSync(moved, file);
    throw err;
  }
  for (const [, moved] of staged) removeIfExists(moved);
  audit('delete_ca', id, '', '');
  return { success: true, id };
}

// ---- 状态查询 ----

/**
 * 查询系统根 CA 状态（每次请求实时读盘校验，不缓存）
 * @returns {object} { ready, reason?, info?, casList }
 */
export function getCaStatus(dataDir) {
  const active = getActiveCa();
  const casList = listCas();

  if (!active) {
    return { ready: false, reason: 'NO_CA', message: '根 CA 未初始化', casList };
  }

  try {
    const paths = caPaths(dataDir, active.id);
    if (!fs.existsSync(paths.cert)) {
      return { ready: false, reason: 'NO_CA', message: '激活的根证书文件缺失', casList };
    }
    const certificatePem = fs.readFileSync(paths.cert, 'utf8');
    const cert = new x509.X509Certificate(certificatePem);
    const info = {
      id: active.id,
      subject: cert.subject.toString(),
      issuer: cert.issuer.toString(),
      notBefore: cert.notBefore.toISOString(),
      notAfter: cert.notAfter.toISOString(),
      serial: cert.serialNumber,
      keyAlgorithm: describeKeyAlgorithm(certificatePem, active.algorithm),
      signatureAlgorithm: cert.signatureAlgorithm?.name || 'unknown',
      signatureHash: cert.signatureAlgorithm?.hash?.name || 'unknown',
      warnings: cert.getExtension(x509.KeyUsagesExtension) ? [] : [MISSING_KEY_USAGE_WARNING],
    };

    if (new Date(cert.notAfter) <= new Date()) {
      return { ready: false, reason: 'EXPIRED', message: '根证书已过期', info, casList };
    }
    if (!fs.existsSync(paths.keyEnc)) {
      return { ready: false, reason: 'NO_KEY', message: '根私钥文件缺失', info, casList };
    }

    return { ready: true, info, casList };
  } catch (err) {
    return { ready: false, reason: 'INVALID', message: `根证书无法解析: ${err.message}`, casList };
  }
}
