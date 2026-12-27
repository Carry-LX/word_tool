# 服务器 Docker 部署

## 当前线上实例（2026-12-25）

| 项目 | 当前值 |
| --- | --- |
| 云厂商 | 腾讯云轻量应用服务器 Lighthouse |
| 实例 ID / 名称 | `lhins-65m0kc4k` / `Ubuntu-IV15` |
| 地域 | 上海四区（`ap-shanghai`，控制台 `rid=4`） |
| 公网 IP | `111.229.177.64`（内网 `10.0.0.11`） |
| 规格 | 4 核 CPU、8 GiB 内存（系统可见 7.5 GiB）、120 GiB SSD |
| 网络 | 10 Mbps 带宽，1500 GB/月流量包 |
| 操作系统 | Ubuntu 24.04.4 LTS，`x86_64` |
| 到期时间 | 2027-12-25 10:59:44（Asia/Shanghai） |
| 应用访问 | `http://111.229.177.64:8776` |
| OnlyOffice 访问 | `http://111.229.177.64:8088` |
| 部署目录 | `/opt/word-tool` |
| 运行数据目录 | `/opt/word-tool/runtime_data` |
| 应用容器 | `word-tool-app-1`，镜像 `word-tool-app:local` |
| OnlyOffice 容器 | `word-tool-onlyoffice-1`，官方 digest 镜像 `sha256:ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3` |
| Docker / Compose | Docker 29.1.3；Docker Compose 2.40.3 |
| 当前状态 | 两个容器均为 `healthy`，应用和 OnlyOffice 公网健康检查均正常 |

### 服务器上的目录与数据

| 路径 / 卷 | 用途 | 约占用 |
| --- | --- | ---: |
| `/opt/word-tool` | 应用代码、Docker 部署文件和 `.env` | 代码与配置 |
| `/opt/word-tool/runtime_data/processed` | 只读挂载到 `/app/processed` | 4.6 GB |
| `/opt/word-tool/runtime_data/external_data` | 只读挂载到 `/app/external_data` | 419 MB |
| `/opt/word-tool/runtime_data/outputs` | 可写挂载到 `/app/outputs`，含运行任务、历史报告与编辑版本 | 1.1 GB |
| `/opt/word-tool/runtime_data/logs` | 挂载到 `/app/logs` | 12 KB |
| 命名卷 `word-tool_onlyoffice_data` | OnlyOffice 文档缓存 | 小 |
| 命名卷 `word-tool_onlyoffice_log` | OnlyOffice 日志 | 小 |

服务器卷积木：`processed` / `external_data` 只读，`outputs` 可写。删除报告时，本次生成的 job 会删除其目录；历史/打包报告只写隐藏记录 `runtime_data/outputs/web_demo_runs/_metadata/deleted_reports.json`，不会删除发布包原始文件。历史 Word 第一次在线编辑会复制到 `web_demo_runs/<workspace_id>/report/` 下的独立工作副本，原文件不被覆盖。

### 服务器运行配置

- `/opt/word-tool/.env` 权限 `600`，只存在于服务器；**不要提交到 Git**。
- `.env` 中需要的键（不要在仓库里写真实值）：
  - `ONLYOFFICE_PUBLIC_URL=http://111.229.177.64:8088`
  - `APP_BIND=0.0.0.0`、`APP_PORT=8776`
  - `ONLYOFFICE_BIND=0.0.0.0`、`ONLYOFFICE_PORT=8088`
  - `ONLYOFFICE_ENABLED=true`
  - `WORD_TOOL_RUNTIME_DIR=./runtime_data`
  - `WORD_TOOL_IMAGE=word-tool-app:local`
  - `GUNICORN_THREADS=8`、`GUNICORN_TIMEOUT=600`
  - `DEEPSEEK_API_KEY=<服务器共享试用 Key>`
  - `AI_KEY_NOTICE=当前使用开发者个人 DeepSeek Key，额度有限，请尽快添加个人 Key。`
- 浏览器端“个人 Key”页面把用户自己的 Key 保存在当前浏览器 `localStorage`；前端请求时通过 `X-User-API-Key` 发送，后端只在当前请求中使用，不写服务器文件。共享试用 Key 只保存在服务器 `.env`。
- 服务器 `/etc/docker/daemon.json` 已配置镜像加速：`https://mirror.ccs.tencentyun.com`（首选）、`https://docker.m.daocloud.io`、`https://docker.1ms.run`。

### 防火墙与安全边界

腾讯云轻量防火墙当前放行 TCP `22`（SSH）、`80`（HTTP，原有）、`8776`（应用）和 `8088`（OnlyOffice），后两项来源均为 `0.0.0.0/0`。

