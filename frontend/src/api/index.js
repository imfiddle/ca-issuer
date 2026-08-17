// =============================================
// api/index.js —— 统一的后端请求封装
//
// 学习要点：
// - 把 fetch 封装成两个函数（GET / POST），业务代码里不用重复写
//   请求头、错误处理这些样板代码
// - 统一错误处理：后端返回的 { error: "..." } 会被转成 Error 抛给调用方
// =============================================

/** 统一的请求函数 */
async function request(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });

  // 尝试解析 JSON（有些响应可能不是 JSON，如文件下载）
  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    // 后端错误统一格式：{ error: "原因" } 或 { message: "原因" }
    throw new Error(data.error || data.message || `请求失败 (HTTP ${res.status})`);
  }
  return data;
}

/** GET 请求 */
export const apiGet = (path) => request(path);

/** POST 请求（body 自动 JSON 序列化） */
export const apiPost = (path, body) =>
  request(path, { method: 'POST', body: JSON.stringify(body) });

/** DELETE 请求（用于删除根 CA） */
export const apiDelete = (path) => request(path, { method: 'DELETE' });

/** PATCH 请求（用于更新证书管理备注） */
export const apiPatch = (path, body) =>
  request(path, { method: 'PATCH', body: JSON.stringify(body) });
