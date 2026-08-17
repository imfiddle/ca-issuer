// =============================================
// routes/cert.routes.js —— 证书签发与查询接口
// =============================================

import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { signCertificate } from '../signer.js';
import { listCerts, updateCertNote, deleteCert, audit } from '../db.js';
import { ALGORITHMS, SERVER_ALGORITHM_NAMES } from '../algorithms.js';

// 证书 ID 只允许字母数字和下划线（防路径穿越）
const ID_RE = /^[A-Za-z0-9_]+$/;

export function createCertRouter(ctx) {
  const router = Router();

  // POST /api/certs —— 签发 TLS 或软件代码签名证书
  // 返回证书 PEM + 私钥 PEM（私钥一次性交付，服务器端不保存）
  router.post('/', async (req, res) => {
    try {
      const result = await signCertificate(req.body, { ...ctx, ip: req.ip, ua: req.headers['user-agent'] || '' });
      audit(result.type === 'code-signing' ? 'sign_code_cert' : 'sign_tls_cert', result.certId, req.ip, req.headers['user-agent'] || '');
      res.json({ success: true, ...result });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // GET /api/certs —— 已签发证书列表（SQLite 查询，毫秒级）
  router.get('/', (req, res) => {
    res.json({ success: true, certs: listCerts() });
  });

  // PATCH /api/certs/:id —— 修改管理备注（不改变证书内容）
  router.patch('/:id', (req, res) => {
    const { id } = req.params;
    if (!ID_RE.test(id)) return res.status(400).json({ success: false, error: '非法的证书 ID' });
    try {
      const result = updateCertNote(id, req.body?.note);
      audit('update_cert_note', `${id}:${result.note}`, req.ip, req.headers['user-agent'] || '');
      res.json(result);
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // DELETE /api/certs/:id —— 删除服务器保存的证书记录与证书文件
  router.delete('/:id', (req, res) => {
    const { id } = req.params;
    if (!ID_RE.test(id)) return res.status(400).json({ success: false, error: '非法的证书 ID' });
    try {
      const result = deleteCert(ctx.dataDir, id);
      audit('delete_cert', id, req.ip, req.headers['user-agent'] || '');
      res.json(result);
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // GET /api/certs/:id/cert —— 下载证书文件（明文 PEM）
  router.get('/:id/cert', (req, res) => {
    const { id } = req.params;
    if (!ID_RE.test(id)) return res.status(400).json({ error: '非法的证书 ID' });

    const certPath = path.join(ctx.dataDir, 'certs', `${id}.crt`);
    if (!fs.existsSync(certPath)) return res.status(404).json({ error: '证书不存在' });

    res.setHeader('Content-Type', 'application/x-pem-file');
    res.setHeader('Content-Disposition', `attachment; filename="${id}.crt"`);
    res.send(fs.readFileSync(certPath, 'utf8'));
  });

  // GET /api/certs/algorithms —— 支持的算法列表（前端下拉框用）
  router.get('/algorithms', (req, res) => {
    res.json({
      success: true,
      algorithms: SERVER_ALGORITHM_NAMES.map((name) => ({
        name,
        label: ALGORITHMS[name].label,
        note: name === 'ecdsa-p256' ? '更现代' : '兼容性好',
      })),
    });
  });

  return router;
}
