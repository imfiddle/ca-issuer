// =============================================
// db.js —— SQLite 元数据存储
//
// 使用 Node 22.5+ 内置的 node:sqlite（零第三方依赖，无需编译）。
// 注意启动命令必须带 --experimental-sqlite 标志（见 package.json）。
//
// 数据库只存"元数据索引"（证书信息、审计日志），
// 证书/私钥的 PEM 文件仍然落在磁盘上，两不冲突。
// =============================================

import { DatabaseSync } from 'node:sqlite';
import { X509Certificate as NativeX509Certificate } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

let db = null; // 全局唯一的数据库连接（单容器单进程，同步 API 足够）

/**
 * 初始化数据库，并确保数据目录结构存在
 * @param {string} dataDir 数据目录（如 /data）
 */
export function initDb(dataDir) {
  // 创建数据目录（递归，已存在则忽略）
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'certs'), { recursive: true });

  const dbPath = path.join(dataDir, 'db.sqlite');
  db = new DatabaseSync(dbPath);

  // WAL 模式：并发读写性能更好，异常退出不易损坏
  db.exec('PRAGMA journal_mode = WAL;');

  // ---- 表结构 ----
  db.exec(`
    -- cas: 根 CA 列表（支持多根并存，active=1 为当前签发用 CA）
    CREATE TABLE IF NOT EXISTS cas (
      id         TEXT PRIMARY KEY,   -- 根 CA ID（ca_xxxx）
      subject    TEXT,               -- 主题 DN
      algorithm  TEXT,               -- 密钥算法
      created_at TEXT,               -- 创建时间（ISO）
      not_before TEXT,               -- 生效时间（ISO）
      not_after  TEXT,               -- 过期时间（ISO）
      active     INTEGER DEFAULT 0,  -- 1 = 当前激活（签发用）
      deleted    INTEGER DEFAULT 0   -- 1 = 已删除，仅保留历史名称关联
    );

    -- certs: 已签发终端证书的元数据索引
    CREATE TABLE IF NOT EXISTS certs (
      id         TEXT PRIMARY KEY,   -- 证书唯一 ID（文件名前缀）
      type       TEXT DEFAULT 'tls', -- tls | code-signing
      ca_id      TEXT,               -- 签发该证书的根 CA ID；旧数据无法确认时为 NULL
      serial     TEXT,               -- 证书序列号（hex）
      subject    TEXT,               -- 完整主题 DN
      cn         TEXT,               -- 通用名称
      san        TEXT,               -- SAN 列表（JSON 字符串）
      algorithm  TEXT,               -- 签发算法
      not_before TEXT,               -- 生效时间（ISO）
      not_after  TEXT,               -- 过期时间（ISO）
      created_at TEXT,               -- 记录创建时间（ISO）
      note       TEXT DEFAULT ''     -- 管理备注/用途（不写入证书）
    );

    -- audit_logs: 审计日志（签发/导入等敏感操作）
    CREATE TABLE IF NOT EXISTS audit_logs (
      id     INTEGER PRIMARY KEY AUTOINCREMENT,
      ts     TEXT,    -- 时间
      action TEXT,    -- 操作类型（generate_ca / import_ca / sign_cert ...）
      detail TEXT,    -- 详情（如 CN、证书 ID）
      ip     TEXT,    -- 客户端 IP
      ua     TEXT     -- User-Agent
    );
  `);

  // v2 → v3：为旧数据库补充证书与签发 CA 的关联列
  const certColumns = db.prepare('PRAGMA table_info(certs)').all();
  if (!certColumns.some((column) => column.name === 'ca_id')) {
    db.exec('ALTER TABLE certs ADD COLUMN ca_id TEXT;');
  }
  if (!certColumns.some((column) => column.name === 'type')) {
    db.exec("ALTER TABLE certs ADD COLUMN type TEXT DEFAULT 'tls';");
  }
  if (!certColumns.some((column) => column.name === 'note')) {
    db.exec("ALTER TABLE certs ADD COLUMN note TEXT DEFAULT '';");
  }
  const caColumns = db.prepare('PRAGMA table_info(cas)').all();
  if (!caColumns.some((column) => column.name === 'deleted')) {
    db.exec('ALTER TABLE cas ADD COLUMN deleted INTEGER DEFAULT 0;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_certs_ca_id ON certs(ca_id);');
  try {
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_cas_one_active ON cas(active) WHERE active = 1 AND deleted = 0;');
  } catch (err) {
    console.warn(`⚠️ 无法建立单一激活 CA 约束: ${err.message}`);
  }

  return db;
}

