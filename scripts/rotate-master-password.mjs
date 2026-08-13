import { rotateMasterPassword } from '../src/password-rotation.js';

if (process.env.CONFIRM_SERVICE_STOPPED !== 'yes') {
  throw new Error('请先停止服务，再设置 CONFIRM_SERVICE_STOPPED=yes 执行轮换');
}

const result = await rotateMasterPassword({
  dataDir: process.env.DATA_DIR || './data',
  oldPassword: process.env.OLD_MASTER_PASSWORD || '',
  newPassword: process.env.NEW_MASTER_PASSWORD || '',
});
for (const warning of result.warnings) console.warn(`⚠️ ${warning}`);
console.log(`✅ 主密码轮换完成，共重新加密 ${result.rotated} 个根 CA 私钥`);
