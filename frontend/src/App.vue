<script setup>
// =============================================
// App.vue —— 根组件（整个应用的"外壳"）
//
// 学习要点：
// - <script setup> 是 Vue3 的组合式 API 语法糖，逻辑写在里面
// - onMounted: 组件挂载完成后执行（类似旧版的 window.onload）
// - 这里做"首屏路由守卫"：启动时拉一次系统状态，
//   如果根 CA 未初始化就跳去 /init 向导页
// =============================================

import { onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { useCaStore } from './stores/ca';
import ToastContainer from './components/ToastContainer.vue';

const router = useRouter();
const caStore = useCaStore();
const copyrightStartYear = 2026;
const currentYear = new Date().getFullYear();
const copyrightYears = currentYear > copyrightStartYear
  ? `${copyrightStartYear}–${currentYear}`
  : String(copyrightStartYear);

onMounted(async () => {
  await caStore.refresh();
  // 未初始化根 CA → 强制进入初始化向导
  if (!caStore.ready && router.currentRoute.value.name !== 'init') {
    router.replace('/init');
  }
});
</script>

<template>
  <!-- 页面外壳：顶部标题栏 + 内容区（router-view 是路由出口） -->
  <div class="app-shell">
    <header class="app-header">
      <div class="header-left">
        <!-- 印章式 Logo：圆形金线框，像盖在文件上的章 -->
        <div class="logo">CA</div>
        <div>
          <h1>私有 CA 证书签发系统</h1>
          <div class="sub">PRIVATE CERTIFICATE AUTHORITY</div>
        </div>
      </div>

      <!-- 状态徽章（已就绪进入签发页，未初始化进入初始化页）+ 更换根 CA 入口 -->
      <div class="header-actions">
        <button
          class="badge"
          :class="caStore.ready ? (caStore.expiringSoon ? 'warn' : 'ok') : 'danger'"
          :title="caStore.ready ? '进入证书签发页面' : '进入根 CA 初始化页面'"
          @click="router.push(caStore.ready ? '/' : '/init')"
        >
          {{ caStore.ready
              ? (caStore.expiringSoon ? '根 CA 即将到期' : '根 CA 已就绪')
              : '根 CA 未初始化' }}
        </button>
        <!-- 已初始化时提供入口：返回初始化向导，可生成/导入新的根 CA -->
        <button v-if="caStore.ready" class="btn btn-ghost" @click="router.push('/init')">
          添加新根 CA
        </button>
      </div>
    </header>

    <main class="app-main">
      <router-view />
    </main>

    <footer class="app-footer">
      <span>v1.0</span>
      <span class="footer-separator" aria-hidden="true">·</span>
      <span>© {{ copyrightYears }} 又不聪明还学人家秃顶</span>
      <span class="footer-separator" aria-hidden="true">·</span>
      <a href="/LICENSE.txt" target="_blank" rel="noopener">MIT License</a>
    </footer>

    <!-- 全局提示容器：永远挂在最外层 -->
    <ToastContainer />
  </div>
</template>
