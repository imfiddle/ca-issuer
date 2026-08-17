<script setup>
// =============================================
// SignForm.vue —— 证书签发表单（本项目的核心组件）
//
// 学习要点：
// 1. 动态列表：SAN 域名/IP 用数组 + v-for 渲染，添加/删除就是 push/splice
// 2. 响应式联动：有效期输入框的 max 和错误提示，随根证书剩余天数自动变化
// 3. 组件通信：签发成功后 emit('signed') 通知父组件刷新证书列表
// 4. 一次性私钥交付：私钥文本来自后端响应，前端用 Blob 生成下载，服务器不保存
// =============================================

import { ref, computed, watch } from 'vue';
import { apiPost } from '../api';
import { useCaStore } from '../stores/ca';
import { useToastStore } from '../stores/toast';

const caStore = useCaStore();
const toast = useToastStore();

// 声明组件对外事件：签发成功后通知父组件（DashboardView）刷新列表
const emit = defineEmits(['signed']);
const activeType = ref('tls');
const MAX_TLS_DAYS = 825;

// ---- 表单状态（ref：基本类型的响应式）----
const form = ref({
  commonName: '',
  organization: '',
  note: '',
  days: 365,
  algorithm: 'ecdsa-p256',
});
const sanDomains = ref([]); // 额外域名列表
const sanIPs = ref([]);     // 额外 IP 列表
const selectedAlgorithmNote = computed(() =>
  caStore.algorithms.find((alg) => alg.name === form.value.algorithm)?.note || ''
);

// ---- 有效期联动 ----
const remainingDays = computed(() => caStore.remainingDays);
const daysError = computed(() => {
  if (!form.value.days || form.value.days < 1) return '有效期至少为 1 天';
  if (activeType.value === 'tls' && form.value.days > MAX_TLS_DAYS) {
    return `TLS 证书有效期不能超过 ${MAX_TLS_DAYS} 天`;
  }
  if (remainingDays.value !== null && form.value.days > remainingDays.value) {
    return `不能超过根证书剩余有效期（${remainingDays.value} 天）`;
  }
  return '';
});

// 当根证书剩余天数变化时，把超限的有效期自动拉回上限
watch(remainingDays, (val) => {
  if (val !== null && form.value.days > val) form.value.days = val;
});

// ---- 动态 SAN 列表操作 ----
const addDomain = () => sanDomains.value.push('');
const addIp = () => sanIPs.value.push('');
const removeAt = (arr, idx) => arr.splice(idx, 1);

// ---- 提交与结果 ----
const submitting = ref(false);
const result = ref(null); // 签发结果 { certId, certificatePem, privateKeyPem, ... }

async function handleSubmit() {
  // 前端校验（后端还有一层兜底）
  const cn = form.value.commonName.trim();
  if (!cn) return toast.error(activeType.value === 'tls' ? '请填写通用名称 (CN)' : '请填写软件发布者名称 (CN)');
  if (daysError.value) return toast.error(daysError.value);

  submitting.value = true;
  result.value = null;
  privateKeyDownloaded.value = false; // 新证书 → 重置私钥下载状态
  try {
    const res = await apiPost('/api/certs', {
      type: activeType.value,
      commonName: cn,
      organization: activeType.value === 'code-signing' ? form.value.organization.trim() : '',
      note: form.value.note.trim(),
      sanDomains: sanDomains.value.filter((d) => d.trim()),
      sanIPs: sanIPs.value.filter((ip) => ip.trim()),
      days: form.value.days,
      algorithm: activeType.value === 'tls' ? form.value.algorithm : 'rsa-2048',
    });
    if (res.success) {
      result.value = res;
      toast.success('证书签发成功');
      emit('signed'); // 通知父组件：刷新证书列表
    }
  } catch (err) {
    toast.error(err.message);
  } finally {
    submitting.value = false;
  }
}

function selectType(type) {
  activeType.value = type;
  result.value = null;
  privateKeyDownloaded.value = false;
}