**当前是临时公网试用环境**：HTTP 明文、应用无登录鉴权、OnlyOffice JWT 关闭。不要把这里的公网 IP 当作长期生产安全方案；正式对外前必须补域名/HTTPS、登录鉴权、访问限流和 OnlyOffice JWT。

### 2026-12-25 观察到的资源占用（动态快照）

- 内存：已用约 1.7 GiB / 7.5 GiB，可用约 5.8 GiB，Swap 基本未使用。
- 系统盘：已用约 19 GB / 118 GB，剩余约 95 GB。
- 容器：应用约 148 MB（空闲时）/ OnlyOffice 约 497 MB；编辑或重建时会短暂升高 CPU。
- 镜像：`word-tool-app:local` 约 1.45 GB，OnlyOffice 约 3.14 GB，Docker 构建缓存约 1.8 GB。


## 部署组成

- `app`：应用镜像，包含 Python 3.12、Flask/Gunicorn、LibreOffice（headless）、Poppler、Noto CJK 字体、Liberation 字体以及项目代码。
- `onlyoffice`：官方 OnlyOffice Document Server 镜像，挂载仓库内的 `tools/onlyoffice-plugin/ai-sidebar-bridge/` 到版本化插件目录 `ai-sidebar-bridge-v3/`。
- `runtime_data`：运行数据目录，不打进应用镜像。当前本机原始运行数据约 6.3 GB，必须单独复制或挂载到服务器。

当前本机构建的镜像大小（2026-12-25，arm64）：

| 镜像 | 大小 |
| --- | ---: |
| `word-tool-app:local` | 约 1.5 GB |
| `onlyoffice/documentserver` | 约 3.17 GB |
| 合计（未压缩） | 约 4.7 GB |

上述大小不含 `runtime_data`。运行数据另计约 6.3 GB，建议服务器预留 60 GiB 以上磁盘。

## 服务器要求

- Linux 服务器，Docker 24+、Docker Compose v2。
- 架构：`linux/amd64` 或 `linux/arm64`。本机是 Apple Silicon，构建的是 arm64；x86_64 服务器需要在服务器上构建，或用 `docker buildx --platform linux/amd64` 交叉构建。
- CPU：2 核只能勉强跑单人/无 OnlyOffice；完整版建议 4 核起步。
- 内存：8 GiB 推荐，4 GiB 是最低风险线；2 GiB 不建议运行 OnlyOffice 完整栈。
- GPU：不需要。
- OnlyOffice JWT 当前在 Compose 中关闭；不要把 8088 裸露到公网。仅部署在可信内网，或放在带登录鉴权的 HTTPS 反向代理后面。

## 准备运行数据

当前 Mac 的运行数据目录：

```text
/Users/lx/Documents/Codex/word_tool-runtime
```

服务器仓库目录下准备：

```sh
mkdir -p runtime_data
rsync -a processed external_data outputs runtime_data/
```

其中 `processed` 和 `external_data` 在容器中只读挂载，`outputs` 可写。`runtime_data/.gitkeep` 只是占位文件。

## 配置

```sh
cp .env.example .env
```

至少修改：

```dotenv
ONLYOFFICE_PUBLIC_URL=http://服务器IP:8088
DEEPSEEK_API_KEY=你的Key
AI_KEY_NOTICE=当前使用开发者个人 DeepSeek Key，额度有限，请尽快添加个人 Key。
```

说明：

- `ONLYOFFICE_PUBLIC_URL` 是**用户浏览器**访问 OnlyOffice 的地址，必须填服务器 IP 或域名，不能填 `http://onlyoffice`。
- `AI_KEY_NOTICE` 是 AI 侧栏的可选提示文案；仅在 AI Key 已配置且功能开启时显示，适合共享试用 Key 的额度和个人 Key 提醒。
- Compose 内部会自动使用：
  - 应用访问 OnlyOffice：`http://onlyoffice`
  - OnlyOffice 回访应用：`http://app:8776`
- 如果只部署应用、暂不启用在线 Word 编辑：

```dotenv
ONLYOFFICE_ENABLED=false
```

## 构建与启动

```sh
docker compose build app
docker compose up -d
docker compose ps
```

访问：

```text
http://服务器IP:8776
```

健康检查：

```sh
curl -fsS http://127.0.0.1:8776/api/health
curl -fsS http://127.0.0.1:8088/healthcheck
```

查看日志：

```sh
docker compose logs -f app
docker compose logs -f onlyoffice
```

## 更新

```sh
# 替换服务器上的代码/镜像后
docker compose build app
docker compose up -d app
```

