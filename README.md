# 私有 CA 证书签发系统 v1.1

内网自签名证书签发平台：生成或导入根 CA，签发带 SAN（域名/IP）的 TLS 服务器证书或内部软件代码签名证书。
**单容器一体化部署**，Node.js 纯 JS 实现（零 shell 依赖），适合各类 NAS 等内网环境。

## v1.1 变更记录

- 新增 TLS 证书和软件签名证书的删除功能；删除前需要二次确认并输入 `DELETE`，降低误删风险。
- 新增证书“备注 / 用途”管理：签发时可填写，已签发清单中支持点击编辑并自动保存。
- 优化证书清单列宽和操作菜单：下载、删除统一收纳到右侧 `⋯` 菜单，改善窄屏显示。
- 调整证书清单的 SAN、算法、签发 CA、过期时间和备注列比例，提升可读性。

## 特性

- **单容器单端口**：一个镜像同时提供 Web 界面与 API（默认 9527）
- **根 CA 双模式初始化**：一键生成全新根 CA，或导入已有根证书+私钥
- **纯 JS 密码学**：`node:crypto` + `@peculiar/x509`，不调用任何外部命令
- **TLS 算法可选**：默认 ECDSA P-256（更现代），可切换 RSA 2048（兼容性好）
- **软件签名证书**：独立 Code Signing 用途，固定使用 RSA 2048，并与 TLS 证书分类展示
- **SAN 智能识别**：CN 填域名自动进 DNS 条目，填 IPv4/IPv6 自动进 IP 条目
- **私钥安全**：根私钥用主密码 + scrypt + AES-256-GCM 加密存储；签发时仅驻留内存；终端证书私钥一次性交付、服务器端不落盘
- **IP 白名单门禁**：支持单 IP / CIDR 子网 / 地址段 / 不限
- **SQLite 元数据**：证书列表毫秒级查询（Node 内置 SQLite，零依赖）
- **前端 Vue3**：Vite + vue-router + Pinia，代码含教学注释

## 快速开始（Docker Compose）

```bash
# 1. 准备环境变量
cp env.example.txt .env
#    编辑 .env，设置 MASTER_PASSWORD（生成方式: openssl rand -base64 32）

# 2. 启动
docker compose up -d --build

# 3. 访问
open http://<服务器IP>:9527
```

首次访问会进入**初始化向导**：生成新根 CA 或导入已有根证书与私钥。

## 部署方式

### 方式一：Docker Compose（推荐）

适合长期运行、NAS 和服务器环境。项目目录至少需要：

```text
ca-issuer/
├── docker-compose.yml
├── env.example.txt
├── .env
└── data/
```

首次部署：

```bash
cp env.example.txt .env
# 编辑 .env，至少填写 MASTER_PASSWORD；未配置 BIND_HOST 时 Docker 默认使用 0.0.0.0
docker compose up -d --build
```

访问 `http://服务器IP:9527/`。`./data` 必须映射到容器内的 `/data`，否则删除容器后根 CA、证书和数据库会丢失。

如果使用 Docker Hub 镜像，将 Compose 文件中的 `build: .` 改为：

```yaml
image: 你的DockerHub用户名/ca-issuer:latest
```

然后执行：

```bash
docker compose pull
docker compose up -d
```

### 方式二：NAS 容器管理器导入 Compose 项目

在 NAS 上创建项目目录（例如 `/docker/ca-issuer`），放入 `docker-compose.yml`、`.env` 和 `data/`，再通过 NAS 提供的容器管理器导入 Compose 项目。推荐映射：

| 宿主机 | 容器 | 用途 |
|---|---|---|
| `/docker/ca-issuer/data` | `/data` | 持久化 CA、证书和数据库 |
| 宿主机端口 `9527` | 容器端口 `9527` | Web/API |

`.env` 不需要映射进容器；Compose 会读取宿主机的 `.env` 并传入环境变量。首次初始化后务必下载根私钥。

### 方式三：NAS 图形界面导入镜像创建容器（不使用 Compose）

适合已经通过 NAS 容器管理器的“从文件添加”导入 Docker 镜像的场景。此方式**不会读取 `.env` 文件**，需要在容器创建界面手动填写环境变量：