// ---- 一次性私钥下载 ----
function downloadText(content, filename) {
  const blob = new Blob([content], { type: 'application/x-pem-file' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url); // 释放内存
}

// 私钥"仅一次性交付"：下载后立即清空内存中的私钥并禁用按钮
const privateKeyDownloaded = ref(false);

function downloadPrivateKey() {
  if (!result.value || privateKeyDownloaded.value) return;
  downloadText(result.value.privateKeyPem, `${result.value.certId}.key`);
  privateKeyDownloaded.value = true;
  // 清空内存引用：即使页面不刷新也无法再次下载（服务器端本来就不保存）
  result.value.privateKeyPem = null;
  toast.info('私钥已交付（仅一次），请立即妥善保存');
}
</script>

<template>
  <div class="card">
    <div class="card-title">
      签发证书
      <small>ISSUE CERTIFICATE</small>
    </div>

    <div class="issue-tabs" role="tablist" aria-label="证书类型">
      <button :class="{ active: activeType === 'tls' }" role="tab" @click="selectType('tls')">
        签发 TLS 证书
      </button>
      <button :class="{ active: activeType === 'code-signing' }" role="tab" @click="selectType('code-signing')">
        签发软件签名证书
      </button>
    </div>

    <div class="form-grid">
      <div class="form-group full">
        <label>{{ activeType === 'tls' ? '通用名称 (CN)' : '软件发布者名称 (CN)' }} <span class="required">*</span></label>
        <input
          v-model="form.commonName"
          :placeholder="activeType === 'tls' ? '域名 或 IP，如 *.example.com / 192.168.1.100' : '如 Example Software Publisher'"
        />
        <span v-if="activeType === 'tls'" class="hint">
          填写域名自动写入 SAN 的 DNS 条目，填写 IP（含 IPv6）自动写入 IP 条目。
          浏览器访问地址必须与这里完全一致。支持通配符域名。
        </span>
        <span v-else class="hint">将显示为软件的签名发布者；软件签名证书不使用域名或 SAN。</span>
      </div>

      <div v-if="activeType === 'code-signing'" class="form-group full">
        <label>组织名称 (O) <span class="optional">可选</span></label>
        <input v-model="form.organization" placeholder="如 Example Company" />
      </div>

      <div class="form-group full">
        <label>备注 / 用途 <span class="optional">可选</span></label>
        <input v-model="form.note" maxlength="200" placeholder="如：家庭 NAS 管理后台 / WSUS 第三方更新签名" />
        <span class="hint">仅用于已签发证书清单管理，不会写入证书内容；签发后仍可修改。</span>
      </div>

      <div class="form-group">
        <label>有效期（天）</label>
        <input v-model.number="form.days" type="number" min="1" :max="activeType === 'tls' ? MAX_TLS_DAYS : undefined" />
        <span class="hint" :class="{ error: daysError }">
          {{ daysError || (activeType === 'tls'
            ? `TLS 证书有效期不能超过 ${MAX_TLS_DAYS} 天 · 根证书剩余 ${remainingDays ?? '-'} 天`
            : `根证书剩余 ${remainingDays ?? '-'} 天`) }}
        </span>
      </div>

      <div class="form-group">
        <label>签名算法</label>
        <select v-if="activeType === 'tls'" v-model="form.algorithm">
          <option v-for="alg in caStore.algorithms" :key="alg.name" :value="alg.name">
            {{ alg.label }}（{{ alg.note }}）
          </option>
        </select>
        <input v-else value="RSA 2048（兼容性好）" disabled />
        <span class="hint">
          {{ activeType === 'tls' ? selectedAlgorithmNote : '软件签名固定使用 RSA 2048，以兼容更多 Windows 环境。' }}
        </span>
      </div>
    </div>

    <!-- 额外域名（动态列表：v-for 渲染 + push/splice 增删） -->
    <div v-if="activeType === 'tls'" class="san-section">
      <div class="flex-between">
        <label>额外域名 (SAN)</label>
        <button type="button" class="btn btn-mini" @click="addDomain">+ 添加域名</button>
      </div>
      <div v-for="(d, i) in sanDomains" :key="i" class="san-row">
        <input v-model="sanDomains[i]" placeholder="如 www.example.com" />
        <button type="button" class="btn btn-mini btn-remove" @click="removeAt(sanDomains, i)">删除</button>
      </div>
    </div>

    <!-- 额外 IP -->
    <div v-if="activeType === 'tls'" class="san-section">
      <div class="flex-between">
        <label>额外 IP (SAN)</label>
        <button type="button" class="btn btn-mini" @click="addIp">+ 添加 IP</button>
      </div>
      <div v-for="(ip, i) in sanIPs" :key="i" class="san-row">
        <input v-model="sanIPs[i]" placeholder="如 10.0.0.1 / 2001:db8::1" />
        <button type="button" class="btn btn-mini btn-remove" @click="removeAt(sanIPs, i)">删除</button>
      </div>
    </div>

    <button class="btn btn-success btn-block mt-32" :disabled="submitting" @click="handleSubmit">
      {{ submitting ? '签发中...' : (activeType === 'tls' ? '签发 TLS 证书' : '签发软件签名证书') }}
    </button>

    <!-- 签发结果：证书内容 + 一次性私钥下载（带印章仪式感） -->
    <div v-if="result" class="result-box">
      <div class="flex-between">
        <strong class="success-text">证书已签发</strong>
        <span class="mono result-id">{{ result.certId }}</span>
      </div>
      <p class="hint" style="margin-top: 10px">证书内容（PEM）：</p>
      <pre class="code">{{ result.certificatePem }}</pre>
      <div class="result-actions">
        <button class="btn" @click="downloadText(result.certificatePem, result.certId + '.crt')">
          下载证书
        </button>
        <button
          class="btn btn-primary"
          :disabled="privateKeyDownloaded || !result.privateKeyPem"
          @click="downloadPrivateKey"
        >
          {{ privateKeyDownloaded ? '私钥已交付' : '下载私钥' }}
        </button>
      </div>
      <p class="warn-text">
        ◆ 私钥仅可下载一次，服务器端不保存 —— 请立即下载并妥善保管，丢失只能重新签发
      </p>
      <details v-if="result.type === 'tls'" class="deploy-guide">
        <summary>签发证书部署指引</summary>
        <div class="deploy-guide-content">
          <p><strong>这是 TLS 服务器证书，只用于服务器身份认证，不用于软件代码签名。</strong></p>
          <p>把下载的 <code>.crt</code> 证书和对应的 <code>.key</code> 私钥配置到服务器、NAS 或反向代理中；需要访问它的客户端只安装根证书。</p>
          <p><strong>Nginx：</strong><code>ssl_certificate server.crt;</code> 与 <code>ssl_certificate_key server.key;</code></p>
          <p><strong>Apache：</strong><code>SSLCertificateFile server.crt</code> 与 <code>SSLCertificateKeyFile server.key</code></p>
          <p><strong>IIS 或只接受 PFX 的设备：</strong>先将证书和私钥转换为 PFX，再导入服务器证书存储区；不要导入到“受信任的根证书颁发机构”。</p>
          <pre class="deploy-command">openssl pkcs12 -export -out server.pfx -inkey server.key -in server.crt -certfile ca.crt</pre>
        </div>
      </details>
      <details v-else class="deploy-guide">
        <summary>软件签名证书使用指引</summary>
        <div class="deploy-guide-content">
          <p><strong>这是内部软件代码签名证书，不用于 HTTPS、NAS 或反向代理。</strong></p>
          <p>先把根证书安装到客户端的“受信任的根证书颁发机构”，再把本证书安装到“受信任的发布者”。私钥只能由负责软件签名的人员保管。</p>
          <p>Windows SignTool 通常需要 PFX。把本次下载的证书和私钥转换为受密码保护的 PFX：</p>
          <pre class="deploy-command">openssl pkcs12 -export -out publisher.pfx -inkey publisher.key -in publisher.crt -certfile ca.crt</pre>
          <p>签名时使用 SHA-256；如果没有内网时间戳服务，证书过期后可能需要重新签名。</p>
          <pre class="deploy-command">signtool sign /f publisher.pfx /fd SHA256 MyApp.exe</pre>
        </div>
      </details>
    </div>
  </div>
</template>

<style scoped>
.san-section { margin-top: 20px; }
.san-section label { margin-bottom: 8px; display: block; }
.san-row { display: flex; gap: 10px; margin-top: 10px; }
.san-row input { flex: 1; }

.btn-mini { padding: 10px 16px; font-size: 13px; }
.btn-remove { background: rgba(215, 0, 21, 0.08); color: var(--danger); }
.btn-remove:hover { background: rgba(215, 0, 21, 0.14); }

.issue-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  padding: 5px;
  margin-bottom: 24px;
  border-radius: var(--radius);
  background: var(--bg-secondary);
}
.issue-tabs button {
  padding: 11px 16px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--text-muted);
  font: 500 14px var(--sans);
  cursor: pointer;
}
.issue-tabs button.active {
  background: #fff;
  color: var(--blue);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.09);
}

