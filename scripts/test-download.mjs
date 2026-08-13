import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox','--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });

// 监听请求失败与页面错误
page.on('requestfailed', (req) => console.log('请求失败:', req.url(), '->', req.failure()?.errorText));
page.on('console', (msg) => { if (msg.type() === 'error') console.log('页面JS错误:', msg.text()); });

await page.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(800);

// 找"下载根证书"按钮
const btn = page.getByRole('button', { name: '下载根证书' });
console.log('按钮数量:', await btn.count());
if (await btn.count() > 0) {
  // 监听下载事件
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 8000 }).catch(() => null),
    btn.first().click(),
  ]);
  if (download) {
    const path = await download.path();
    const suggested = download.suggestedFilename();
    console.log('下载触发成功: 文件名 =', suggested, '| 大小 =', path ? (await import('node:fs')).statSync(path).size + 'B' : 'N/A');
  } else {
    console.log('❌ 没有触发下载事件（可能被浏览器拦截）');
  }
} else {
  console.log('❌ 页面上找不到"下载根证书"按钮');
}
await page.screenshot({ path: '/tmp/dl-page.png' });
await browser.close();