| 环境变量 | 建议值 | 说明 |
|---|---|---|
| `MASTER_PASSWORD` | 自行设置的主密码 | 必填，用于加密根 CA 私钥 |
| `BIND_HOST` | `0.0.0.0`（Docker）/ `127.0.0.1`（直接运行） | 已配置时优先使用；未配置时按运行方式取默认值 |
| `PORT` | `9527` | 可选，默认值为 9527 |
| `ALLOWED_IPS` | `192.168.1.0/24` 或 `all` | 可选，控制访问来源 |

创建容器时还需要配置：

- 端口映射：宿主机 `9527` → 容器 `9527`
- 文件夹映射：宿主机 `/docker/ca-issuer/data` → 容器 `/data`

不要把 `.env` 当作文件映射到容器中；在图形界面中直接填写环境变量即可。删除并重新创建容器时，只要保留 `/docker/ca-issuer/data` 映射，证书和数据库就不会丢失。

### 方式四：本机 Node.js 直接运行

要求 Node.js 22.5 或更高版本：

```bash
npm install
npm run build:frontend
DATA_DIR="$PWD/data" BIND_HOST=127.0.0.1 \
  node --env-file=.env --experimental-sqlite src/index.js
```

访问 `http://127.0.0.1:9527/`，按 `Control + C` 停止。直接运行和 Docker 不要同时使用同一个 `data` 目录。

### 方式五：开发调试

```bash
./start-dev.sh
```

开发模式默认使用隔离的 `data-dev`，前端地址为 `http://localhost:5173`，后端地址为 `http://127.0.0.1:9527`。按 `Control + C` 同时停止前后端。

## 服务器端部署后的数据重置

如果需要把已经部署的系统恢复为空白状态，请先停止容器，再清空宿主机映射的 `data` 目录，最后重新启动容器。

Docker Compose：

```bash
docker compose down
find ./data -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
mkdir -p ./data
docker compose up -d
```

NAS 容器管理器图形界面部署：

1. 停止 CA 容器。
2. 在 NAS 文件管理器中清空项目数据目录（例如 `/docker/ca-issuer/data/`）的内容。
3. 保留 `data` 文件夹本身以及容器的 `/data` 映射关系。
4. 重新启动或重新创建容器。

重置会永久删除根 CA、加密根私钥、已签发证书和数据库记录；只有备份可以恢复。`.env` 文件或容器中的环境变量不会被删除，主密码也不会自动改变。确认不需要旧数据后再执行此操作。

## 常见问题与避坑

- **`BIND_HOST` 默认行为**：已配置时优先使用配置值；Docker 未配置时默认 `0.0.0.0`，本机直接运行未配置时默认 `127.0.0.1`。
- **主密码不是镜像的一部分**：`.env` 不应上传 Docker Hub；部署主机必须自行创建并填写 `.env`。
- **图形界面导入镜像不读取 `.env`**：通过 NAS 容器管理器直接从 tar 镜像创建容器时，必须在容器设置中手动添加 `MASTER_PASSWORD` 等环境变量。
- **主密码长度**：程序启动时只要求 `MASTER_PASSWORD` 非空，因此简单密码在技术上可以使用；但它用于加密根 CA 私钥，建议至少 16 个字符，并优先使用 `openssl rand -base64 32` 生成的随机密码。密码越简单，根私钥被离线猜解的风险越高。
- **`.env` 需要重点保护**：它包含解密根 CA 私钥的 `MASTER_PASSWORD`。虽然 `.env` 不是根私钥本身，但攻击者同时取得 `.env` 和 `data` 后，可能解密根 CA 私钥。
- **限制 `.env` 权限**：Linux/NAS 可执行 `chmod 600 .env`，并只允许管理员账户或 Docker 服务读取；不要通过 NAS 文件管理器分享或同步到不可信位置。
- **不要公开或误提交 `.env`**：确认 `.gitignore` 包含 `.env`，不要把它上传 GitHub、Docker Hub、工单、聊天或截图中。
- **加密备份配置**：`.env` 与 `data` 都属于敏感资产，但建议分开存放、分开备份；备份 `.env` 时使用加密备份。
- **`.env` 不需要挂载到容器**：Compose 在宿主机读取它并注入环境变量；容器只需要映射 `data` 到 `/data`。
- **已有数据必须使用原主密码**：主密码错误时无法解密根 CA 私钥。全新空 `data` 才可以使用新密码。
- **不要删除或覆盖 `data`**：这里保存根 CA、加密私钥、已签发证书和 SQLite 数据库。
- **提高安全等级时使用密钥管理**：更高安全要求可以使用 Docker secrets、NAS 凭据管理或外部密钥管理系统，减少明文配置文件暴露。
- **不要同时启动 Docker 和本机 Node.js**：两个进程同时写同一个 SQLite 数据目录可能造成锁冲突或数据不一致。
- **修改 `.env` 后需重建容器**：执行 `docker compose up -d --force-recreate`；修改代码或镜像后使用 `--build`。
- **修改端口要同步映射**：Docker 中需要同时修改 Compose 的 `ports` 和 `PORT`；仅修改 `.env` 当前固定 Compose 文件不会改变宿主机映射。
- **访问不到页面先检查端口**：执行 `docker compose ps` 和 `docker compose logs --tail=100`，确认 `9527` 已监听。
- **白名单配置在 `.env`**：例如 `ALLOWED_IPS=192.168.1.0/24`；不限制时明确写 `ALLOWED_IPS=all`，不要留空。
- **根私钥只在生成成功页提供一次下载**：下载前不要点击顶部状态、刷新或关闭页面；下载后应离线加密保存。
- **根 CA 和服务器证书用途不同**：客户端安装根 CA；服务器安装 TLS 证书和私钥；软件签名证书要导入“受信任的发布者”。
- **浏览器标签图标缓存**：更新 favicon 后需刷新页面或完全关闭后重新打开浏览器标签。
- **HTTP 仅适合内网**：跨公网或不可信网络应使用 HTTPS 反向代理，并配置可信代理地址。

