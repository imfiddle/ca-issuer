#!/usr/bin/env bash
# =============================================
# start-dev.sh —— 一键启动开发环境（前后端）
# 用法：在项目根目录执行  ./start-dev.sh
# 说明：请在自己的终端里运行（不要在对话里让 AI 启动，
#       否则对话结束服务会被回收）。Ctrl+C 可停止。
# 要求：Node 22.5+（node:sqlite 内置模块）。
#       如需指定 node：NODE_BIN=/path/to/node ./start-dev.sh
# =============================================
set -e
cd "$(dirname "$0")"

# Node 可执行文件（可被环境变量覆盖）
NODE_BIN="${NODE_BIN:-node}"

# 版本检查：需要 22.5+
node_major="$("$NODE_BIN" -v 2>/dev/null | sed 's/^v//' | cut -d. -f1)"
node_minor="$("$NODE_BIN" -v 2>/dev/null | sed 's/^v//' | cut -d. -f2)"
if [ "${node_major:-0}" -lt 22 ] || { [ "$node_major" = "22" ] && [ "${node_minor:-0}" -lt 5 ]; }; then
  echo "⚠️  需要 Node 22.5+（node:sqlite 内置模块），当前: $("$NODE_BIN" -v 2>/dev/null || echo 未找到)"
  echo "    可用: NODE_BIN=/Users/zhangguoqiang/.workbuddy/binaries/node/versions/22.22.2/bin/node ./start-dev.sh"
  exit 1
fi

# 开发环境与正式数据隔离；外部已设置的值一律保留。
export DATA_DIR="${DATA_DIR:-$PWD/data-dev}"
export ALLOWED_IPS="${ALLOWED_IPS:-127.0.0.1,::1}"
export BIND_HOST="${BIND_HOST:-127.0.0.1}"
export PORT="${PORT:-9527}"

if [ -z "${MASTER_PASSWORD:-}" ]; then
  read -r -s -p "请输入开发环境主密码（至少 16 个字符）: " MASTER_PASSWORD
  echo ""
  export MASTER_PASSWORD
fi
if [ "${#MASTER_PASSWORD}" -lt 16 ]; then
  echo "❌ 开发环境主密码不能少于 16 个字符"
  exit 1
fi

# 后端日志文件
LOG_DIR="$PWD/.logs"
mkdir -p "$LOG_DIR"

echo "🚀 启动后端 (http://$BIND_HOST:$PORT，数据: $DATA_DIR) ..."
"$NODE_BIN" --experimental-sqlite src/index.js > "$LOG_DIR/backend.log" 2>&1 &
BACK_PID=$!

echo "🚀 启动前端 (http://localhost:5173) ..."
(cd frontend && npm run dev) > "$LOG_DIR/frontend.log" 2>&1 &
FRONT_PID=$!

echo ""
echo "✅ 开发环境已启动："
echo "   前端  http://localhost:5173  （日志: .logs/frontend.log）"
echo "   后端  http://$BIND_HOST:$PORT  （日志: .logs/backend.log）"
echo "   停止：按 Ctrl+C 或执行: kill $BACK_PID $FRONT_PID"
echo ""

# 等待 Ctrl+C
trap "kill $BACK_PID $FRONT_PID 2>/dev/null; echo '已停止'; exit 0" INT TERM
wait
