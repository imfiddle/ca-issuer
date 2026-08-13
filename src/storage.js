import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** 同目录临时文件写入完成后，以原子且不覆盖已有文件的方式发布。 */
export function publishExclusive(target, data, mode) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomBytes(8).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(temp, data, { flag: 'wx', mode });
    fs.linkSync(temp, target);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

export function removeIfExists(file) {
  if (fs.existsSync(file)) fs.unlinkSync(file);
}
