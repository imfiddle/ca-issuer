import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { decryptSecret } from './crypto.js';

/** 只读核验恢复后的数据库、CA 公私钥和可验证的终端证书链。 */
export async function verifyDataDirectory(dataDir, masterPassword) {
  const errors = [];
  const warnings = [];
  const dbPath = path.join(dataDir, 'db.sqlite');
  if (!fs.existsSync(dbPath)) return { success: false, errors: ['缺少 db.sqlite'], warnings, caCount: 0, certCount: 0 };

  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const cas = db.prepare('SELECT id, active, deleted FROM cas').all();
    const certs = db.prepare('SELECT id, ca_id FROM certs').all();
    const liveCas = cas.filter((row) => row.deleted !== 1);
    if (liveCas.length && liveCas.filter((row) => row.active === 1).length !== 1) errors.push('可用根 CA 的激活数量不是 1');

    const nativeCas = new Map();
    for (const row of liveCas) {
      const certPath = path.join(dataDir, 'cas', `${row.id}.crt`);
      const keyPath = path.join(dataDir, 'cas', `${row.id}.key.enc`);
      let keyPem;
      try {
        const cert = new crypto.X509Certificate(fs.readFileSync(certPath));
        keyPem = await decryptSecret(fs.readFileSync(keyPath), masterPassword);
        const privateKey = crypto.createPrivateKey(keyPem);
        const certPub = cert.publicKey.export({ type: 'spki', format: 'der' });
        const keyPub = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
        if (!certPub.equals(keyPub)) throw new Error('证书与私钥不匹配');
        nativeCas.set(row.id, cert);
      } catch (err) {
        errors.push(`根 CA ${row.id}: ${err.message}`);
      } finally {
        keyPem?.fill(0);
      }
    }

    for (const row of certs) {
      try {
        const cert = new crypto.X509Certificate(fs.readFileSync(path.join(dataDir, 'certs', `${row.id}.crt`)));
        const issuer = nativeCas.get(row.ca_id);
        if (issuer && (cert.issuer !== issuer.subject || !cert.verify(issuer.publicKey))) {
          errors.push(`已签发证书 ${row.id}: 证书链验证失败`);
        } else if (row.ca_id && !issuer) {
          warnings.push(`已签发证书 ${row.id}: 签发 CA 已删除或不可用，无法复验链`);
        }
      } catch (err) {
        errors.push(`已签发证书 ${row.id}: ${err.message}`);
      }
    }
    return { success: errors.length === 0, errors, warnings, caCount: liveCas.length, certCount: certs.length };
  } catch (err) {
    errors.push(`数据库读取失败: ${err.message}`);
    return { success: false, errors, warnings, caCount: 0, certCount: 0 };
  } finally {
    db?.close();
  }
}
