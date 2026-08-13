<script setup>
// =============================================
// InitView.vue —— 初始化向导（根 CA 未初始化时显示的页面）
//
// 学习要点：
// - 两个模式用"分段控件"切换（01 导入 / 02 生成），v-model 绑定 mode
// - 等高技巧：两个模式面板用 CSS Grid 叠在同一格（grid-area: 1/1），
//   隐藏的面板用 visibility:hidden 保留占位 → 切换时容器高度不跳动
// - 导入模式支持【文件上传】（主）和【手动粘贴 PEM】（备选）
// - 成功后刷新 store，路由跳回主面板
// =============================================

import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { useRouter, onBeforeRouteLeave } from 'vue-router';
import { apiPost } from '../api';
import { useCaStore } from '../stores/ca';
import { useToastStore } from '../stores/toast';

const router = useRouter();
const caStore = useCaStore();
const toast = useToastStore();

// ---- 模式切换：01 导入已有根 CA（默认）/ 02 生成新根 CA ----
const mode = ref('import');
const submitting = ref(false);
const generatedResult = ref(null);
const rootPrivateKeyDownloaded = ref(false);

// ---- 生成模式表单 ----
const genForm = ref({
  commonName: 'MyHomeCA',
  org: 'MyHome',
  country: 'CN',
  state: 'Shandong',   // 省/州（可改）
  locality: 'Zaozhuang', // 城市（可改）
  days: 9999, // 默认约 27 年（长期使用）
  algorithm: 'ecdsa-p384',
});

// ---- 导入模式状态 ----
const importForm = ref({ certificate: '', privateKey: '' });
const certFile = ref(null); // 选中的证书文件（用于显示文件名）
const keyFile = ref(null);  // 选中的私钥文件
const showPaste = ref(false); // 是否展开"手动粘贴"高级选项

// 算法下拉选项来自后端（store 里已拉取）
const algorithmOptions = computed(() => caStore.rootAlgorithms);

/** FileReader 封装：把文件内容读成文本（PEM） */
function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => resolve(e.target.result);
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsText(file);
  });
}

/** 选择证书文件（<input type="file"> 的 change 事件） */
async function onCertFile(e) {
  const f = e.target.files?.[0];
  if (!f) return;
  certFile.value = f;
  try {
    importForm.value.certificate = await readFileAsText(f);
  } catch (err) {
    toast.error(err.message);
  }
}

/** 选择私钥文件 */
async function onKeyFile(e) {
  const f = e.target.files?.[0];
  if (!f) return;
  keyFile.value = f;
  try {
    importForm.value.privateKey = await readFileAsText(f);
  } catch (err) {
    toast.error(err.message);
  }
}

/** 拖拽文件到上传区（dataTransfer.files[0]） */
function onDrop(e, kind) {
  const f = e.dataTransfer.files?.[0];
  if (!f) return;
  const fakeEvent = { target: { files: [f] } };
  if (kind === 'cert') onCertFile(fakeEvent);
  else onKeyFile(fakeEvent);
}

async function handleGenerate() {
  submitting.value = true;
  try {
    generatedResult.value = await apiPost('/api/ca/generate', genForm.value);
    rootPrivateKeyDownloaded.value = false;
    toast.success('根 CA 生成成功，请立即下载根私钥');
    await caStore.refresh();
  } catch (err) {
    toast.error(err.message);
  } finally {
    submitting.value = false;
  }
}