/** 只报告磁盘与数据库不一致，不自动删除或修复任何数据。 */
export function checkStorageConsistency(dataDir) {
  const issues = [];
  const liveCas = db.prepare('SELECT id, active FROM cas WHERE deleted = 0').all();
  const activeCount = liveCas.filter((row) => row.active === 1).length;
  if (liveCas.length > 0 && activeCount !== 1) issues.push(`数据库存在 ${activeCount} 个激活根 CA（应为 1 个）`);
  for (const row of liveCas) {
    for (const suffix of ['.crt', '.key.enc']) {
      if (!fs.existsSync(path.join(dataDir, 'cas', `${row.id}${suffix}`))) {
        issues.push(`根 CA 文件缺失: cas/${row.id}${suffix}`);
      }
    }
  }
  for (const row of db.prepare('SELECT id FROM certs').all()) {
    if (!fs.existsSync(path.join(dataDir, 'certs', `${row.id}.crt`))) {
      issues.push(`已签发证书文件缺失: certs/${row.id}.crt`);
    }
  }
  for (const [dir, suffixes, known] of [
    ['cas', ['.crt', '.key.enc'], new Set(liveCas.flatMap((row) => suffixesFor(row.id)))],
    ['certs', ['.crt'], new Set(db.prepare('SELECT id FROM certs').all().map((row) => `${row.id}.crt`))],
  ]) {
    const fullDir = path.join(dataDir, dir);
    if (!fs.existsSync(fullDir)) continue;
    for (const name of fs.readdirSync(fullDir)) {
      if (suffixes.some((suffix) => name.endsWith(suffix)) && !known.has(name)) issues.push(`未登记文件: ${dir}/${name}`);
      if (name.includes('.deleting-') || name.includes('.rotation-') || name.endsWith('.tmp')) {
        issues.push(`未完成的文件操作: ${dir}/${name}`);
      }
    }
  }
  return issues;
}

function suffixesFor(id) {
  return [`${id}.crt`, `${id}.key.enc`];
}

/**
 * 为旧证书回填签发 CA。
 * 只有 issuer 相同且签名验证唯一通过时才写入；无法确认或多重匹配时保持 NULL。
 */
export function backfillCertCaIds(dataDir) {
  const pending = db.prepare('SELECT id FROM certs WHERE ca_id IS NULL').all();
  if (pending.length === 0) return { linked: 0, unknown: 0 };

  const caCerts = [];
  for (const row of db.prepare('SELECT id FROM cas WHERE deleted = 0').all()) {
    const certPath = path.join(dataDir, 'cas', `${row.id}.crt`);
    if (!fs.existsSync(certPath)) continue;
    try {
      caCerts.push({ id: row.id, cert: new NativeX509Certificate(fs.readFileSync(certPath)) });
    } catch {
      // 损坏或无法解析的 CA 不参与回填
    }
  }

  const update = db.prepare('UPDATE certs SET ca_id = ? WHERE id = ? AND ca_id IS NULL');
  let linked = 0;
  let unknown = 0;
  for (const row of pending) {
    const certPath = path.join(dataDir, 'certs', `${row.id}.crt`);
    if (!fs.existsSync(certPath)) {
      unknown++;
      continue;
    }
    try {
      const cert = new NativeX509Certificate(fs.readFileSync(certPath));
      const matches = caCerts.filter(({ cert: caCert }) =>
        cert.issuer === caCert.subject && cert.verify(caCert.publicKey)
      );
      if (matches.length === 1) {
        update.run(matches[0].id, row.id);
        linked++;
      } else {
        unknown++;
      }
    } catch {
      unknown++;
    }
  }
  return { linked, unknown };
}

/**
 * 旧版数据迁移（v1 单根 CA → v2 多根 CA）
 * v1 布局：data/ca.crt + data/ca.key.enc + ca_meta 键值表
 * v2 布局：data/cas/{id}.crt + data/cas/{id}.key.enc + cas 表
 * 说明：仅当 cas 表为空且存在旧文件时执行；幂等，重复调用无副作用
 */
