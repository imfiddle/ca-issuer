// =============================================
// stores/ca.js —— 根 CA 状态（Pinia store）
//
// 学习要点（Pinia 的核心概念）：
// - state:    存放数据（相当于组件里的 data，但全局共享）
// - getters:  从 state 派生的数据（相当于 computed）
// - actions:  修改数据的异步操作（相当于 methods）
//
// 为什么要用 Pinia？
// 根 CA 的信息被多个组件使用：顶部状态徽标、主面板的 CA 卡片、
// 签发表单（限制有效期上限）。放进 store 后，一处刷新全局生效。
//
// 多根 CA 支持：casList 保存全部根 CA，info 是"当前激活"的那一个，
// 签发表单/下载根证书都只对激活 CA 生效。
// =============================================

import { defineStore } from 'pinia';
import { apiGet, apiPost, apiDelete } from '../api';

export const useCaStore = defineStore('ca', {
  // ---- 状态 ----
  state: () => ({
    ready: false,        // 是否有可用的激活根 CA
    info: null,          // 激活根 CA 详情 { id, subject, notBefore, notAfter, ... }
    casList: [],         // 全部根 CA 列表 [{ id, subject, algorithm, active, remainingDays, ... }]
    maxCaCount: 3,       // 后端允许保留的根 CA 数量上限
    algorithms: [],      // 支持的签发算法列表 [{name, label}]
    rootAlgorithms: [],  // 新生成根 CA 的算法列表 [{name, label, note}]
    defaultAlgorithm: 'ecdsa-p256', // 后端配置的默认算法
    ipRestricted: null,  // IP 白名单配置（非空字符串表示开启了限制）
    loading: false,      // 是否正在请求
  }),

  // ---- 派生数据 ----
  getters: {
    /** 根证书剩余天数（签发表单用它限制有效期） */
    remainingDays: (state) => state.info?.remainingDays ?? null,

    /** 根证书是否快过期（剩余不足 30 天时提醒） */
    expiringSoon: (state) => {
      if (!state.info?.remainingDays) return false;
      return state.info.remainingDays <= 30;
    },

    /** 当前激活的根 CA */
    activeCa: (state) => state.casList.find((c) => c.active) || null,
  },

  // ---- 操作 ----
  actions: {
    /** 拉取系统状态并刷新全部 CA 信息（App 启动时、签发成功后调用） */
    async refresh() {
      this.loading = true;
      try {
        const st = await apiGet('/api/status');
        this.ready = st.caReady;
        this.info = st.ca;
        this.casList = st.casList || [];
        this.maxCaCount = st.maxCaCount || 3;
        this.algorithms = st.algorithms || [];
        this.rootAlgorithms = st.rootAlgorithms || [];
        this.defaultAlgorithm = st.defaultAlgorithm || 'ecdsa-p256';
        this.ipRestricted = st.ipRestricted;
      } finally {
        this.loading = false;
      }
    },

    /** 切换激活的根 CA（后续签发使用它） */
    async activate(id) {
      await apiPost('/api/ca/activate', { id });
      await this.refresh();
    },

    /** 删除一个根 CA（后端会拒绝删除当前激活的） */
    async removeCa(id) {
      await apiDelete(`/api/ca/${id}`);
      await this.refresh();
    },
  },
});
