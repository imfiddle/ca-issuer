// =============================================
// signer.js —— 证书签发引擎
//
// 全部密码学操作由 node:crypto + @peculiar/x509 完成，
// 不调用任何外部命令（零 shell 依赖）。
//
// 核心安全设计：
// 1. 根私钥解密后只存在于内存，直接用于签名，全程不落盘
// 2. 终端证书私钥"签发即返回"：随响应交付给用户后，服务器端不保存
// 3. 有效期受根证书剩余有效期约束
// =============================================

import * as x509 from '@peculiar/x509';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createPrivateKey } from 'node:crypto';
import { decryptSecret } from './crypto.js';
import { getAlgorithm, SERVER_ALGORITHM_NAMES, CODE_SIGNING_ALGORITHM_NAMES } from './algorithms.js';
import { getDb } from './db.js';
import { derToPem, randomSerial, makeCertId, detectNameType, isValidDomain, isValidIp, checkDays } from './utils.js';
import { getActiveCa, caPaths } from './ca.js';
import { publishExclusive, removeIfExists } from './storage.js';

const MAX_SAN_ENTRIES = 50;
const MAX_TLS_DAYS = 825;

function stringArray(value, label) {
  if (!Array.isArray(value)) throw new Error(`${label}必须是数组`);
  return value.map((item) => {
    if (typeof item !== 'string') throw new Error(`${label}只能包含文本`);
    return item.trim();
  }).filter(Boolean);
}

/**
 * 把任意 PEM 私钥（RSA/EC，PKCS8/传统格式均可）转为 CryptoKey
 * 返回 { key, signAlg }，signAlg 是 @peculiar/x509 的签名算法
 */
async function importPrivateKey(pem) {
  // node:crypto 的 createPrivateKey 能自动识别 RSA/EC 和多种 PEM 格式，
  // 比手写 ASN.1 解析可靠得多
  const keyObj = createPrivateKey(pem);
  const kt = keyObj.asymmetricKeyType; // 'rsa' | 'ec'

  if (kt === 'rsa') {
    const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const der = keyObj.export({ type: 'pkcs8', format: 'der' });
    const key = await crypto.subtle.importKey('pkcs8', der, alg, false, ['sign']);
    // signingAlgorithm 直接使用 WebCrypto 算法对象（@peculiar/x509 兼容）
    return { key, signAlg: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } };
  }

  if (kt === 'ec') {
    // WebCrypto 用 "P-256" 这类名字，而 node 给的是 "prime256v1" 等 OID 名
    const curveMap = {
      prime256v1: 'P-256',
      secp384r1: 'P-384',
      secp521r1: 'P-521',
    };
    const curve = keyObj.asymmetricKeyDetails.namedCurve;
    const namedCurve = curveMap[curve];
    if (!namedCurve) throw new Error(`不支持的椭圆曲线: ${curve}`);
    const alg = { name: 'ECDSA', namedCurve };
    const hash = namedCurve === 'P-384' ? 'SHA-384' : namedCurve === 'P-521' ? 'SHA-512' : 'SHA-256';
    const der = keyObj.export({ type: 'pkcs8', format: 'der' });
    const key = await crypto.subtle.importKey('pkcs8', der, alg, false, ['sign']);
    return { key, signAlg: { name: 'ECDSA', hash } };
  }

  throw new Error(`不支持的私钥类型: ${kt}`);
}

/**
 * 签发 TLS 或软件代码签名证书（核心流程）
 * @param {object} input { type, commonName, organization, sanDomains[], sanIPs[], days, algorithm, note }
 * @param {object} ctx { dataDir, masterPassword }
 * @returns {object} { certId, certificatePem, privateKeyPem, serial, notBefore, notAfter }
 */
