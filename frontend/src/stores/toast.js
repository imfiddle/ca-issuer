// =============================================
// stores/toast.js —— 全局消息提示（Pinia store 的第二个用例）
//
// 学习要点：
// - 跨组件触发 UI：任何组件调用 useToastStore().success('xxx')
//   页面右上角就会弹出提示。这就是"全局状态"的典型用法。
// - 计时器清理：setTimeout 到期后自动移除该条提示
// =============================================

import { defineStore } from 'pinia';

let seq = 0; // 递增序号，保证每条提示的 id 唯一

export const useToastStore = defineStore('toast', {
  state: () => ({
    items: [], // [{ id, message, type }]
  }),

  actions: {
    /** 核心方法：追加一条提示，duration 毫秒后自动消失 */
    show(message, type = 'info', duration = 4000) {
      const id = ++seq;
      this.items.push({ id, message, type });
      setTimeout(() => this.remove(id), duration);
    },

    /** 移除一条提示 */
    remove(id) {
      this.items = this.items.filter((item) => item.id !== id);
    },

    // 三个便捷方法（语义更清晰）
    success(message) { this.show(message, 'success'); },
    error(message) { this.show(message, 'error', 6000); },
    info(message) { this.show(message, 'info'); },
  },
});
