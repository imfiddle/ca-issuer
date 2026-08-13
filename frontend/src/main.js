// =============================================
// main.js —— 前端入口
//
// 学习要点：Vue 应用的"三件套"装配过程
// 1. createApp(App) 创建应用实例（App 是根组件）
// 2. app.use(pinia) 挂载状态管理（所有 store 都可以用了）
// 3. app.use(router) 挂载路由（页面跳转生效）
// 4. app.mount('#app') 把应用渲染到 index.html 的 <div id="app">
// =============================================

import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import router from './router';
import './styles/main.css';

// 离线字体：仅保留等宽数据字（JetBrains Mono）。
// 界面正文字体用系统栈（macOS 上即 SF Pro，与苹果官网一致，无需打包）
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';

const app = createApp(App);

app.use(createPinia()); // Pinia 要在 router 之前装，因为路由守卫/组件里可能用到 store
app.use(router);

app.mount('#app');
