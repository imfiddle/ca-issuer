import path from 'node:path';
import { createBackup } from '../src/backup.js';

if (process.env.CONFIRM_SERVICE_STOPPED !== 'yes') {
  throw new Error('请先停止服务，再设置 CONFIRM_SERVICE_STOPPED=yes 执行备份');
}
const backupRoot = process.argv[2];
if (!backupRoot) throw new Error('用法: npm run backup -- /备份保存目录');
const result = createBackup(process.env.DATA_DIR || './data', backupRoot);
console.log(`✅ 一致性备份完成: ${path.resolve(result.backupDir)}`);