## 环境变量

| 变量 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `MASTER_PASSWORD` | ✅ | — | 主密码，用于加密根私钥。生成：`openssl rand -base64 32` |
| `BIND_HOST` | | `0.0.0.0`（Docker）/ `127.0.0.1`（直接运行） | 已配置时优先使用配置值 |
| `PORT` | | `9527` | Web 服务监听端口 |
| `ALLOWED_IPS` | | `all` | IP 白名单，逗号分隔。配置为空或格式错误时拒绝启动；明确填写 `all` 才表示不限来源 |
| `DEFAULT_ALGORITHM` | | `ecdsa-p256` | 默认签发算法 |
| `TRUSTED_PROXIES` | | 空 | 可信反向代理的 IP/CIDR，多个值逗号分隔；仅这些来源可提供客户端真实 IP |

**ALLOWED_IPS 支持的格式：**

```
all                        # 不限制
192.168.1.10               # 单个 IP
192.168.0.0/24             # CIDR 子网
10.0.0.5-10.0.0.20         # 地址段
192.168.0.0/24,192.168.1.10  # 多个规则逗号组合
```

## NAS 部署

1. 在有网络的机器上构建镜像并导出：
   ```bash
   docker build -t ca-issuer:latest .
   docker save ca-issuer:latest -o ca-issuer-v1.1.tar
   ```
2. 将 tar 文件拷贝到 NAS，打开 NAS 容器管理器的“镜像 → 从文件添加”功能导入
3. 创建容器：映射端口 `9527:9527`，挂载数据目录 `./data → /data`，至少设置环境变量 `MASTER_PASSWORD`；未填写 `BIND_HOST` 时 Docker 默认监听 `0.0.0.0`，`ALLOWED_IPS` 可按内网网段设置

## 使用说明

### 初始化根 CA

- **生成**：填写名称/组织/算法/有效期，系统默认使用 ECDSA P-384（更现代），也可选择 RSA 4096（兼容性好）；私钥自动加密存储，并在生成完成后提供一次性下载
- **导入**：粘贴已有根证书与私钥（支持 RSA/ECDSA，PKCS8 与传统格式），系统校验"证书↔私钥匹配"与"自签名"后保存

### 根证书安装说明

根证书应安装在需要信任服务器证书或软件签名证书的客户端设备上，不要把服务器证书安装到根证书存储区。

- **Windows**：打开 `.crt` → 安装证书 → 选择“本地计算机” → 放入“受信任的根证书颁发机构”。
- **macOS**：加入“系统”钥匙串 → 双击证书 → 展开“信任” → 设为“始终信任”。
- **Linux（以 Debian / Ubuntu 为例）**：复制到 `/usr/local/share/ca-certificates/` 后执行 `sudo update-ca-certificates`。RHEL / Fedora 通常使用 `/etc/pki/ca-trust/source/anchors/` 和 `sudo update-ca-trust`；Arch Linux 通常使用 `/etc/ca-certificates/trust-source/anchors/` 和 `sudo trust extract-compat`。
- **iOS / iPadOS**：打开 `.crt` 安装描述文件，再到“设置 → 通用 → 关于本机 → 证书信任设置”开启完全信任。
- **Android**：在系统安全设置中选择“从设备存储安装”，用途选择“CA 证书”。不同版本和厂商界面可能不同，部分应用默认不信任用户安装的 CA。