数据在 `runtime_data/` 持久化，更新应用镜像不会覆盖历史任务和报告。OnlyOffice 使用命名卷 `onlyoffice_data`、`onlyoffice_log` 持久化文档缓存和日志。

## 停止与备份

```sh
docker compose down
```

备份业务数据只需备份 `runtime_data/`。OnlyOffice 缓存卷可按需备份，不包含最终报告的唯一副本。

## 从 GitHub 在另一台电脑重新部署

GitHub 只保存代码、配置模板和部署文档；**`runtime_data` 与 `.env` 不提交 Git**。运行数据仍从 Release `runtime-data-20261021` 获取，或从旧服务器的 `runtime_data` 备份。

```sh
git clone --branch main https://github.com/Carry-LX/word_tool.git word_tool
cd word_tool
mkdir -p runtime_data/processed runtime_data/external_data runtime_data/outputs/*.log
```

从 GitHub Release `https://github.com/Carry-LX/word_tool/releases/tag/runtime-data-20261021` 下载并还原（国内可把 URL 前缀换成 `https://gh-proxy.com/https://github.com/`）：

```sh
R=https://github.com/Carry-LX/word_tool/releases/download/runtime-data-20261021
curl -fL "$R/processed.tar.gz.part001" -o /tmp/processed.tar.gz.part001
curl -fL "$R/external_data.tar.gz.part001" -o /tmp/external_data.tar.gz.part001
curl -fL "$R/demo_reports.tar.gz.part001" -o /tmp/demo_reports.tar.gz.part001
curl -fL "$R/demo_reports.tar.gz.part002" -o /tmp/demo_reports.tar.gz.part002
tar -xzf /tmp/processed.tar.gz.part001 -C runtime_data
tar -xzf /tmp/external_data.tar.gz.part001 -C runtime_data
cat /tmp/demo_reports.tar.gz.part001 /tmp/demo_reports.tar.gz.part002 | tar -xzf - -C runtime_data
```

确认入口数据存在：

```sh
test -f runtime_data/outputs/subject_coverage_audit/tongji_49_academic_degree_generation_coverage_after_supplement.csv
```

配置并启动：

```sh
cp .env.example .env
# 编辑 .env：填写本机/新服务器的 ONLYOFFICE_PUBLIC_URL 和 DEEPSEEK_API_KEY
docker compose build --build-arg PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple app
docker compose up -d
docker compose ps
curl -fsS http://127.0.0.1:8776/api/health
curl -fsS http://127.0.0.1:8088/healthcheck
```

新服务器需要在云厂商防火墙放行 TCP `8776` 和 `8088`（或通过 HTTPS 反向代理只开放 443）。如果服务器不能访问 Docker Hub，请先配置 `/etc/docker/daemon.json` 的 registry mirrors，再执行 `docker compose pull onlyoffice` 和构建。

已部署服务器更新代码后：

```sh
cd /opt/word-tool
docker compose build --build-arg PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple app
docker compose up -d --force-recreate app
docker compose ps
docker compose logs --tail=80 app
```

注意：更新应用镜像不会覆盖 `/opt/word-tool/runtime_data`；备份时至少打包这个目录。不要备份或提交 `.env` 到 Git。

## 离线镜像（可选）

如果服务器不能访问 Docker Hub/PyPI，需要在当前机器导出与服务器 CPU 架构一致的镜像。当前本机是 arm64；x86_64 服务器应先构建 amd64：

```sh
docker buildx build \
  --platform linux/amd64 \
  --build-arg PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple \
  -t word-tool-app:amd64 \
  --load .
docker pull onlyoffice/documentserver@sha256:ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3
docker save \
  word-tool-app:amd64 \
  onlyoffice/documentserver@sha256:ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3 \
  -o word-tool-images-amd64.tar
gzip -1 word-tool-images-amd64.tar
```

服务器执行：

```sh
gunzip -c word-tool-images-amd64.tar.gz | docker load
```

如果服务器本身就是 amd64，最省事的方式是在服务器目录执行 `docker compose up -d --build`，避免交叉架构镜像。

## 已验证项目

- 应用镜像内 LibreOffice 字段更新：`status=ok`，字段 4，目录 1。
- 应用镜像内 Poppler 渲染：DOCX 生成 24 页 PNG 和 PDF。
- 字体映射：宋体/Songti SC → `Noto Serif CJK SC`，Times New Roman → `Liberation Serif`。
- Gunicorn：1 worker + 8 threads，健康检查和 46 学科/50 报告索引读取正常。
- Compose 联调：OnlyOffice 容器可读取 `http://app:8776` 的 DOCX，应用可访问 `http://onlyoffice/healthcheck`，浏览器可加载 OnlyOffice 编辑器并自动同步文字选区。
