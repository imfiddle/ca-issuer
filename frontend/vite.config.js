// =============================================
// vite.config.js —— Vite 构建配置
//
// 学习要点：
// - plugins: Vue 单文件组件（.vue）需要这个插件才能编译
// - server.proxy: 开发模式下，浏览器里的 /api 请求会被转发到后端
//   （后端跑在 9527），这样前端和后端分开开发互不干扰，
//   且不存在跨域问题。生产环境则由后端直接托管构建产物。
// =============================================

import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    // 开发代理：把 /api 前缀的请求转发给后端服务
    proxy: {
      '/api': {
        target: process.env.VITE_BACKEND_URL || `http://127.0.0.1:${process.env.PORT || '9527'}`,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist', // 构建产物目录（后端 Dockerfile 会拷贝它）
  },
});
