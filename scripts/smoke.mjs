// 临时冒烟测试：验证后端核心链路（验证后删除）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto, { generateKeyPairSync } from 'node:crypto';
import express from 'express';
import { execSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import * as x509 from '@peculiar/x509';
import { initDb, getDb, listCerts, updateCertNote, deleteCert, backfillCertCaIds, checkStorageConsistency } from '../src/db.js';
import { encryptSecret, decryptSecret } from '../src/crypto.js';
import { generateRootCa, importRootCa, getCaStatus, getActiveCa, activateCa, deleteCa, caPaths } from '../src/ca.js';
import { signCertificate, signServerCert } from '../src/signer.js';
import { createIpMatcher } from '../src/ip-whitelist.js';
import { derToPem, detectNameType, isValidDomain, checkDays } from '../src/utils.js';
import { loadConfig } from '../src/config.js';
import { rotateMasterPassword } from '../src/password-rotation.js';
import { createBackup, restoreBackup, verifyBackup } from '../src/backup.js';
import { verifyDataDirectory } from '../src/data-verification.js';

let pass = 0, fail = 0;
function assert(cond, name) {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}`); }
}

async function makeImportCa({
  notBefore,
  notAfter,
  ca = true,
  keyUsage = x509.KeyUsageFlags.keyCertSign,
  includeKeyUsage = true,
  rsaBits = 0,
}) {
  const generateKey = rsaBits
    ? { name: 'RSASSA-PKCS1-v1_5', modulusLength: rsaBits, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }
    : { name: 'ECDSA', namedCurve: 'P-256' };
  const signingAlgorithm = rsaBits
    ? { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
    : { name: 'ECDSA', hash: 'SHA-256' };
  const keys = await crypto.subtle.generateKey(
    generateKey,
    true,
    ['sign', 'verify']
  );
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    name: 'CN=ImportValidationTest',
    keys,
    serialNumber: '1234567890abcdef',
    notBefore,
    notAfter,
    signingAlgorithm,
    extensions: [
      new x509.BasicConstraintsExtension(ca, undefined, true),
      ...(includeKeyUsage ? [new x509.KeyUsagesExtension(keyUsage, true)] : []),
    ],
  });
  return {
    certificate: cert.toString('pem'),
    privateKey: derToPem(await crypto.subtle.exportKey('pkcs8', keys.privateKey), 'PRIVATE KEY'),
  };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-smoke-'));
const legacyTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-legacy-schema-'));
const rollbackTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-rollback-'));
const maintenanceTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-maintenance-'));
const ctx = { dataDir: tmp, masterPassword: 'test-master-password-123', ip: '127.0.0.1', ua: 'smoke' };

console.log('== 1. 初始化数据库 ==');
const legacyDb = new DatabaseSync(path.join(legacyTmp, 'db.sqlite'));
legacyDb.exec(`CREATE TABLE certs (
  id TEXT PRIMARY KEY, serial TEXT, subject TEXT, cn TEXT, san TEXT,
  algorithm TEXT, not_before TEXT, not_after TEXT, created_at TEXT
)`);
legacyDb.close();
initDb(legacyTmp);
assert(getDb().prepare('PRAGMA table_info(certs)').all().some((c) => c.name === 'ca_id'), '旧数据库自动增加 certs.ca_id');
assert(getDb().prepare('PRAGMA table_info(certs)').all().some((c) => c.name === 'type'), '旧数据库自动增加 certs.type');
assert(getDb().prepare('PRAGMA table_info(cas)').all().some((c) => c.name === 'deleted'), '旧数据库自动增加 cas.deleted');
initDb(tmp); assert(true, 'initDb 完成');

initDb(rollbackTmp);
fs.writeFileSync(path.join(rollbackTmp, 'cas'), '故障注入');
let rollbackWorked = false;
try { await generateRootCa({ days: 30, commonName: 'RollbackCA' }, { ...ctx, dataDir: rollbackTmp }); }
catch { rollbackWorked = getDb().prepare('SELECT COUNT(*) AS n FROM cas').get().n === 0; }
assert(rollbackWorked, 'CA 文件发布失败时数据库事务回滚');
initDb(tmp);

console.log('== 2. 加解密往返与安全校验 ==');
const enc = await encryptSecret('hello-secret', ctx.masterPassword);
const dec = (await decryptSecret(enc, ctx.masterPassword)).toString('utf8');
assert(dec === 'hello-secret', 'encrypt/decrypt 往返一致');
let wrongPw = false;
try { await decryptSecret(enc, 'wrong-password'); } catch { wrongPw = true; }
assert(wrongPw, '错误密码解密被拒绝');
let tampered = false;
try { enc[enc.length - 1] ^= 0xff; await decryptSecret(enc, ctx.masterPassword); } catch { tampered = true; }
assert(tampered, '密文被篡改（GCM 认证）被检测');

console.log('== 3. IP 白名单 ==');
const m = createIpMatcher('192.168.0.0/24,192.168.1.10,10.0.0.5-10.0.0.20');
assert(m('192.168.0.55'), 'CIDR 命中');
assert(!m('192.168.1.99'), 'CIDR 网段外未命中');
assert(m('192.168.1.10'), '单 IP 命中');
assert(m('10.0.0.20'), '地址段端点命中');
assert(!m('10.0.0.21'), '地址段外未命中');
assert(!m('8.8.8.8'), '外部 IP 拒绝');
assert(createIpMatcher('all')('8.8.8.8'), 'all 不限制');
for (const bad of ['', '192.168.1.0/24x', '10.0.0.1-bad', '192.168.1.1,']) {
  let rejected = false;
  try { createIpMatcher(bad); } catch { rejected = true; }
  assert(rejected, `错误白名单配置被拒: ${bad || '(空)'}`);
}
const m6 = createIpMatcher('2001:db8::/32');
assert(m6('2001:db8::1'), 'IPv6 CIDR 命中');
assert(!m6('2001:db9::1'), 'IPv6 CIDR 未命中');
const proxyApp = express();
proxyApp.set('trust proxy', ['127.0.0.1']);
const trustProxy = proxyApp.get('trust proxy fn');
assert(trustProxy('127.0.0.1') && !trustProxy('10.0.0.9'), '只有明确代理地址可提供 X-Forwarded-For');

const savedEnv = { ...process.env };
try {
  process.env.DEFAULT_ALGORITHM = 'rsa-2048';
  process.env.TRUSTED_PROXIES = '127.0.0.1';
  delete process.env.BIND_HOST;
  delete process.env.PORT;
  delete process.env.TRUST_PROXY;
  assert(loadConfig().defaultAlgorithm === 'rsa-2048' && loadConfig().trustedProxies === '127.0.0.1', '默认算法和可信代理配置生效');
  assert(loadConfig().port === 9527, '默认服务端口为 9527');
  assert(loadConfig().bindHost === '127.0.0.1', '直接运行时默认只监听本机');
  process.env.BIND_HOST = 'not-an-ip';
  let invalidBindHost = false;
  try { loadConfig(); } catch { invalidBindHost = true; }
  assert(invalidBindHost, '无效监听地址导致启动失败');
  process.env.BIND_HOST = '127.0.0.1';
  process.env.DEFAULT_ALGORITHM = 'invalid';
  let invalidAlgorithm = false;
  try { loadConfig(); } catch { invalidAlgorithm = true; }
  assert(invalidAlgorithm, '无效默认算法导致启动失败');
  process.env.DEFAULT_ALGORITHM = 'ecdsa-p256';
  process.env.TRUST_PROXY = 'true';
  delete process.env.TRUSTED_PROXIES;
  let legacyProxyRejected = false;
  try { loadConfig(); } catch { legacyProxyRejected = true; }
  assert(legacyProxyRejected, '旧的全量代理信任配置被拒绝');
} finally {
  process.env = savedEnv;
}
assert(!checkDays('1.5').ok && !checkDays('2days').ok && checkDays('2').ok, '有效期只接受完整整数');

console.log('== 4. 生成根 CA（仅 RSA 4096 / ECDSA P-384）==');
let badCountryRejected = false;
try { await generateRootCa({ days: 1000, commonName: 'BadCountryCA', country: '中国' }, ctx); }
catch { badCountryRejected = true; }
assert(badCountryRejected, '国家代码只接受两个英文字母');
let oldRootAlgorithmRejected = false;
try { await generateRootCa({ algorithm: 'ecdsa-p256', days: 1000, commonName: 'OldAlgorithmCA' }, ctx); }
catch (e) { oldRootAlgorithmRejected = e.message.includes('仅支持 RSA 4096 或 ECDSA P-384'); }
assert(oldRootAlgorithmRejected, '根 CA 拒绝旧的 ECDSA P-256 生成选项');
const gen = await generateRootCa({ algorithm: 'ecdsa-p384', days: 1000, commonName: 'MyHomeCA', org: 'My,Org', country: 'CN' }, ctx);
assert(gen.success, '生成成功');
assert(!!gen.privateKeyPem, '新生成根 CA 一次性交付私钥');
const generatedRootCert = new crypto.X509Certificate(fs.readFileSync(caPaths(tmp, gen.id).cert));
const generatedRootKey = crypto.createPrivateKey(gen.privateKeyPem);
assert(
  generatedRootCert.publicKey.export({ type: 'spki', format: 'der' }).equals(
    crypto.createPublicKey(generatedRootKey).export({ type: 'spki', format: 'der' })
  ),
  '交付的根私钥与根证书匹配'
);
assert(getActiveCa().algorithm === 'ecdsa-p384', '生成的根 CA 使用 ECDSA P-384');
const st = getCaStatus(tmp);
assert(st.ready, '状态就绪');
assert(st.info.subject.includes('CN=MyHomeCA'), 'subject 正确');
assert(st.info.subject.includes('O=My\\,Org'), 'DN 特殊字符被安全转义');
const orphan = path.join(tmp, 'certs', 'orphan.crt');
fs.writeFileSync(orphan, 'orphan');
assert(checkStorageConsistency(tmp).some((issue) => issue.includes('未登记文件')), '启动一致性检查能发现未登记文件');
fs.unlinkSync(orphan);

console.log('== 4.1 主密码轮换与失败回滚 ==');
const rotationSource = path.join(maintenanceTmp, 'rotation-source');
fs.cpSync(tmp, rotationSource, { recursive: true });
const sourceKey = fs.readdirSync(path.join(rotationSource, 'cas')).find((name) => name.endsWith('.key.enc'));
const sourceKeyPath = path.join(rotationSource, 'cas', sourceKey);
const oldCiphertext = fs.readFileSync(sourceKeyPath);
let wrongOldRejected = false;
try { await rotateMasterPassword({ dataDir: rotationSource, oldPassword: 'wrong-password', newPassword: 'new-master-password-456' }); }
catch { wrongOldRejected = true; }
assert(wrongOldRejected && fs.readFileSync(sourceKeyPath).equals(oldCiphertext), '旧密码错误时不修改任何私钥');
const rotation = await rotateMasterPassword({ dataDir: rotationSource, oldPassword: ctx.masterPassword, newPassword: 'new-master-password-456' });
assert(rotation.rotated === 1, '全部 CA 私钥使用新密码重新加密');
let oldPasswordRejected = false;
try { await decryptSecret(fs.readFileSync(sourceKeyPath), ctx.masterPassword); } catch { oldPasswordRejected = true; }
assert(oldPasswordRejected && !!(await decryptSecret(fs.readFileSync(sourceKeyPath), 'new-master-password-456')), '轮换后旧密码失效、新密码可用');

const rollbackRotation = path.join(maintenanceTmp, 'rotation-rollback');
fs.cpSync(tmp, rollbackRotation, { recursive: true });
const rollbackCasDir = path.join(rollbackRotation, 'cas');
const rollbackKey = fs.readdirSync(rollbackCasDir).find((name) => name.endsWith('.key.enc'));
fs.copyFileSync(path.join(rollbackCasDir, rollbackKey), path.join(rollbackCasDir, 'ca_second.key.enc'));
let injectedFailure = false;
try {
  await rotateMasterPassword({
    dataDir: rollbackRotation,
    oldPassword: ctx.masterPassword,
    newPassword: 'new-master-password-789',
    beforeReplace: (index) => { if (index === 1) throw new Error('故障注入'); },
  });
} catch { injectedFailure = true; }
const rollbackKeys = fs.readdirSync(rollbackCasDir).filter((name) => name.endsWith('.key.enc'));
let allOldKeysWork = true;
for (const name of rollbackKeys) {
  try { await decryptSecret(fs.readFileSync(path.join(rollbackCasDir, name)), ctx.masterPassword); }
  catch { allOldKeysWork = false; }
}
assert(injectedFailure && allOldKeysWork && !fs.readdirSync(rollbackCasDir).some((name) => name.includes('.rotation-')), '中途失败后全部私钥回滚到旧密码');

console.log('== 5. 签发服务器证书（域名 + IP SAN）==');
const signed = await signServerCert({ commonName: 'web.example.com', sanDomains: ['WEB.EXAMPLE.COM', 'www.example.com'], sanIPs: ['192.168.1.100', '192.168.1.100'], days: 365, algorithm: 'ecdsa-p256', note: '主站 TLS' }, ctx);
const firstCaId = getActiveCa().id;
assert(!!signed.certificatePem, '返回证书 PEM');
assert(!!signed.privateKeyPem, '返回私钥 PEM');
assert(!fs.existsSync(path.join(tmp, 'certs', signed.certId + '.key')), '私钥未落盘');
assert(signed.note === '主站 TLS', '签发结果返回备注');
assert(listCerts().find((row) => row.id === signed.certId)?.note === '主站 TLS', '证书清单保存备注');
assert(updateCertNote(signed.certId, '已更新用途').note === '已更新用途', '证书备注可以编辑');
assert(listCerts().find((row) => row.id === signed.certId)?.note === '已更新用途', '编辑后的备注可查询');
const cert = new x509.X509Certificate(signed.certificatePem);
const sanExt = cert.getExtension('2.5.29.17');
assert(!!sanExt, '证书含 SAN 扩展');
const sanText = sanExt.names.items.map((n) => n.value).join(',');
assert(sanText.includes('web.example.com') && sanText.includes('www.example.com') && sanText.includes('192.168.1.100'), 'SAN 含 CN 域名、额外域名与额外 IP');
assert(sanExt.names.items.length === 3, '重复 SAN 条目被去重');
const rootCertObj = new x509.X509Certificate(fs.readFileSync(caPaths(tmp, getActiveCa().id).cert, 'utf8'));
const aki = cert.getExtension(x509.AuthorityKeyIdentifierExtension);
const rootSki = rootCertObj.getExtension(x509.SubjectKeyIdentifierExtension);
assert(aki?.keyId === rootSki?.keyId, 'AKI 与签发根 CA 的 SKI 一致');
assert(cert.notBefore.getTime() <= Date.now() - 4 * 60 * 1000, '证书生效时间回拨以容忍设备时钟偏差');
// 注意：@peculiar/x509 的 cert.verify() 在 Node webcrypto 下存在 ECDSA
// 签名格式兼容 bug（返回 false），因此信任链验证改用 openssl 权威校验。
// 业务不受影响：真实服务器（nginx/zabbix）就是用 openssl 验证证书。
try {
  const out = execSync(`openssl verify -CAfile "${caPaths(tmp, getActiveCa().id).cert}" "${path.join(tmp, 'certs', signed.certId + '.crt')}" 2>&1`).toString();
  assert(out.includes('OK'), `openssl 信任链验证通过: ${out.trim()}`);
} catch (e) {
  assert(false, `openssl 信任链验证失败: ${e.message}`);
}
const nativeSignedCert = new crypto.X509Certificate(signed.certificatePem);
assert(!nativeSignedCert.verify(nativeSignedCert.publicKey), '服务器证书不是自签名（正确）');
assert(signed.caId === firstCaId, '签发结果返回签发 CA ID');
assert(getDb().prepare('SELECT ca_id FROM certs WHERE id = ?').get(signed.certId).ca_id === firstCaId, '新证书记录签发 CA ID');

const defaultSigned = await signServerCert({ commonName: 'default.example.com', days: 30 }, { ...ctx, defaultAlgorithm: 'rsa-2048' });
assert(crypto.createPrivateKey(defaultSigned.privateKeyPem).asymmetricKeyType === 'rsa', '省略算法时使用后端 DEFAULT_ALGORITHM');
let removedTlsAlgorithmRejected = false;
try { await signServerCert({ commonName: 'removed.example.com', days: 30, algorithm: 'rsa-4096' }, ctx); }
catch (e) { removedTlsAlgorithmRejected = e.message.includes('不支持的算法'); }
assert(removedTlsAlgorithmRejected, 'TLS 证书拒绝已移除的 RSA 4096 选项');

console.log('== 5.1 签发软件代码签名证书 ==');
const codeSigned = await signCertificate({
  type: 'code-signing',
  commonName: 'Example Software Publisher',
  organization: 'Example Company',
  days: 365,
}, ctx);
const codeCert = new x509.X509Certificate(codeSigned.certificatePem);
const codeEku = codeCert.getExtension(x509.ExtendedKeyUsageExtension);
const codeKeyUsage = codeCert.getExtension(x509.KeyUsagesExtension);
assert(codeSigned.type === 'code-signing', '签发结果标记为软件签名证书');
assert(codeEku?.usages.includes(x509.ExtendedKeyUsage.codeSigning), '软件签名证书包含 Code Signing EKU');
assert(!codeEku?.usages.includes(x509.ExtendedKeyUsage.serverAuth), '软件签名证书不包含 Server Authentication EKU');
assert((codeKeyUsage?.usages & x509.KeyUsageFlags.digitalSignature) !== 0, '软件签名证书 Key Usage 包含 digitalSignature');
assert(!codeCert.getExtension(x509.SubjectAlternativeNameExtension), '软件签名证书不包含 SAN');
assert(crypto.createPrivateKey(codeSigned.privateKeyPem).asymmetricKeyType === 'rsa', '软件签名证书固定使用 RSA 2048');
assert(getDb().prepare('SELECT type FROM certs WHERE id = ?').get(codeSigned.certId).type === 'code-signing', '软件签名证书按类型入库');

const certCountBeforeBadSan = getDb().prepare('SELECT COUNT(*) AS n FROM certs').get().n;
let badSanRejected = false;
try { await signServerCert({ commonName: 'bad.example.com', sanDomains: 'not-array', days: 30 }, ctx); }
catch { badSanRejected = true; }
assert(badSanRejected && getDb().prepare('SELECT COUNT(*) AS n FROM certs').get().n === certCountBeforeBadSan, '错误 SAN 类型被拒且不产生记录');
getDb().prepare('UPDATE certs SET ca_id = NULL WHERE id = ?').run(signed.certId);
const backfill = backfillCertCaIds(tmp);
assert(backfill.linked === 1, '历史证书按签名回填 CA ID');
assert(getDb().prepare('SELECT ca_id FROM certs WHERE id = ?').get(signed.certId).ca_id === firstCaId, '回填结果指向正确 CA');

console.log('== 6. CN 为 IP / IPv6 识别 ==');
const ipSigned = await signServerCert({ commonName: '192.168.1.100', sanDomains: [], sanIPs: [], days: 90, algorithm: 'rsa-2048' }, ctx);
const ipCert = new x509.X509Certificate(ipSigned.certificatePem);
const ipSanText = ipCert.getExtension('2.5.29.17').names.items.map((n) => n.value).join(',');
assert(ipSanText.includes('192.168.1.100'), 'IP CN 写入 SAN');
assert(detectNameType('192.168.1.100') === 'ip4', 'detectNameType: IPv4');
assert(detectNameType('2001:db8::1') === 'ip6', 'detectNameType: IPv6');
assert(detectNameType('www.example.com') === 'dns', 'detectNameType: DNS');
assert(!isValidDomain('111') && !isValidDomain('123.456'), '纯数字名称不视为有效 DNS 名称');
assert(isValidDomain('nas') && isValidDomain('printer01'), '含字母的局域网单标签主机名有效');
assert(isValidDomain('server.example.local') && isValidDomain('*.example.local'), '域名与通配符域名有效');
assert(!isValidDomain(`${'a'.repeat(64)}.local`) && !isValidDomain('a'.repeat(254)), '超长 DNS 名称被拒绝');

const certCountBeforeInvalidName = getDb().prepare('SELECT COUNT(*) AS n FROM certs').get().n;
let numericNameRejected = false;
try { await signServerCert({ commonName: '111', sanDomains: [], sanIPs: [], days: 90, algorithm: 'ecdsa-p256' }, ctx); }
catch (e) { numericNameRejected = true; assert(e.message.includes('合法 IP'), `纯数字 CN 被拒: ${e.message}`); }
if (!numericNameRejected) assert(false, '纯数字 CN 不应签发证书');
assert(getDb().prepare('SELECT COUNT(*) AS n FROM certs').get().n === certCountBeforeInvalidName, '非法 CN 未产生证书记录');

console.log('== 7. 有效期超限拦截（TLS 最长 825 天）==');
let rej = false;
try { await signServerCert({ commonName: 'x.example.com', sanDomains: [], sanIPs: [], days: 826, algorithm: 'ecdsa-p256' }, ctx); }
catch (e) { rej = true; assert(e.message.includes('825'), `超限被拒: ${e.message}`); }
if (!rej) assert(false, '超限应被拒绝');

const deletable = await signServerCert({ commonName: 'delete-me.example.com', days: 30, algorithm: 'ecdsa-p256', note: '临时测试' }, ctx);
const deletablePath = path.join(tmp, 'certs', `${deletable.certId}.crt`);
assert(fs.existsSync(deletablePath), '待删除证书文件存在');
deleteCert(tmp, deletable.certId);
assert(!fs.existsSync(deletablePath) && !listCerts().some((row) => row.id === deletable.certId), '证书记录和文件可以删除');

console.log('== 8. 导入已有根 CA ==');
const activePaths = caPaths(tmp, getActiveCa().id);
const certPem = fs.readFileSync(activePaths.cert, 'utf8');
const encKey = fs.readFileSync(activePaths.keyEnc);
const keyPem = (await decryptSecret(encKey, ctx.masterPassword)).toString('utf8');

const caCountBeforeInvalidImports = getCaStatus(tmp).casList.length;
let leafRejected = false;
try { await importRootCa({ certificate: signed.certificatePem, privateKey: signed.privateKeyPem }, ctx); }
catch (e) { leafRejected = true; assert(e.message.includes('CA'), `普通服务器证书被拒: ${e.message}`); }
if (!leafRejected) assert(false, '普通服务器证书不能作为根 CA 导入');

const selfSignedLeaf = await makeImportCa({
  notBefore: new Date(Date.now() - 86400000),
  notAfter: new Date(Date.now() + 86400000),
  ca: false,
});
let caFlagRejected = false;
try { await importRootCa(selfSignedLeaf, ctx); }
catch (e) { caFlagRejected = true; assert(e.message.includes('CA=TRUE'), `CA:FALSE 被拒: ${e.message}`); }
if (!caFlagRejected) assert(false, 'CA:FALSE 的自签名证书不能作为根 CA 导入');

const noKeyCertSign = await makeImportCa({
  notBefore: new Date(Date.now() - 86400000),
  notAfter: new Date(Date.now() + 86400000),
  keyUsage: x509.KeyUsageFlags.digitalSignature,
});
let usageRejected = false;
try { await importRootCa(noKeyCertSign, ctx); }
catch (e) { usageRejected = true; assert(e.message.includes('keyCertSign'), `缺少 keyCertSign 被拒: ${e.message}`); }
if (!usageRejected) assert(false, '缺少 keyCertSign 的证书不能作为根 CA 导入');

const missingKeyUsage = await makeImportCa({
  notBefore: new Date(Date.now() - 86400000),
  notAfter: new Date(Date.now() + 86400000),
  includeKeyUsage: false,
});
const legacyImport = await importRootCa(missingKeyUsage, ctx);
assert(legacyImport.success, '完全缺少 Key Usage 的旧根 CA 可兼容导入');
assert(legacyImport.warnings?.some((warning) => warning.includes('兼容模式')), '兼容导入返回明确警告');
assert(getCaStatus(tmp).info.warnings?.some((warning) => warning.includes('兼容模式')), '根 CA 状态持续返回兼容警告');
activateCa(tmp, firstCaId);
deleteCa(tmp, legacyImport.id);

const expiredCa = await makeImportCa({
  notBefore: new Date(Date.now() - 2 * 86400000),
  notAfter: new Date(Date.now() - 86400000),
});
let expiredRejected = false;
try { await importRootCa(expiredCa, ctx); }
catch (e) { expiredRejected = true; assert(e.message.includes('过期'), `过期 CA 被拒: ${e.message}`); }
if (!expiredRejected) assert(false, '过期 CA 不能导入');

const futureCa = await makeImportCa({
  notBefore: new Date(Date.now() + 86400000),
  notAfter: new Date(Date.now() + 2 * 86400000),
});
let futureRejected = false;
try { await importRootCa(futureCa, ctx); }
catch (e) { futureRejected = true; assert(e.message.includes('尚未生效'), `尚未生效 CA 被拒: ${e.message}`); }
if (!futureRejected) assert(false, '尚未生效 CA 不能导入');

const weakRsaCa = await makeImportCa({
  notBefore: new Date(Date.now() - 86400000),
  notAfter: new Date(Date.now() + 86400000),
  rsaBits: 1024,
});
let weakRsaRejected = false;
try { await importRootCa(weakRsaCa, ctx); }
catch (e) { weakRsaRejected = true; assert(e.message.includes('RSA 2048'), `RSA 1024 被拒: ${e.message}`); }
if (!weakRsaRejected) assert(false, 'RSA 1024 根 CA 不能导入');

assert(getCaStatus(tmp).casList.length === caCountBeforeInvalidImports, '失败导入未产生 CA 记录');

const validRsaCa = await makeImportCa({
  notBefore: new Date(Date.now() - 86400000),
  notAfter: new Date(Date.now() + 86400000),
  rsaBits: 2048,
});
const rsaImp = await importRootCa(validRsaCa, ctx);
assert(rsaImp.success, 'RSA 2048 根 CA 导入成功');

const imp = await importRootCa({ certificate: certPem, privateKey: keyPem }, ctx);
assert(imp.success, '导入成功');
assert(getCaStatus(tmp).ready, '导入后状态就绪');

let limitRejected = false;
try { await generateRootCa({ algorithm: 'ecdsa-p256', days: 365, commonName: 'OverLimitCA' }, ctx); }
catch (e) { limitRejected = true; assert(e.message.includes('最多 3 个'), `第 4 个 CA 被拒: ${e.message}`); }
if (!limitRejected) assert(false, '根 CA 数量超过 3 个时应被拒绝');

getDb().prepare('UPDATE certs SET ca_id = NULL WHERE id = ?').run(ipSigned.certId);
const ambiguous = backfillCertCaIds(tmp);
assert(ambiguous.unknown >= 1, '无法唯一确认的历史证书保持未知');

const deleted = deleteCa(tmp, firstCaId);
assert(deleted.success, '已签发过证书的非当前 CA 可以删除');
assert(getDb().prepare('SELECT deleted FROM cas WHERE id = ?').get(firstCaId).deleted === 1, '删除后保留 CA 历史墓碑');
assert(!fs.existsSync(caPaths(tmp, firstCaId).cert) && !fs.existsSync(caPaths(tmp, firstCaId).keyEnc), '删除 CA 的证书和私钥文件');
assert(!getCaStatus(tmp).casList.some((ca) => ca.id === firstCaId), '已删除 CA 不再出现在可用列表');

const replacement = await generateRootCa({ algorithm: 'ecdsa-p384', days: 365, commonName: 'ReplacementCA' }, ctx);
assert(replacement.success && getCaStatus(tmp).casList.length === 3, '删除 CA 后释放数量名额');
assert(deleteCa(tmp, rsaImp.id).success, '存在归属未知证书时仍可删除非当前 CA');

console.log('== 9. CA 关联查询与删除墓碑 ==');
const caPemById = fs.readFileSync(caPaths(tmp, replacement.id).cert, 'utf8');
assert(caPemById.includes('BEGIN CERTIFICATE'), '按 CA ID 定位根证书');
const signedRow = listCerts().find((row) => row.id === signed.certId);
assert(signedRow?.ca_id === firstCaId && !!signedRow.ca_subject, 'CA 删除后历史证书仍显示签发 CA');

const other = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const otherPem = other.privateKey.export({ type: 'pkcs8', format: 'pem' });
let mismatch = false;
try { await importRootCa({ certificate: certPem, privateKey: otherPem }, ctx); }
catch (e) { mismatch = true; assert(e.message.includes('不匹配'), `不匹配被拒: ${e.message}`); }
if (!mismatch) assert(false, '不匹配应被拒绝');

console.log('== 10. 停机备份、恢复与恢复后验证 ==');
const backupRoot = path.join(maintenanceTmp, 'backups');
const backup = createBackup(tmp, backupRoot);
const backupCheck = verifyBackup(backup.backupDir);
assert(backupCheck.success && backupCheck.files > 0, '备份包含文件哈希清单并通过校验');
const restoredDir = path.join(maintenanceTmp, 'restored-data');
const restored = restoreBackup(backup.backupDir, restoredDir);
assert(restored.success && fs.existsSync(path.join(restoredDir, 'db.sqlite')), '备份只能恢复到新的数据目录');
const restoredCheck = await verifyDataDirectory(restoredDir, ctx.masterPassword);
assert(restoredCheck.success && restoredCheck.caCount === 2, '恢复后 CA 公私钥、数据库和可用证书链验证通过');
const tamperedBackup = path.join(maintenanceTmp, 'tampered-backup');
fs.cpSync(backup.backupDir, tamperedBackup, { recursive: true });
const tamperTarget = fs.readdirSync(path.join(tamperedBackup, 'cas')).find((name) => name.endsWith('.crt'));
fs.appendFileSync(path.join(tamperedBackup, 'cas', tamperTarget), 'tampered');
let tamperedBackupRejected = false;
try { verifyBackup(tamperedBackup); } catch { tamperedBackupRejected = true; }
assert(tamperedBackupRejected, '被修改的备份无法通过哈希校验');

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
fs.rmSync(tmp, { recursive: true, force: true });
fs.rmSync(legacyTmp, { recursive: true, force: true });
fs.rmSync(rollbackTmp, { recursive: true, force: true });
fs.rmSync(maintenanceTmp, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
