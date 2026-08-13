import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MANIFEST = 'backup-manifest.json';

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function relativeFiles(root) {
  const result = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`备份数据中不允许符号链接: ${path.relative(root, full)}`);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) result.push(path.relative(root, full));
      else throw new Error(`不支持的文件类型: ${path.relative(root, full)}`);
    }
  }
  walk(root);
  return result.sort();
}

function validateRelative(relative) {
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep).includes('..')) {
    throw new Error(`备份清单包含不安全路径: ${relative}`);
  }
}

function manifestFor(root) {
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    files: relativeFiles(root).filter((name) => name !== MANIFEST).map((name) => {
      const file = path.join(root, name);
      return { path: name, size: fs.statSync(file).size, sha256: sha256(file) };
    }),
  };
}

function verifyAgainstManifest(root, manifest) {
  if (manifest?.version !== 1 || !Array.isArray(manifest.files)) throw new Error('备份清单格式无效');
  const expected = manifest.files.map((entry) => entry.path).sort();
  const actual = relativeFiles(root).filter((name) => name !== MANIFEST).sort();
  if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error('备份文件集合与清单不一致');
  for (const entry of manifest.files) {
    validateRelative(entry.path);
    const file = path.join(root, entry.path);
    if (fs.statSync(file).size !== entry.size || sha256(file) !== entry.sha256) {
      throw new Error(`备份文件校验失败: ${entry.path}`);
    }
  }
}

export function verifyBackup(backupDir) {
  const manifestPath = path.join(backupDir, MANIFEST);
  if (!fs.existsSync(manifestPath)) throw new Error('备份缺少 backup-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  verifyAgainstManifest(backupDir, manifest);
  return { success: true, files: manifest.files.length, createdAt: manifest.createdAt };
}

/** 服务停止后调用；备份到一个全新的带时间戳目录。 */
export function createBackup(dataDir, backupRoot) {
  const source = path.resolve(dataDir);
  const root = path.resolve(backupRoot);
  if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) throw new Error(`数据目录不存在: ${source}`);
  if (root === source || root.startsWith(source + path.sep)) throw new Error('备份目录不能位于数据目录内部');
  fs.mkdirSync(root, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `ca-backup-${stamp}-${crypto.randomBytes(4).toString('hex')}`;
  const temp = path.join(root, `.${name}.tmp`);
  const target = path.join(root, name);
  try {
    fs.cpSync(source, temp, { recursive: true, errorOnExist: true, force: false });
    fs.chmodSync(temp, 0o700);
    fs.writeFileSync(path.join(temp, MANIFEST), JSON.stringify(manifestFor(temp), null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    verifyBackup(temp);
    fs.renameSync(temp, target);
    return { success: true, backupDir: target };
  } catch (err) {
    if (fs.existsSync(temp)) fs.rmSync(temp, { recursive: true, force: true });
    throw err;
  }
}

/** 校验备份后恢复到不存在或为空的新目录，绝不覆盖现有数据。 */
export function restoreBackup(backupDir, targetDir) {
  verifyBackup(backupDir);
  const backup = path.resolve(backupDir);
  const target = path.resolve(targetDir);
  if (target === path.parse(target).root) throw new Error('不能恢复到文件系统根目录');
  if (target.startsWith(backup + path.sep)) throw new Error('恢复目标不能位于备份目录内部');
  if (fs.existsSync(target)) {
    if (!fs.statSync(target).isDirectory() || fs.readdirSync(target).length > 0) throw new Error('恢复目标必须不存在或为空目录');
    fs.rmdirSync(target);
  }
  const temp = `${target}.restore-${crypto.randomBytes(8).toString('hex')}.tmp`;
  try {
    fs.mkdirSync(temp, { recursive: true });
    fs.chmodSync(temp, 0o700);
    for (const entry of fs.readdirSync(backupDir, { withFileTypes: true })) {
      if (entry.name === MANIFEST) continue;
      fs.cpSync(path.join(backupDir, entry.name), path.join(temp, entry.name), {
        recursive: true, errorOnExist: true, force: false,
      });
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, MANIFEST), 'utf8'));
    verifyAgainstManifest(temp, manifest);
    fs.renameSync(temp, target);
    return { success: true, targetDir: target, files: manifest.files.length };
  } catch (err) {
    if (fs.existsSync(temp)) fs.rmSync(temp, { recursive: true, force: true });
    throw err;
  }
}
