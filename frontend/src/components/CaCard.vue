<script setup>
// =============================================
// CaCard.vue —— 根 CA 信息卡片（多根 CA 支持）
//
// 学习要点：
// - 数据全部来自 Pinia store（useCaStore）
// - 多根 CA：casList 展示全部根 CA，每行可"使用"（切换激活）或"删除"
// - 下载根证书：a[download] 触发浏览器下载（下载的是当前激活的根证书）
// =============================================

import { computed } from 'vue';
import { useCaStore } from '../stores/ca';
import { useToastStore } from '../stores/toast';

const caStore = useCaStore();
const toast = useToastStore();

const info = computed(() => caStore.info);
const subject = computed(() => info.value?.subject || '-');

/** 主题 DN 太长时截断显示（保留 CN） */
function shortSubject(dn) {
  if (!dn) return '-';
  if (dn.length <= 42) return dn;
  const cnMatch = dn.match(/CN=([^,]+)/);
  return cnMatch ? cnMatch[1] : dn.slice(0, 42) + '…';
}

/** 格式化日期 */
function fmt(iso) {
  if (!iso) return '-';
  return new Date(iso).toLocaleDateString('zh-CN');
}

/** 下载当前激活根证书 */
function downloadCa() {
  const a = document.createElement('a');
  a.href = '/api/ca/cert';
  a.download = 'ca.crt';
  a.click();
  toast.success('已开始下载根证书');
}

/** 下载列表中指定的根证书 */
function downloadCaById(id) {
  const a = document.createElement('a');
  a.href = `/api/ca/${id}/cert`;
  a.download = `${id}.crt`;
  a.click();
}

/**
 * 复制根证书 PEM 到剪贴板（兜底方案：某些环境会拦截浏览器下载，
 * 复制内容后用文本编辑器粘贴保存为 ca.crt 即可）
 */
function copyWithLegacyApi(text) {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);
  const copied = document.execCommand('copy');
  textarea.remove();
  if (!copied) throw new Error('浏览器未允许复制');
}

async function copyCa() {
  try {
    const response = await fetch('/api/ca/cert');
    if (!response.ok) throw new Error(`证书下载失败 (${response.status})`);
    const pem = await response.text();
    if (!pem.trim()) throw new Error('证书内容为空');
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(pem);
      } catch {
        copyWithLegacyApi(pem);
      }
    } else {
      copyWithLegacyApi(pem);
    }
    toast.success('根证书已复制到剪贴板');
  } catch (err) {
    toast.error(`复制失败，请改用下载按钮（${err.message || '浏览器不支持剪贴板'}）`);
  }
}

/** 切换激活的根 CA */
async function switchCa(id) {
  try {
    await caStore.activate(id);
    toast.success('已切换根 CA，后续签发将使用它');
  } catch (err) {
    toast.error(err.message);
  }
}

/** 删除根 CA（先确认） */
async function removeCa(c) {
  if (!window.confirm(`确定删除根 CA「${shortSubject(c.subject)}」？\n证书和私钥文件将被删除，历史证书仍会保留该 CA 的名称。`)) return;
  try {
    await caStore.removeCa(c.id);
    toast.success('根 CA 已删除');
  } catch (err) {
    toast.error(err.message);
  }
}
</script>

