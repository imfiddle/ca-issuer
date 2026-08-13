<script setup>
// =============================================
// CertList.vue —— 已签发证书列表
//
// 学习要点：
// - props: 父组件传入的 refresh-tick（刷新信号）。watch 监听它，
//   变化时自动重新拉取列表 —— 这是"父组件通知子组件刷新"的常见手法
// - onMounted: 首次挂载时加载一次
// - v-for + 表格渲染，SAN 以 JSON 形式存储，展示时解析
// =============================================

import { ref, computed, watch, onMounted } from 'vue';
import { apiGet } from '../api';
import { useToastStore } from '../stores/toast';

const props = defineProps({
  refreshTick: { type: Number, default: 0 },
});

const toast = useToastStore();
const certs = ref([]);
const loading = ref(false);
const activeType = ref('tls');
const visibleCerts = computed(() => certs.value.filter((cert) => (cert.type || 'tls') === activeType.value));
const tlsCount = computed(() => certs.value.filter((cert) => (cert.type || 'tls') === 'tls').length);
const codeSigningCount = computed(() => certs.value.filter((cert) => cert.type === 'code-signing').length);

/** 拉取证书列表 */
async function load() {
  loading.value = true;
  try {
    const res = await apiGet('/api/certs');
    certs.value = res.certs || [];
  } catch (err) {
    toast.error(err.message);
  } finally {
    loading.value = false;
  }
}

// 首次挂载加载一次
onMounted(load);

// 监听父组件的刷新信号
watch(() => props.refreshTick, load);

/** 格式化时间 */
function fmt(iso) {
  if (!iso) return '-';
  return new Date(iso).toLocaleString('zh-CN');
}

/** 从 SAN JSON 里提取可读的条目列表 */
function parseSan(sanJson) {
  try {
    const arr = JSON.parse(sanJson || '[]');
    return arr.map((n) => {
      if (n && (n.type === 'ip' || n.type === 'dns')) return n.value;
      return '';
    }).filter(Boolean).join(', ');
  } catch {
    return '-';
  }
}

/** 显示签发 CA；旧数据无法唯一确认时明确标记为未知 */
function caName(cert) {
  if (!cert.ca_id || !cert.ca_subject) return '未知';
  const cnMatch = cert.ca_subject.match(/CN=([^,]+)/);
  return cnMatch ? cnMatch[1] : cert.ca_subject;
}

/** 下载证书文件（a[download] 方式：不离开页面，失败时无整页错误） */
function downloadCert(id) {
  const a = document.createElement('a');
  a.href = `/api/certs/${id}/cert`;
  a.download = `${id}.crt`;
  a.click();
}

</script>

<template>
  <div class="card">
    <div class="flex-between">
      <div class="card-title">
        已签发证书
        <small>{{ certs.length }} ISSUED</small>
      </div>
      <button class="btn" :disabled="loading" @click="load">刷新</button>
    </div>

    <div class="cert-tabs" role="tablist" aria-label="已签发证书分类">
      <button :class="{ active: activeType === 'tls' }" role="tab" @click="activeType = 'tls'">
        TLS 证书 <span>{{ tlsCount }}</span>
      </button>
      <button :class="{ active: activeType === 'code-signing' }" role="tab" @click="activeType = 'code-signing'">
        软件签名证书 <span>{{ codeSigningCount }}</span>
      </button>
    </div>

    <div v-if="loading" class="empty">正在读取台账...</div>
    <div v-else-if="!visibleCerts.length" class="empty">
      <p class="empty-mark">空</p>
      <p>暂无已签发的{{ activeType === 'tls' ? ' TLS 证书' : '软件签名证书' }}</p>
    </div>

    <table v-else>
      <thead>
        <tr>
          <th>{{ activeType === 'tls' ? '通用名称' : '软件发布者' }}</th>
          <th v-if="activeType === 'tls'">SAN</th>
          <th>算法</th>
          <th>签发 CA</th>
          <th>过期时间</th>
          <th style="width: 88px"></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="cert in visibleCerts" :key="cert.id">
          <td class="mono">{{ cert.cn }}</td>
          <td v-if="activeType === 'tls'" class="hint" style="word-break: break-all">{{ parseSan(cert.san) }}</td>
          <td>{{ cert.algorithm }}</td>
          <td class="mono" :title="cert.ca_subject || '无法确认签发 CA'">{{ caName(cert) }}</td>
          <td>{{ fmt(cert.not_after) }}</td>
          <td>
            <button class="btn btn-mini" @click="downloadCert(cert.id)">证书</button>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.btn-mini { padding: 8px 14px; font-size: 13px; }
.empty-mark {
  font-family: var(--mono);
  font-size: 44px;
  color: var(--border-strong);
  line-height: 1;
  margin-bottom: 10px;
  letter-spacing: 0.2em;
}
.cert-tabs {
  display: flex;
  gap: 6px;
  padding: 5px;
  margin: 0 0 18px;
  border-radius: var(--radius);
  background: var(--bg-secondary);
}
.cert-tabs button {
  flex: 1;
  padding: 10px 14px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--text-muted);
  font: 500 14px var(--sans);
  cursor: pointer;
}
.cert-tabs button.active {
  background: #fff;
  color: var(--blue);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.09);
}
.cert-tabs span { margin-left: 5px; color: var(--text-faint); font-family: var(--mono); font-size: 11px; }
</style>
