import { verifyDataDirectory } from '../src/data-verification.js';

const dataDir = process.argv[2] || process.env.DATA_DIR || './data';
const result = await verifyDataDirectory(dataDir, process.env.MASTER_PASSWORD || '');
for (const warning of result.warnings) console.warn(`⚠️ ${warning}`);
for (const error of result.errors) console.error(`❌ ${error}`);
if (!result.success) process.exit(1);
console.log(`✅ 数据验证通过: ${result.caCount} 个可用根 CA，${result.certCount} 张已签发证书`);