<template>
  <div class="card">
    <div class="flex-between">
      <div class="card-title">
        根证书颁发机构
        <small>ROOT CA · {{ caStore.casList.length }}/{{ caStore.maxCaCount }}</small>
      </div>
      <div class="card-actions">
        <button class="btn" @click="copyCa">复制 PEM</button>
        <button class="btn" @click="downloadCa">下载根证书</button>
      </div>
    </div>

    <!-- 多根 CA 列表：选择"使用"切换激活，可删除非激活 CA -->
    <div v-if="caStore.casList.length > 1" class="ca-list">
      <div
        v-for="c in caStore.casList"
        :key="c.id"
        class="ca-item"
        :class="{ active: c.active }"
      >
        <div class="ca-item-main">
          <span class="mono ca-item-name">{{ shortSubject(c.subject) }}</span>
          <span class="ca-item-meta">
            {{ c.algorithm }} · 剩余 {{ c.remainingDays }} 天 · 已签发 {{ c.issuedCount || 0 }} 张
          </span>
        </div>
        <div class="ca-item-actions">
          <button class="btn btn-mini" @click="downloadCaById(c.id)">下载</button>
          <span v-if="c.active" class="ca-active-tag">当前</span>
          <template v-else>
            <button class="btn btn-mini" @click="switchCa(c.id)">使用</button>
            <button
              class="btn btn-mini btn-danger-mini"
              @click="removeCa(c)"
            >删除</button>
          </template>
        </div>
      </div>
    </div>

    <div v-if="info?.warnings?.length" class="ca-warning">
      <strong>兼容模式提醒</strong>
      <span v-for="warning in info.warnings" :key="warning">{{ warning }}</span>
    </div>

    <table class="ca-info-table">
      <tbody>
        <tr>
          <th style="width: 150px">主题 Subject</th>
          <td class="mono" style="word-break: break-all">{{ subject }}</td>
        </tr>
        <tr>
          <th>密钥算法</th>
          <td>{{ info?.keyAlgorithm || '-' }}</td>
        </tr>
        <tr>
          <th>证书签名算法</th>
          <td>{{ info?.signatureAlgorithm || '-' }}</td>
        </tr>
        <tr>
          <th>签名哈希</th>
          <td>{{ info?.signatureHash || '-' }}</td>
        </tr>
        <tr>
          <th>序列号 Serial</th>
          <td class="mono">{{ info?.serial || '-' }}</td>
        </tr>
        <tr>
          <th>生效 Valid From</th>
          <td>{{ fmt(info?.notBefore) }}</td>
        </tr>
        <tr>
          <th>过期 Valid Until</th>
          <td>
            {{ fmt(info?.notAfter) }}
            <span v-if="caStore.remainingDays !== null" class="hint">
              （剩余 {{ caStore.remainingDays }} 天）
            </span>
          </td>
        </tr>
      </tbody>
    </table>

    <details class="usage-guide">
      <summary>根证书安装指引</summary>
      <div class="guide-content">
        <p><strong>根证书安装在需要信任这些服务器证书的客户端设备上，不要把服务器证书放进根证书存储区。</strong></p>
        <p><strong>Windows：</strong>下载根证书 → 双击“安装证书” → 选择“本地计算机” → 放入“受信任的根证书颁发机构”。</p>
        <p><strong>macOS：</strong>下载后加入“系统”钥匙串 → 双击证书 → 展开“信任” → 设为“始终信任”。</p>
        <p><strong>Linux（以 Debian / Ubuntu 为例）：</strong>复制到 <code>/usr/local/share/ca-certificates/</code>，然后执行 <code>sudo update-ca-certificates</code>。RHEL / Fedora 通常复制到 <code>/etc/pki/ca-trust/source/anchors/</code> 后执行 <code>sudo update-ca-trust</code>；Arch Linux 通常复制到 <code>/etc/ca-certificates/trust-source/anchors/</code> 后执行 <code>sudo trust extract-compat</code>。其他发行版请按其系统证书管理工具操作。</p>
        <p><strong>iOS / iPadOS：</strong>将 <code>.crt</code> 文件传到设备并打开，按提示安装描述文件；然后进入“设置 → 通用 → 关于本机 → 证书信任设置”，开启对该根证书的完全信任。受设备管理策略限制时，可能需要管理员批准。</p>
        <p><strong>Android：</strong>将 <code>.crt</code> 文件传到设备，在“设置 → 安全与隐私（或安全）→ 更多安全设置 → 从设备存储安装”中选择证书，并选择“CA 证书”用途。不同 Android 版本和厂商界面名称可能不同；部分应用不信任用户安装的 CA，需使用应用自身的网络安全配置或设备管理策略。</p>
        <p>安装完成后，重新启动浏览器或相关客户端程序。</p>
      </div>
    </details>
  </div>
</template>

<style scoped>
/* 标题区操作按钮组 */
.card-actions { display: flex; gap: 10px; }

/* 多根 CA 列表：简洁行式 */
.ca-list {
  display: flex; flex-direction: column; gap: 8px;
  margin-bottom: 20px;
}
.ca-item {
  display: flex; justify-content: space-between; align-items: center; gap: 12px;
  padding: 12px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-secondary);
  transition: all 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.ca-item.active {
  border-color: var(--blue);
  background: var(--blue-bg);
}
.ca-item-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.ca-item-name { font-size: 13px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ca-item-meta { font-size: 12px; color: var(--text-faint); }
.ca-item-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.ca-active-tag {
  font-size: 12px; font-weight: 600; color: var(--blue);
  padding: 4px 12px; border-radius: var(--radius-pill);
  background: rgba(0, 113, 227, 0.12);
}
.btn-mini { padding: 7px 14px; font-size: 13px; }
.btn-danger-mini { background: rgba(215, 0, 21, 0.08); color: var(--danger); }
.btn-danger-mini:hover { background: rgba(215, 0, 21, 0.14); }
.ca-warning {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-bottom: 16px;
  padding: 12px 14px;
  border: 1px solid rgba(178, 80, 0, 0.24);
  border-radius: var(--radius);
  background: rgba(178, 80, 0, 0.06);
  color: var(--warn);
  font-size: 12px;
  line-height: 1.6;
}
.ca-warning strong { font-size: 13px; }
.usage-guide { margin-top: 18px; }
.usage-guide summary { cursor: pointer; color: var(--blue); font-size: 13px; font-weight: 500; }
.guide-content {
  margin-top: 12px;
  padding: 14px 16px;
  border-radius: var(--radius);
  background: var(--bg-secondary);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.7;
}
.guide-content p + p { margin-top: 6px; }
.guide-content strong { color: var(--text); }
.guide-content code { font-family: var(--mono); color: var(--text); }
.ca-info-table tr:last-child th,
.ca-info-table tr:last-child td { border-bottom: 1px solid var(--border); }
</style>