安装完成后重启浏览器或相关客户端程序。移动端和 Linux 发行版的菜单、证书存储位置可能因版本或厂商定制而变化。

### 签发 TLS 证书

1. 填写通用名称（IP、域名或含字母的局域网主机名；纯数字名称不允许）
2. 可添加额外域名 / IP（自动写入 SAN）
3. TLS 证书有效期不能超过 825 天，也不能超过根证书剩余有效期
4. 签发后：证书明文归档可随时下载；**私钥仅一次性交付，服务器不保存，请立即下载**

TLS 证书限制为最多 825 天，是为了符合现代浏览器和操作系统对服务器证书有效期的兼容性要求。根 CA 可以长期有效，但不应因此签发几十年的 TLS 服务器证书；超过该期限的证书可能被 macOS、Safari 或其他客户端判定为不符合标准。软件签名证书不套用 TLS 的 825 天限制。

### 签发软件签名证书

1. 切换到“签发软件签名证书”选项卡，填写软件发布者名称和可选的组织名称
2. 系统签发仅包含 `Code Signing` 用途的 RSA 2048 证书，不写入 TLS 用途或 SAN
3. 下载证书和一次性交付的私钥；Windows SignTool 使用前可按页面指引转换为受密码保护的 PFX
4. 客户端需要信任根 CA，并将代码签名证书导入“受信任的发布者”

### 证书备注与删除

- 签发时可填写“备注 / 用途”，例如“家庭 NAS 管理后台”或“WSUS 第三方更新签名”。备注是系统清单中的管理元数据，不会写入 X.509 证书内容。
- 已签发证书清单中的“备注 / 用途”列可以随时编辑，便于后续识别证书用途。
- TLS 证书和软件签名证书都可以从清单每行的“更多操作”菜单中删除。为防止误触，删除需要二次确认并输入 `DELETE`；删除会移除服务器保存的证书文件和数据库记录，但**不会撤销已经下载或部署到其他设备的证书**，这些证书在有效期内仍可能被使用。

### IP 证书为什么之前"用不了"？（常见坑）

浏览器**支持** IP 证书，但必须满足：
1. IP 必须写入 SAN 的 `IP:` 条目（Chrome 58+ 完全忽略 CN）——本系统自动处理
2. 访问地址必须与证书 CN 完全一致（用 `https://192.168.1.100` 访问，证书也得是这个 IP）
3. 根证书安装到"受信任的根证书颁发机构"后，**浏览器必须完全退出重启**（Windows 有证书缓存）

## 安全设计

| 项 | 说明 |
|---|---|
| 私钥存储 | 根私钥 `scrypt + AES-256-GCM` 加密（权限 600）；终端证书私钥不落盘 |
| 解密失败处理 | **只报错，绝不自动重建密钥**（旧版"自动修复"会静默销毁所有历史私钥） |
| 换 CA 影响 | 最多保留 3 个可用根 CA；非当前 CA 可删除，历史证书仍保留签发 CA 名称 |
| 访问控制 | 全 API 受 IP 白名单保护（默认不限制，建议生产必配） |
| 传输安全 | 默认 HTTP，建议通过反向代理或 NAS 内网环境使用；跨公网请加 TLS |
| 审计 | 生成/导入/签发操作写入 SQLite 审计表 |

## 目录结构

```
├── src/                    # 后端（Node.js ESM）
│   ├── index.js            # 入口：中间件、路由、静态托管
│   ├── config.js           # 环境变量解析
│   ├── db.js               # SQLite（node:sqlite 内置模块）
│   ├── crypto.js           # scrypt 派生 + AES-256-GCM
│   ├── ca.js               # 根 CA 生成/导入/校验
│   ├── signer.js           # 签发引擎（纯 JS）
│   ├── algorithms.js       # 算法注册表（可扩展 SM2）
│   ├── ip-whitelist.js     # IP 白名单
│   └── routes/             # 路由层
├── frontend/               # 前端（Vue3 + Vite + Router + Pinia）
│   └── src/
│       ├── views/          # 页面（初始化向导 / 主面板）
│       ├── components/     # 组件（CA卡片 / 签发表单 / 证书列表 / Toast）
│       ├── stores/         # Pinia（ca 状态 / toast 提示）
│       ├── router/         # vue-router
│       └── api/            # fetch 封装
├── data/                   # 运行时数据（挂载卷：ca.crt / ca.key.enc / certs/ / db.sqlite）
├── Dockerfile              # 多阶段构建（前端 → 后端单镜像）
└── docker-compose.yml
```

