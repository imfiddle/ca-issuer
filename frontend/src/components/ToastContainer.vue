<script setup>
// =============================================
// ToastContainer.vue —— 全局消息提示容器
//
// 学习要点：
// - 这个组件"只负责显示"，不负责产生消息
// - 消息由任意组件通过 useToastStore().success('...') 产生
// - v-for 遍历 store 里的 items，每条渲染成一个提示条
// - :key 必须唯一，Vue 靠它高效地更新列表
// =============================================

import { useToastStore } from '../stores/toast';

const toastStore = useToastStore();
</script>

<template>
  <!-- 固定定位在右上角，z-index 保证浮在页面之上 -->
  <div class="toast-container">
    <transition-group name="toast">
      <div
        v-for="item in toastStore.items"
        :key="item.id"
        class="toast"
        :class="`toast-${item.type}`"
        @click="toastStore.remove(item.id)"
      >
        <span class="toast-dot"></span>
        {{ item.message }}
      </div>
    </transition-group>
  </div>
</template>

<style scoped>
.toast-container {
  position: fixed;
  top: 64px; /* 避开毛玻璃导航栏 */
  right: 24px;
  z-index: 1000;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.toast {
  display: flex; align-items: center; gap: 10px;
  padding: 14px 18px;
  border-radius: var(--radius-lg);
  font-size: 14px;
  cursor: pointer;
  background: #fff;
  border: 1px solid var(--border);
  color: var(--text);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.12);
  max-width: 340px;
}
.toast-dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; flex-shrink: 0; }
.toast-success { color: var(--success); }
.toast-error { color: var(--danger); }
.toast-info { color: var(--blue); }
.toast-success .toast-dot { background: var(--success); }
.toast-error .toast-dot { background: var(--danger); }
.toast-info .toast-dot { background: var(--blue); }

/* 进出场动画（transition-group 的钩子类） */
.toast-enter-active, .toast-leave-active { transition: all 0.28s cubic-bezier(0.22, 1, 0.36, 1); }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translateX(24px); }
</style>