/* 结果框：签发回执（浅色 + 顶部细线） */
.result-box {
  margin-top: 22px;
  padding: 24px;
  border: 1px solid var(--border);
  border-top: 3px solid var(--success);
  border-radius: var(--radius-lg);
  background: var(--bg-secondary);
  animation: rise 0.5s cubic-bezier(0.22, 1, 0.36, 1) both;
}
.success-text { color: var(--success); font-weight: 600; font-size: 17px; }
.result-id { color: var(--text-faint); }
.result-actions { display: flex; gap: 12px; margin-top: 16px; }
.mt-24 { margin-top: 24px; }
.mt-32 { margin-top: 32px; }
.warn-text { margin-top: 16px; font-size: 12px; color: var(--warn); }
.deploy-guide { margin-top: 14px; }
.deploy-guide summary { cursor: pointer; color: var(--blue); font-size: 13px; font-weight: 500; }
.deploy-guide-content {
  margin-top: 10px;
  padding: 14px 16px;
  border-radius: var(--radius);
  background: #fff;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.7;
}
.deploy-guide-content p + p { margin-top: 6px; }
.deploy-guide-content strong { color: var(--text); }
.deploy-guide-content code { font-family: var(--mono); color: var(--text); }
.deploy-command { margin-top: 8px; padding: 10px; white-space: pre-wrap; word-break: break-all; }
</style>
