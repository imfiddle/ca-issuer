import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { decryptSecret, encryptSecret } from './crypto.js';

/**
 * 离线轮换全部根 CA 私钥的主密码。
 * 所有旧私钥先完成解密、所有新密文先完成暂存，才开始替换；普通失败会完整回滚。
 */
export async function rotateMasterPassword({ dataDir, oldPassword, newPassword, beforeReplace }) {
  if (!oldPassword) throw new Error('缺少旧主密码');
  if (typeof newPassword !== 'string' || newPassword.length < 16) throw new Error('新主密码不能少于 16 个字符');
  if (oldPassword === newPassword) throw new Error('新旧主密码不能相同');

  const casDir = path.join(dataDir, 'cas');
  if (!fs.existsSync(casDir)) throw new Error(`根 CA 目录不存在: ${casDir}`);
  const names = fs.readdirSync(casDir).filter((name) => name.endsWith('.key.enc')).sort();
  if (names.length === 0) throw new Error('没有找到可轮换的根 CA 私钥');
  if (fs.readdirSync(casDir).some((name) => name.includes('.rotation-'))) {
    throw new Error('发现未完成的密码轮换文件，请先人工核对并恢复');
  }

  const operationId = crypto.randomBytes(12).toString('hex');
  const entries = [];
  try {
    // 先验证所有旧密文，任何一个无法解密都不触碰磁盘。
    for (const name of names) {
      const original = path.join(casDir, name);
      if (!fs.lstatSync(original).isFile()) throw new Error(`私钥路径不是普通文件: ${name}`);
      const plaintext = await decryptSecret(fs.readFileSync(original), oldPassword);
      entries.push({
        name,
        original,
        staged: path.join(casDir, `.${name}.rotation-${operationId}.new`),
        backup: path.join(casDir, `.${name}.rotation-${operationId}.old`),
        plaintext,
      });
    }

    // 全部新密文写入独占临时文件。
    for (const entry of entries) {
      const encrypted = await encryptSecret(entry.plaintext, newPassword);
      fs.writeFileSync(entry.staged, encrypted, { flag: 'wx', mode: 0o600 });
    }

    // 原文件先改名保留，再安装新文件。
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index];
      if (beforeReplace) beforeReplace(index, entry.name);
      fs.renameSync(entry.original, entry.backup);
      fs.renameSync(entry.staged, entry.original);
    }

    // 替换完成后逐一复验新密码及明文内容，再删除旧密文。
    for (const entry of entries) {
      const verified = await decryptSecret(fs.readFileSync(entry.original), newPassword);
      const matches = crypto.timingSafeEqual(verified, entry.plaintext);
      verified.fill(0);
      if (!matches) throw new Error(`轮换后校验失败: ${entry.name}`);
    }
    const warnings = [];
    for (const entry of entries) {
      try { fs.unlinkSync(entry.backup); }
      catch (cleanupErr) { warnings.push(`旧密文清理失败 ${entry.name}: ${cleanupErr.message}`); }
    }
    return { success: true, rotated: entries.length, warnings };
  } catch (err) {
    const rollbackErrors = [];
    for (const entry of [...entries].reverse()) {
      try {
        if (fs.existsSync(entry.backup)) {
          if (fs.existsSync(entry.original)) fs.unlinkSync(entry.original);
          fs.renameSync(entry.backup, entry.original);
        }
        if (fs.existsSync(entry.staged)) fs.unlinkSync(entry.staged);
      } catch (rollbackErr) {
        rollbackErrors.push(`${entry.name}: ${rollbackErr.message}`);
      }
    }
    if (rollbackErrors.length) {
      throw new Error(`密码轮换失败且回滚不完整: ${rollbackErrors.join('; ')}`);
    }
    throw new Error(`密码轮换失败，原私钥已恢复: ${err.message}`);
  } finally {
    for (const entry of entries) entry.plaintext?.fill(0);
  }
}