## 本地开发

```bash
# 一键启动前后端（需 Node 22.5+）
npm install
cd frontend && npm install && cd ..
./start-dev.sh
```

开发脚本默认使用独立的 `data-dev/`，后端只监听 `127.0.0.1`，白名单也只允许本机。脚本不会覆盖已经设置的 `MASTER_PASSWORD`、`DATA_DIR`、`ALLOWED_IPS`、`BIND_HOST` 或 `PORT`。需要局域网联调时，必须显式设置监听地址和白名单。

> 注意：`node:sqlite` 为 Node 22.5+ 内置实验模块，启动命令已带 `--experimental-sqlite` 标志。

## 主密码轮换

轮换必须在服务完全停止后进行。工具会先用旧密码解密全部 CA 私钥、暂存全部新密文，再统一替换；任何普通错误都会恢复原文件。

```bash
# Docker 部署先停服务；直接运行时先结束 Node 进程
docker compose down

# 隐藏输入，避免密码进入 shell 历史
read -r -s -p "旧主密码: " OLD_MASTER_PASSWORD; echo
read -r -s -p "新主密码: " NEW_MASTER_PASSWORD; echo
export OLD_MASTER_PASSWORD NEW_MASTER_PASSWORD

CONFIRM_SERVICE_STOPPED=yes DATA_DIR=./data npm run rotate-password

# 成功后立即把 .env 中的 MASTER_PASSWORD 改成新密码，再重新启动
unset OLD_MASTER_PASSWORD NEW_MASTER_PASSWORD
docker compose up -d
```

限制与处理原则：

- 新密码至少 16 个字符，推荐 `openssl rand -base64 32`。
- 旧密码错误、任一私钥损坏或写盘失败时，不会留下部分新密码、部分旧密码的状态。
- 如果机器在文件替换期间突然断电，启动检查会报告 `.rotation-` 残留文件；此时不要继续签发，应先从最近备份恢复或人工核对旧文件。

## 备份、恢复与验证

备份同样要求先停止服务。工具会完整复制 `cas/`、`certs/`、SQLite 主文件及 WAL/SHM，并为每个文件生成 SHA-256 清单。主密码不要与数据备份保存在同一位置。

```bash
# 1. 停止服务并创建新备份目录
docker compose down
CONFIRM_SERVICE_STOPPED=yes DATA_DIR=./data npm run backup -- /Volumes/CA-Backup
# 命令会输出类似 /Volumes/CA-Backup/ca-backup-2026-... 的目录

# 2. 恢复到一个不存在或为空的新目录，不覆盖现有 data
npm run restore -- /Volumes/CA-Backup/ca-backup-2026-... ./data-restored

# 3. 用单独保存的主密码验证数据库、全部可用 CA 公私钥和证书链
read -r -s -p "主密码: " MASTER_PASSWORD; echo
export MASTER_PASSWORD
npm run verify-data -- ./data-restored
unset MASTER_PASSWORD
```

验证成功后，再由管理员停机切换 Docker 挂载目录或将原 `data` 与 `data-restored` 改名。恢复工具本身不会删除或覆盖原数据。建议至少保留两份位于不同存储设备的备份，并定期实际执行一次恢复验证。

## API 摘要

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/status` | 系统状态（CA 就绪、算法列表） |
| GET | `/api/ca/status` | 根 CA 状态 |
| GET | `/api/ca/info` | 根 CA 详情（含剩余天数） |
| GET | `/api/ca/cert` | 下载根证书 |
| GET | `/api/ca/:id/cert` | 下载指定根证书 |
| POST | `/api/ca/generate` | 生成根 CA |
| POST | `/api/ca/import` | 导入根 CA |
| POST | `/api/certs` | 签发 TLS 或软件签名证书（返回证书+私钥） |
| GET | `/api/certs` | 分类证书列表 |
| GET | `/api/certs/:id/cert` | 下载证书 |
| GET | `/api/certs/algorithms` | 算法列表 |
| GET | `/health` | 健康检查 |
