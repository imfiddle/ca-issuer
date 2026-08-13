// =============================================
// routes/system.routes.js —— 系统状态接口
// =============================================

import { Router } from 'express';
import { getCaStatus, MAX_CA_COUNT } from '../ca.js';
import { ALGORITHMS, ROOT_ALGORITHM_NAMES, SERVER_ALGORITHM_NAMES } from '../algorithms.js';

export function createSystemRouter(ctx) {
  const router = Router();

  // GET /api/status —— 系统状态汇总（前端首屏一次性拉取）
  router.get('/status', (req, res) => {
    const ca = getCaStatus(ctx.dataDir);
    res.json({
      success: true,
      version: '1.0',
      caReady: ca.ready,
      ca: ca.info
        ? { ...ca.info, remainingDays: Math.max(0, Math.floor((new Date(ca.info.notAfter).getTime() - Date.now()) / 86400000)) }
        : null,
      casList: ca.casList || [],
      maxCaCount: MAX_CA_COUNT,
      algorithms: SERVER_ALGORITHM_NAMES.map((name) => ({
        name,
        label: ALGORITHMS[name].label,
        note: name === 'ecdsa-p256' ? '更现代' : '兼容性好',
      })),
      rootAlgorithms: ROOT_ALGORITHM_NAMES.map((name) => ({
        name,
        label: ALGORITHMS[name].label,
        note: name === 'rsa-4096' ? '兼容性好' : '更现代',
      })),
      defaultAlgorithm: ctx.defaultAlgorithm,
      ipRestricted: ctx.allowedIps && ctx.allowedIps !== 'all' ? ctx.allowedIps : null,
    });
  });

  return router;
}
