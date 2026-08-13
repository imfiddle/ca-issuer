// =============================================
// routes/ca.routes.js —— 根 CA 管理接口（多根 CA 支持）
// =============================================

import { Router } from 'express';
import fs from 'node:fs';
import { getDb } from '../db.js';
import {
  generateRootCa,
  importRootCa,
  getCaStatus,
  getActiveCa,
  activateCa,
  deleteCa,
  caPaths,
} from '../ca.js';

const CA_ID_RE = /^ca_[A-Za-z0-9]+$/;

/** 计算根证书剩余天数 */
function remainingDays(notAfter) {
  return Math.max(0, Math.floor((new Date(notAfter).getTime() - Date.now()) / 86400000));
}

export function createCaRouter(ctx) {
  const router = Router();

  const sendCaCert = (res, id, filename) => {
    if (!CA_ID_RE.test(id)) return res.status(400).json({ error: '非法的根 CA ID' });
    if (!getDb().prepare('SELECT id FROM cas WHERE id = ? AND deleted = 0').get(id)) {
      return res.status(404).json({ error: '根 CA 不存在' });
    }
    const certPath = caPaths(ctx.dataDir, id).cert;
    if (!fs.existsSync(certPath)) return res.status(404).json({ error: '根证书不存在' });
    res.setHeader('Content-Type', 'application/x-pem-file');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(fs.readFileSync(certPath, 'utf8'));
  };

  // 为审计记录带上客户端信息
  const withClient = (req) => ({ ...ctx, ip: req.ip, ua: req.headers['user-agent'] || '' });

  // GET /api/ca/status —— 系统根 CA 状态（激活 CA + 全部列表）
  router.get('/status', (req, res) => {
    res.json(getCaStatus(ctx.dataDir));
  });

  // GET /api/ca/info —— 激活根 CA 详细信息（含剩余天数）
  router.get('/info', (req, res) => {
    const st = getCaStatus(ctx.dataDir);
    if (!st.ready) return res.status(400).json({ success: false, error: st.message });
    res.json({
      success: true,
      info: { ...st.info, remainingDays: remainingDays(st.info.notAfter) },
      casList: st.casList,
    });
  });

  // GET /api/ca/cert —— 下载当前激活根证书（供客户端安装信任）
  router.get('/cert', (req, res) => {
    const active = getActiveCa();
    if (!active) return res.status(404).json({ error: '根 CA 不存在' });
    return sendCaCert(res, active.id, 'ca.crt');
  });

  // GET /api/ca/:id/cert —— 下载指定根证书（历史证书链使用）
  router.get('/:id/cert', (req, res) => sendCaCert(res, req.params.id, `${req.params.id}.crt`));

  // POST /api/ca/generate —— 生成全新根 CA（新增并激活）
  router.post('/generate', async (req, res) => {
    try {
      const result = await generateRootCa(req.body, withClient(req));
      res.json(result);
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // POST /api/ca/import —— 导入已有根证书 + 私钥（新增并激活）
  router.post('/import', async (req, res) => {
    try {
      const result = await importRootCa(req.body, withClient(req));
      res.json(result);
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // POST /api/ca/activate —— 切换当前激活的根 CA
  router.post('/activate', (req, res) => {
    try {
      const { id } = req.body;
      if (!id) return res.status(400).json({ success: false, error: '缺少根 CA ID' });
      res.json(activateCa(ctx.dataDir, id));
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // DELETE /api/ca/:id —— 删除根 CA（激活中的不允许删除）
  router.delete('/:id', (req, res) => {
    try {
      res.json(deleteCa(ctx.dataDir, req.params.id));
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  return router;
}
