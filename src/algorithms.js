// =============================================
// algorithms.js —— 支持算法的注册表
//
// 设计说明：这里把"算法"抽象成统一结构，签发引擎只认这个结构，
// 将来要加 SM2（国密）只需在这里新增一项 + 在 signer.js 的
// 私钥导入处加一种类型识别，其余代码零改动。
// =============================================

export const ALGORITHMS = {
  // 默认推荐：现代实践，密钥小、生成快、性能好
  'ecdsa-p256': {
    label: 'ECDSA P-256',
    // WebCrypto 生成密钥对的参数
    generateKey: { name: 'ECDSA', namedCurve: 'P-256' },
    // 签名算法（@peculiar/x509 使用）
    signAlg: { name: 'ECDSA', hash: 'SHA-256' },
    // 服务器证书的 KeyUsage：ECDSA 只用于数字签名
    serverKeyUsage: ['digitalSignature'],
  },

  // 现代根 CA：P-384 配合 SHA-384，兼顾安全余量与较小密钥体积
  'ecdsa-p384': {
    label: 'ECDSA P-384',
    generateKey: { name: 'ECDSA', namedCurve: 'P-384' },
    signAlg: { name: 'ECDSA', hash: 'SHA-384' },
    serverKeyUsage: ['digitalSignature'],
  },

  // 兼容老设备（zabbix、WSUS、旧浏览器等）
  'rsa-2048': {
    label: 'RSA 2048',
    generateKey: {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    signAlg: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    // RSA 既做签名也做密钥交换
    serverKeyUsage: ['digitalSignature', 'keyEncipherment'],
  },

  'rsa-4096': {
    label: 'RSA 4096',
    generateKey: {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 4096,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    signAlg: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    serverKeyUsage: ['digitalSignature', 'keyEncipherment'],
  },
};

/** 页面与接口允许的 TLS 服务器证书算法 */
export const SERVER_ALGORITHM_NAMES = ['ecdsa-p256', 'rsa-2048'];

/** 软件代码签名证书固定使用 RSA 2048，优先保证 Windows 兼容性 */
export const CODE_SIGNING_ALGORITHM_NAMES = ['rsa-2048'];

/** 新生成根 CA 仅允许这两种长期使用算法 */
export const ROOT_ALGORITHM_NAMES = ['rsa-4096', 'ecdsa-p384'];

/**
 * 按名称取算法定义，不存在则抛错
 * @param {string} name 算法名（ALGORITHMS 的键）
 */
export function getAlgorithm(name) {
  const alg = ALGORITHMS[name];
  if (!alg) {
    throw new Error(`不支持的算法: ${name}（可用: ${Object.keys(ALGORITHMS).join(', ')}）`);
  }
  return alg;
}