export async function signCertificate(input, ctx) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('请求内容格式无效');
  const { commonName, days } = input;
  const type = input.type || 'tls';
  if (!['tls', 'code-signing'].includes(type)) throw new Error(`不支持的证书类型: ${type}`);
  const isTls = type === 'tls';
  const algorithm = isTls
    ? (input.algorithm || ctx.defaultAlgorithm || 'ecdsa-p256')
    : (input.algorithm || 'rsa-2048');
  const { dataDir, masterPassword } = ctx;

  // ---- 0. 输入校验（前后端双重校验，这里兜底）----
  const cnLabel = isTls ? '通用名称 (CN)' : '软件发布者名称 (CN)';
  if (typeof commonName !== 'string' || !commonName.trim()) throw new Error(`${cnLabel}不能为空`);
  const cn = commonName.trim();
  if (cn.length > (isTls ? 253 : 128)) throw new Error(`${cnLabel}不能超过 ${isTls ? 253 : 128} 个字符`);

  const organization = typeof input.organization === 'string' ? input.organization.trim() : '';
  if (organization.length > 128) throw new Error('组织名称 (O) 不能超过 128 个字符');
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (note.length > 200) throw new Error('备注不能超过 200 个字符');

  const sanDomains = isTls ? stringArray(input.sanDomains ?? [], 'SAN 域名') : [];
  const sanIPs = isTls ? stringArray(input.sanIPs ?? [], 'SAN IP') : [];
  if (1 + sanDomains.length + sanIPs.length > MAX_SAN_ENTRIES) {
    throw new Error(`SAN 条目不能超过 ${MAX_SAN_ENTRIES} 个`);
  }

  const cnType = isTls ? detectNameType(cn) : null;
  if (isTls && cnType === 'dns' && !isValidDomain(cn)) {
    throw new Error(`通用名称必须是合法 IP、域名或含字母的局域网主机名: ${cn}`);
  }

  // 校验额外域名
  for (const d of sanDomains) {
    if (!isValidDomain(d)) throw new Error(`无效的域名: ${d}`);
  }
  // 校验额外 IP
  for (const ip of sanIPs) {
    if (ip.length > 45 || !isValidIp(ip)) throw new Error(`无效的 IP 地址: ${ip}`);
  }

  // 有效期校验：正整数天，且到期日不超过 9999-12-31；
  // 实际还受"不超过根证书剩余有效期"约束（下方第 2 步校验）
  const daysCheck = checkDays(days);
  if (!daysCheck.ok) throw new Error(daysCheck.error);
  const d = daysCheck.days;
  if (isTls && d > MAX_TLS_DAYS) {
    throw new Error(`TLS 证书有效期不能超过 ${MAX_TLS_DAYS} 天`);
  }

  const allowedAlgorithms = isTls ? SERVER_ALGORITHM_NAMES : CODE_SIGNING_ALGORITHM_NAMES;
  if (!allowedAlgorithms.includes(algorithm)) {
    throw new Error(`${isTls ? 'TLS' : '软件签名'}证书不支持的算法: ${algorithm}`);
  }
  const alg = getAlgorithm(algorithm);

  // ---- 1. 读取激活根证书 + 解密根私钥（仅内存）----
  const active = getActiveCa();
  if (!active) throw new Error('根 CA 未初始化，请先完成初始化');
  const { cert: caCertPath, keyEnc: caKeyPath } = caPaths(dataDir, active.id);
  if (!fs.existsSync(caCertPath) || !fs.existsSync(caKeyPath)) {
    throw new Error('根 CA 未初始化，请先完成初始化');
  }

  const rootCert = new x509.X509Certificate(fs.readFileSync(caCertPath, 'utf8'));

  // 根证书过期检查
  if (new Date(rootCert.notAfter) <= new Date()) {
    throw new Error('根证书已过期，请重新初始化根 CA');
  }

  // 解密根私钥（密码错/文件损坏会在这里抛错，绝不自动重建）
  const rootKeyPem = (await decryptSecret(fs.readFileSync(caKeyPath), masterPassword)).toString('utf8');
  const { key: rootKey, signAlg } = await importPrivateKey(rootKeyPem);

  // ---- 2. 有效期约束：不能超过根证书剩余 ----
  const maxDays = Math.floor((new Date(rootCert.notAfter).getTime() - Date.now()) / 86400000);
  if (d > maxDays) throw new Error(`有效期 ${d} 天不能超过根证书剩余有效期 ${maxDays} 天`);

  // ---- 3. 生成终端证书密钥对（按所选算法）----
  const subjectKeys = await crypto.subtle.generateKey(alg.generateKey, true, ['sign', 'verify']);

  // ---- 4. 构建 SAN（浏览器只认 SAN，CN 仅作显示用途）----
  // GeneralName 构造: new GeneralName(类型常量, 值)。类型用 x509.DNS / x509.IP
  const names = [];
  const seenDns = new Set();
  const seenIps = new Set();
  const addDns = (value) => {
    const key = value.toLowerCase();
    if (!seenDns.has(key)) {
      seenDns.add(key);
      names.push(new x509.GeneralName(x509.DNS, value));
    }
  };
  const addIp = (value) => {
    if (!seenIps.has(value)) {
      seenIps.add(value);
      names.push(new x509.GeneralName(x509.IP, value));
    }
  };
  if (isTls) {
    // CN 自动识别：IP → IP: 条目，域名 → DNS: 条目
    if (cnType === 'ip4' || cnType === 'ip6') addIp(cn);
    else addDns(cn);
    for (const domain of sanDomains) addDns(domain);
    for (const ip of sanIPs) addIp(ip);
  }

  // ---- 5. 组装并签发 ----
  const notBefore = new Date(Date.now() - 5 * 60 * 1000);
  const notAfter = new Date(Date.now() + d * 86400000);

  const keyUsageFlags = isTls
    ? alg.serverKeyUsage.reduce((acc, name) => acc | x509.KeyUsageFlags[name], 0)
    : x509.KeyUsageFlags.digitalSignature;
  const subjectParts = [];
  if (!isTls && organization) subjectParts.push({ O: [organization] });
  subjectParts.push({ CN: [cn] });
  const purposeExtensions = isTls
    ? [
        new x509.ExtendedKeyUsageExtension(['1.3.6.1.5.5.7.3.1'], false),
        new x509.SubjectAlternativeNameExtension(names, false),
      ]
    : [new x509.ExtendedKeyUsageExtension(['1.3.6.1.5.5.7.3.3'], false)];

  // create: 用根私钥（signingKey）给服务器公钥（publicKey）签发
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: randomSerial(),
    subject: new x509.Name(subjectParts),
    issuer: rootCert.subject.toString(), // 签发者 = 根证书的 subject
    notBefore,
    notAfter,
    signingAlgorithm: signAlg,
    extensions: [
      // 服务器证书不是 CA
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(keyUsageFlags, true),
      ...purposeExtensions,
      // 主题密钥标识（证书链校验用）：SKI = 公钥的 SHA-1 哈希
      await x509.SubjectKeyIdentifierExtension.create(subjectKeys.publicKey),
      // 颁发者密钥标识，便于客户端准确选择对应的根 CA
      await x509.AuthorityKeyIdentifierExtension.create(rootCert.publicKey),
    ],
    publicKey: subjectKeys.publicKey,
    signingKey: rootKey,
  });

  const certificatePem = cert.toString('pem');
  const privateKeyPem = derToPem(
    await crypto.subtle.exportKey('pkcs8', subjectKeys.privateKey),
    'PRIVATE KEY'
  );

  const nativeCert = new crypto.X509Certificate(certificatePem);
  const nativeRoot = new crypto.X509Certificate(fs.readFileSync(caCertPath));
  if (nativeCert.issuer !== nativeRoot.subject || !nativeCert.verify(nativeRoot.publicKey)) {
    throw new Error('新证书签名或证书链验证失败，未保存任何数据');
  }

  // ---- 6. 证书落盘 + 元数据入库（私钥不落盘！）----
  const certId = makeCertId(cn);
  const certPath = path.join(dataDir, 'certs', `${certId}.crt`);
  let published = false;
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    publishExclusive(certPath, certificatePem, 0o644);
    published = true;
    db.prepare(
      `INSERT INTO certs (id, type, ca_id, serial, subject, cn, san, algorithm, not_before, not_after, created_at, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      certId,
      type,
      active.id,
      cert.serialNumber,
      cert.subject.toString(),
      cn,
      JSON.stringify(names.map((n) => n.toJSON())),
      algorithm,
      notBefore.toISOString(),
      notAfter.toISOString(),
      new Date().toISOString(),
      note
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    if (published) removeIfExists(certPath);
    throw err;
  }

  return {
    certId,
    type,
    caId: active.id,
    certificatePem,
    privateKeyPem, // 一次性交付，服务器端不保存
    serial: cert.serialNumber,
    notBefore: notBefore.toISOString(),
    notAfter: notAfter.toISOString(),
    subject: cert.subject.toString(),
    note,
  };
}

/** 保留原有调用方式，明确只签发 TLS 服务器证书。 */
export async function signServerCert(input, ctx) {
  return signCertificate({ ...input, type: 'tls' }, ctx);
}