function downloadText(content, filename) {
  const blob = new Blob([content], { type: 'application/x-pem-file' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function downloadGeneratedCert() {
  if (!generatedResult.value) return;
  const a = document.createElement('a');
  a.href = `/api/ca/${generatedResult.value.id}/cert`;
  a.download = `${generatedResult.value.id}.crt`;
  a.click();
}

function downloadGeneratedPrivateKey() {
  if (!generatedResult.value?.privateKeyPem || rootPrivateKeyDownloaded.value) return;
  downloadText(generatedResult.value.privateKeyPem, `${generatedResult.value.id}.key`);
  generatedResult.value.privateKeyPem = null;
  rootPrivateKeyDownloaded.value = true;
  toast.info('根私钥已一次性交付，请离线加密保存');
}

function continueToDashboard() {
  router.replace('/');
}

function hasUndeliveredRootKey() {
  return !!generatedResult.value?.privateKeyPem && !rootPrivateKeyDownloaded.value;
}

// 根私钥仍在当前页面内存中时，禁止通过顶部状态、后退等方式离开。
onBeforeRouteLeave(() => {
  if (!hasUndeliveredRootKey()) return true;
  toast.error('根私钥尚未下载，请先完成一次性交付后再离开本页面');
  return false;
});

// 刷新、关闭标签页或关闭浏览器无法由应用完全禁止，因此使用原生离开警告兜底。
function warnBeforeUnload(event) {
  if (!hasUndeliveredRootKey()) return;
  event.preventDefault();
  event.returnValue = '';
}

onMounted(() => window.addEventListener('beforeunload', warnBeforeUnload));
onBeforeUnmount(() => window.removeEventListener('beforeunload', warnBeforeUnload));

async function handleImport() {
  submitting.value = true;
  try {
    const result = await apiPost('/api/ca/import', importForm.value);
    if (result.warnings?.length) toast.info(`根 CA 导入成功。${result.warnings[0]}`);
    else toast.success('根 CA 导入成功');
    await caStore.refresh();
    router.replace('/');
  } catch (err) {
    toast.error(err.message);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="init-wrap">
    <div class="card init-card">
      <div class="card-title">
        初始化根证书颁发机构
        <small>INITIALIZATION</small>
      </div>
      <p class="intro">
        根 CA 是整个信任体系的基础，它签发的所有 TLS 和软件签名证书都会被安装了本根证书的设备信任。
        可以<strong>导入已有的根证书</strong>，也可以<strong>生成全新的根 CA</strong>。
      </p>

      <!-- 分段控件（苹果风格：胶囊容器 + 选中白底） -->
      <div class="segmented">
        <label :class="{ active: mode === 'import' }">
          <input type="radio" value="import" v-model="mode" />
          <span class="seg-num">01</span> 导入已有根 CA
        </label>
        <label :class="{ active: mode === 'generate' }">
          <input type="radio" value="generate" v-model="mode" />
          <span class="seg-num">02</span> 生成新根 CA
        </label>
      </div>

      <!-- 等高：两个面板叠在同一网格格 -->
      <div class="mode-panes">
        <!-- ============ 01 导入模式 ============ -->
        <div class="mode-pane" :class="{ hidden: mode !== 'import' }">
          <div class="compat-notice">
            <strong>旧根证书兼容说明</strong>
            缺少 Key Usage 扩展、但满足自签名、CA:TRUE、私钥匹配等安全条件的旧根 CA 可以导入，导入后页面会持续显示警告；如果证书已声明 Key Usage，则必须包含 keyCertSign。
          </div>

          <div class="form-group full">
            <label>根证书文件 (.crt) <span class="required">*</span></label>
            <div
              class="upload-box"
              :class="{ filled: certFile }"
              @click="$refs.certInput.click()"
              @dragover.prevent
              @drop.prevent="onDrop($event, 'cert')"
            >
              <input ref="certInput" type="file" accept=".crt,.cer,.pem" style="display: none" @change="onCertFile" />
              <template v-if="certFile">
                <span class="upload-name mono">{{ certFile.name }}</span>
                <span class="upload-hint">点击更换</span>
              </template>
              <template v-else>
                <span class="upload-plus">＋</span>
                <span class="upload-hint">点击选择或拖拽证书文件（PEM 格式）</span>
              </template>
            </div>
          </div>

          <div class="form-group full mt-16">
            <label>根私钥文件 (.key) <span class="required">*</span></label>
            <div
              class="upload-box"
              :class="{ filled: keyFile }"
              @click="$refs.keyInput.click()"
              @dragover.prevent
              @drop.prevent="onDrop($event, 'key')"
            >
              <input ref="keyInput" type="file" accept=".key,.pem" style="display: none" @change="onKeyFile" />
              <template v-if="keyFile">
                <span class="upload-name mono">{{ keyFile.name }}</span>
                <span class="upload-hint">点击更换</span>
              </template>
              <template v-else>
                <span class="upload-plus">＋</span>
                <span class="upload-hint">点击选择或拖拽私钥文件（PEM 格式）</span>
              </template>
            </div>
            <span class="hint">支持 RSA / ECDSA 私钥；导入后私钥将加密存储，原文件可删除</span>
          </div>

          <!-- 备选：手动粘贴 PEM（折叠） -->
          <details class="paste-toggle" @toggle="showPaste = $event.target.open">
            <summary>需要手动粘贴 PEM 文本？</summary>
            <div v-if="showPaste" class="paste-area">
              <textarea
                v-model="importForm.certificate"
                rows="4"
                placeholder="-----BEGIN CERTIFICATE-----..."
              ></textarea>
              <textarea
                v-model="importForm.privateKey"
                rows="4"
                placeholder="-----BEGIN PRIVATE KEY-----..."
              ></textarea>
            </div>
          </details>

          <button class="btn btn-primary btn-block mt-16" :disabled="submitting" @click="handleImport">
            {{ submitting ? '导入中...' : '导入根 CA' }}
          </button>
        </div>

        <!-- ============ 02 生成模式 ============ -->
        <div class="mode-pane" :class="{ hidden: mode !== 'generate' }">
          <template v-if="!generatedResult">
            <div class="form-grid">
            <div class="form-group full">
              <label>根 CA 名称 (CN) <span class="required">*</span></label>
              <input v-model="genForm.commonName" placeholder="如 MyHomeCA" />
              <span class="hint">将显示在客户端"受信任的根证书"中</span>
            </div>
            <div class="form-group">
              <label>组织名称 (O)</label>
              <input v-model="genForm.org" />
            </div>
            <div class="form-group">
              <label>国家 (C)</label>
              <input v-model="genForm.country" maxlength="2" placeholder="CN" />
            </div>
            <div class="form-group">
              <label>省份 (ST) <span class="optional">可选</span></label>
              <input v-model="genForm.state" placeholder="Shandong" />
            </div>
            <div class="form-group">
              <label>城市 (L) <span class="optional">可选</span></label>
              <input v-model="genForm.locality" placeholder="Zaozhuang" />
            </div>
            <div class="form-group">
              <label>签名算法</label>
              <select v-model="genForm.algorithm">
                <option v-for="alg in algorithmOptions" :key="alg.name" :value="alg.name">
                  {{ alg.label }}（{{ alg.note }}）
                </option>
              </select>
              <span class="hint">RSA 4096 兼容性好；ECDSA P-384 更现代。</span>
            </div>
            <div class="form-group">
              <label>有效期（天）</label>
              <input v-model.number="genForm.days" type="number" min="1" />
              <span class="hint">根证书不建议低于 15 年</span>
            </div>
            </div>
            <div class="root-key-notice">
              <strong>根私钥仅在生成成功后提供一次下载。</strong>
              请准备安全的离线存储位置；根私钥不能部署到普通服务器，也不能与公开的根证书放在一起。
            </div>
            <button class="btn btn-primary btn-block mt-16" :disabled="submitting" @click="handleGenerate">
              {{ submitting ? '生成中...' : '生成根 CA' }}
            </button>
          </template>

          <div v-else class="generated-result">
            <strong class="generated-title">根 CA 已生成</strong>
            <p>请先下载根私钥并安全保存。离开本页面后，系统不会再次提供私钥下载。</p>
            <div class="generated-actions">
              <button class="btn" @click="downloadGeneratedCert">下载根证书 (.crt)</button>
              <button
                class="btn btn-primary"
                :disabled="rootPrivateKeyDownloaded || !generatedResult.privateKeyPem"
                @click="downloadGeneratedPrivateKey"
              >
                {{ rootPrivateKeyDownloaded ? '根私钥已交付' : '下载根私钥 (.key)' }}
              </button>
            </div>
            <div class="root-key-warning">
              <strong>重要：</strong>任何获得根私钥的人都能签发被该根 CA 信任的证书。建议将它保存在加密 U 盘、密码保险库或其他离线介质中，并至少保留一份异地副本。
            </div>
            <button
              class="btn btn-success btn-block mt-16"
              :disabled="!rootPrivateKeyDownloaded"
              @click="continueToDashboard"
            >
              进入证书签发页面
            </button>
            <span v-if="!rootPrivateKeyDownloaded" class="hint key-required">下载根私钥后才能继续</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.init-wrap { display: flex; justify-content: center; }
.init-card { max-width: 660px; width: 100%; }
.intro { color: var(--text-muted); font-size: 15px; margin-bottom: 24px; }
.intro strong { color: var(--text); font-weight: 600; }
.root-key-notice,
.root-key-warning {
  margin-top: 16px;
  padding: 14px 16px;
  border-radius: var(--radius);
  background: rgba(178, 80, 0, 0.08);
  color: var(--warn);
  font-size: 12px;
  line-height: 1.7;
}
.root-key-notice strong,
.root-key-warning strong { color: var(--text); }
.generated-result { text-align: center; padding: 12px 0 4px; }
.generated-title { display: block; color: var(--success); font-size: 20px; margin-bottom: 8px; }
.generated-result > p { color: var(--text-muted); font-size: 14px; }
.generated-actions { display: flex; justify-content: center; gap: 10px; margin-top: 22px; }
.key-required { display: block; margin-top: 8px; color: var(--warn); }

/* 分段控件（苹果风） */
.segmented {
  display: flex;
  background: var(--bg-secondary);
  border-radius: var(--radius-pill);
  padding: 3px;
  margin-bottom: 26px;
}
.segmented label {
  flex: 1;
  display: flex; align-items: center; justify-content: center; gap: 8px;
  padding: 10px 16px;
  border-radius: var(--radius-pill);
  color: var(--text-muted);
  font-size: 15px; font-weight: 500;
  cursor: pointer;
  transition: all 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.segmented label.active {
  background: #fff;
  color: var(--text);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08), 0 1px 2px rgba(0, 0, 0, 0.04);
}
.seg-num { font-family: var(--mono); font-size: 11px; color: var(--blue); font-weight: 400; }
.segmented input { display: none; }

/* 等高：两个面板叠在同一格 */
.mode-panes { display: grid; }
.mode-pane { grid-area: 1 / 1; transition: opacity 0.22s ease, visibility 0.22s; }
.mode-pane.hidden { visibility: hidden; opacity: 0; pointer-events: none; }

.compat-notice {
  margin-bottom: 16px;
  padding: 12px 14px;
  border: 1px solid rgba(178, 80, 0, 0.24);
  border-radius: var(--radius);
  background: rgba(178, 80, 0, 0.06);
  color: var(--warn);
  font-size: 12px;
  line-height: 1.6;
}
.compat-notice strong { display: block; margin-bottom: 2px; font-size: 13px; }

/* 上传区（浅色虚线框） */
.upload-box {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 6px;
  padding: 30px 16px;
  border: 1.5px dashed var(--border-strong);
  border-radius: var(--radius-lg);
  background: var(--bg-secondary);
  cursor: pointer;
  transition: all 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.upload-box:hover { border-color: var(--blue); background: var(--blue-bg); }
.upload-box.filled { border-style: solid; border-color: var(--blue); background: var(--blue-bg); }
.upload-plus { font-family: var(--mono); font-size: 30px; line-height: 1; color: var(--blue); }
.upload-name { color: var(--blue); font-size: 14px; font-weight: 500; }
.upload-hint { color: var(--text-faint); font-size: 12px; }

/* 手动粘贴备选 */
.paste-toggle { margin-top: 16px; }
.paste-toggle summary {
  cursor: pointer; font-size: 12px; color: var(--text-faint);
  user-select: none;
}
.paste-toggle summary:hover { color: var(--blue); }
.paste-area { display: grid; gap: 10px; margin-top: 10px; }
.paste-area textarea { width: 100%; }

.mt-16 { margin-top: 16px; }
.optional { font-size: 11px; color: var(--text-faint); font-weight: 400; margin-left: 4px; }
</style>
