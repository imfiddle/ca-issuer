// =============================================
// router/index.js —— 路由配置
//
// 学习要点：
// - createWebHistory: 使用 HTML5 History 模式（URL 里没有 #，如 /init）
//   （后端已配置 SPA 回退，刷新任意路径都会返回 index.html）
// - 本项目只有两个页面：
//   /      → DashboardView（主面板：签发证书、证书列表）
//   /init  → InitView（初始化向导：生成或导入根 CA）
// =============================================

import { createRouter, createWebHistory } from 'vue-router';
import InitView from '../views/InitView.vue';
import DashboardView from '../views/DashboardView.vue';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'dashboard', component: DashboardView },
    { path: '/init', name: 'init', component: InitView },
  ],
});

export default router;
