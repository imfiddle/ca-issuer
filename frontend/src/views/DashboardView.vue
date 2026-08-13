<script setup>
// =============================================
// DashboardView.vue —— 主面板（根 CA 已就绪时显示的页面）
//
// 学习要点：
// - 页面级组件：负责"组装"子组件，不写具体业务逻辑
// - 三个子组件通过"插槽关系"并列：
//     CaCard（根 CA 信息） / SignForm（签发） / CertList（列表）
// - 签发成功后，子组件之间如何通信？
//     SignForm 签发成功后调用 caStore.refresh()（刷新 CA 剩余天数），
//     并触发 CertList 的刷新（通过一个简单的刷新计数器 prop）
// =============================================

import { ref } from 'vue';
import CaCard from '../components/CaCard.vue';
import SignForm from '../components/SignForm.vue';
import CertList from '../components/CertList.vue';

// 刷新计数器：每次签发成功后 +1，CertList 监听它自动重新拉列表
const refreshTick = ref(0);
</script>

<template>
  <div>
    <CaCard />
    <SignForm @signed="refreshTick++" />
    <CertList :refresh-tick="refreshTick" />
  </div>
</template>