export async function migrateLegacyCas(dataDir) {
  const oldCert = path.join(dataDir, 'ca.crt');
  const oldKey = path.join(dataDir, 'ca.key.enc');
  if (!fs.existsSync(oldCert)) return;

  const count = db.prepare('SELECT COUNT(*) AS n FROM cas WHERE deleted = 0').get().n;
  if (count > 0) return;

  // 解析旧根证书信息（动态导入，避免顶层依赖）
  const { X509Certificate } = await import('@peculiar/x509');
  const cert = new X509Certificate(fs.readFileSync(oldCert, 'utf8'));
  const id = `ca_${Date.now().toString(36)}`;

  // 迁移到新布局
  const casDir = path.join(dataDir, 'cas');
  fs.mkdirSync(casDir, { recursive: true });
  fs.renameSync(oldCert, path.join(casDir, `${id}.crt`));
  if (fs.existsSync(oldKey)) {
    fs.renameSync(oldKey, path.join(casDir, `${id}.key.enc`));
  }

  db.prepare(
    'INSERT INTO cas (id, subject, algorithm, created_at, not_before, not_after, active) VALUES (?, ?, ?, ?, ?, ?, 1)'
  ).run(
    id,
    cert.subject.toString(),
    cert.signatureAlgorithm?.name || 'unknown',
    new Date().toISOString(),
    cert.notBefore.toISOString(),
    cert.notAfter.toISOString()
  );
  console.log(`🔄 已迁移旧版根 CA → cas/${id}.crt（历史证书不受影响）`);
}

/** 获取全局数据库连接（initDb 之后调用） */
export function getDb() {
  if (!db) throw new Error('数据库未初始化，请先调用 initDb()');
  return db;
}

/** 已签发证书列表（包含签发 CA 信息；无法确认的旧证书为 NULL） */
export function listCerts() {
  return getDb().prepare(`
    SELECT certs.id, COALESCE(certs.type, 'tls') AS type,
      certs.subject, certs.cn, certs.san, certs.algorithm,
      certs.not_before, certs.not_after, certs.created_at,
      certs.ca_id, cas.subject AS ca_subject, COALESCE(certs.note, '') AS note
    FROM certs
    LEFT JOIN cas ON cas.id = certs.ca_id
    ORDER BY certs.created_at DESC
  `).all();
}

/** 更新证书管理备注；备注只存在元数据中，不会改变已经签发的证书。 */
export function updateCertNote(id, note) {
  const row = getDb().prepare('SELECT id FROM certs WHERE id = ?').get(id);
  if (!row) throw new Error('证书不存在');
  if (typeof note !== 'string') throw new Error('备注必须是文本');
  const value = note.trim();
  if (value.length > 200) throw new Error('备注不能超过 200 个字符');
  getDb().prepare('UPDATE certs SET note = ? WHERE id = ?').run(value, id);
  return { success: true, id, note: value };
}

/** 删除证书清单记录及服务器保存的证书文件；不会撤销已交付到外部设备的证书。 */
export function deleteCert(dataDir, id) {
  const row = getDb().prepare('SELECT id FROM certs WHERE id = ?').get(id);
  if (!row) throw new Error('证书不存在');

  const certPath = path.join(dataDir, 'certs', `${id}.crt`);
  const staged = `${certPath}.deleting-${Date.now().toString(36)}`;
  let moved = false;
  try {
    if (fs.existsSync(certPath)) {
      fs.renameSync(certPath, staged);
      moved = true;
    }
    getDb().exec('BEGIN IMMEDIATE');
    try {
      getDb().prepare('DELETE FROM certs WHERE id = ?').run(id);
      getDb().exec('COMMIT');
    } catch (err) {
      getDb().exec('ROLLBACK');
      throw err;
    }
  } catch (err) {
    if (moved && fs.existsSync(staged)) fs.renameSync(staged, certPath);
    throw err;
  }
  if (moved && fs.existsSync(staged)) fs.unlinkSync(staged);
  return { success: true, id };
}

/**
 * 写一条审计日志。
 * 设计说明：审计只追加、不修改、不删除；保持精简，不提供查询界面（数据都在库里，将来要加随时能加）
 */
export function audit(action, detail, ip, ua) {
  try {
    getDb()
      .prepare('INSERT INTO audit_logs (ts, action, detail, ip, ua) VALUES (?, ?, ?, ?, ?)')
      .run(new Date().toISOString(), action, detail || '', ip || '', ua || '');
  } catch (err) {
    // 审计失败不应影响主流程，仅打印
    console.error('审计日志写入失败:', err.message);
  }
}
