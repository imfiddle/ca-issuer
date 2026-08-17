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
import { apiDelete, apiGet, apiPatch } from '../api';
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
const editingId = ref(null);
const noteDraft = ref('');
const savingNote = ref(false);

/** 拉取证书列表 */
async function load() {
  loading.value = true;
  try {
    const res = await apiGet('/api/certs');
    certs.value = res.certs || [];
    editingId.value = null;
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

function startEditNote(cert) {
  editingId.value = cert.id;
  noteDraft.value = cert.note || '';
}

function cancelEditNote() {
  editingId.value = null;
  noteDraft.value = '';
}

async function saveNote(cert) {
  if (savingNote.value || editingId.value !== cert.id) return;
  savingNote.value = true;
  try {
    const res = await apiPatch(`/api/certs/${cert.id}`, { note: noteDraft.value });
    cert.note = res.note || '';
    toast.success('备注已自动保存');
    cancelEditNote();
  } catch (err) {
    toast.error(err.message);
  } finally {
    savingNote.value = false;
  }
}

async function removeCert(cert) {
  const label = cert.note ? `「${cert.note}」` : `「${cert.cn}」`;
  if (!window.confirm(`确定删除证书${label}？\n服务器保存的证书文件和清单记录会被删除；已下载或部署到其他设备的证书不会被撤销。`)) return;
  const confirmation = window.prompt(`为防止误删，请输入 DELETE 确认删除证书「${cert.cn}」`);
  if (confirmation !== 'DELETE') {
    if (confirmation !== null) toast.info('删除已取消：确认文本不匹配');
    return;
  }
  try {
    await apiDelete(`/api/certs/${cert.id}`);
    certs.value = certs.value.filter((item) => item.id !== cert.id);
    toast.success('证书已删除');
  } catch (err) {
    toast.error(err.message);
  }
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

    <table v-else class="cert-table">
      <colgroup>
        <col :class="activeType === 'tls' ? 'name-col tls-name-col' : 'name-col code-name-col'" />
        <col v-if="activeType === 'tls'" class="san-col" />
        <col class="algorithm-col" />
        <col class="ca-col" />
        <col class="expiry-col" />
        <col class="note-col" />
        <col class="actions-col" />
      </colgroup>
      <thead>
        <tr>
          <th>{{ activeType === 'tls' ? '通用名称' : '软件发布者' }}</th>
          <th v-if="activeType === 'tls'">SAN</th>
          <th class="algorithm-col">算法</th>
          <th class="ca-col">签发 CA</th>
          <th class="expiry-col">过期时间</th>
          <th>备注 / 用途</th>
          <th class="cert-actions" style="width: 42px"></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="cert in visibleCerts" :key="cert.id">
          <td class="mono">{{ cert.cn }}</td>
          <td v-if="activeType === 'tls'" class="hint" style="word-break: break-all">{{ parseSan(cert.san) }}</td>
          <td class="algorithm-col">{{ cert.algorithm }}</td>
          <td class="ca-col mono" :title="cert.ca_subject || '无法确认签发 CA'">{{ caName(cert) }}</td>
          <td class="expiry-col">{{ fmt(cert.not_after) }}</td>
          <td class="note-cell">
            <template v-if="editingId === cert.id">
              <input
                v-model="noteDraft"
                class="note-input"
                maxlength="200"
                autofocus
                :disabled="savingNote"
                @blur="saveNote(cert)"
                @keyup.enter.prevent="saveNote(cert)"
                @keyup.esc.stop="cancelEditNote"
              />
            </template>
            <template v-else>
              <span
                class="note-text"
                :class="{ 'note-empty': !cert.note }"
                :title="cert.note || '点击填写备注'"
                @click="startEditNote(cert)"
              >{{ cert.note || '未填写' }}</span>
            </template>
          </td>
          <td class="cert-actions">
            <details class="cert-menu">
              <summary aria-label="更多操作">⋯</summary>
              <button type="button" @click="downloadCert(cert.id)">下载证书</button>
              <button type="button" @click="removeCert(cert)">删除证书</button>
            </details>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.cert-table th, .cert-table td { padding: 10px 8px; font-size: 13px; }
.cert-table { table-layout: fixed; }
.cert-table th.cert-actions, .cert-table td.cert-actions { padding-right: 0; text-align: right; white-space: nowrap; }
.cert-table .tls-name-col { width: 16%; }
.cert-table .san-col { width: 24%; }
.cert-table .code-name-col { width: 28%; }
.cert-table .algorithm-col { width: 13%; min-width: 108px; }
.cert-table .ca-col { width: 10%; min-width: 110px; }
.cert-table .expiry-col { width: 19%; }
.cert-table .note-col { width: 17%; }
.cert-table .actions-col { width: 42px; }
.cert-table .algorithm-col, .cert-table .ca-col, .cert-table .expiry-col { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.btn-mini { padding: 7px 10px; font-size: 12px; }
.note-cell { min-width: 150px; max-width: 240px; }
.note-text { display: inline-block; max-width: 220px; overflow: hidden; text-overflow: ellipsis; vertical-align: middle; white-space: nowrap; cursor: text; }
.note-empty { color: var(--text-faint); }
.note-input { width: 100%; min-width: 120px; box-sizing: border-box; padding: 6px 8px; font-size: 12px; }
.cert-menu { position: relative; display: inline-block; margin-left: 4px; vertical-align: middle; }
.cert-menu summary { width: 28px; height: 28px; border-radius: 7px; color: var(--text-muted); cursor: pointer; font-size: 18px; line-height: 24px; list-style: none; text-align: center; }
.cert-menu summary::-webkit-details-marker { display: none; }
.cert-menu summary:hover { background: var(--bg-secondary); color: var(--text); }
.cert-menu button { display: block; position: absolute; z-index: 2; right: 0; min-width: 104px; padding: 8px 10px; border: 1px solid var(--border); background: #fff; color: var(--text); cursor: pointer; font: 13px var(--sans); text-align: left; }
.cert-menu button:first-of-type { top: 32px; border-radius: 7px 7px 0 0; }
.cert-menu button:last-of-type { top: 65px; border-top: 0; border-radius: 0 0 7px 7px; color: var(--danger); }
.cert-menu button:hover { background: var(--bg-secondary); }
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
