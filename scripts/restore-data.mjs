import path from 'node:path';
import { restoreBackup } from '../src/backup.js';

const [backupDir, targetDir] = process.argv.slice(2);
if (!backupDir || !targetDir) throw new Error('用法: npm run restore -- /备份目录 /新的空数据目录');
const result = restoreBackup(backupDir, targetDir);
console.log(`✅ 已恢复 ${result.files} 个文件到: ${path.resolve(result.targetDir)}`);
console.log('下一步请运行 verify-data，验证主密码、CA 公私钥及证书链');
