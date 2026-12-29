# word_tool 当前交接说明

## 2026-12-29 会话管理与七天清理

- 总览、独立学科、Word 侧栏分别支持新建、历史切换、改名、手动删除。浏览器本地保存，发第一条消息后入库，旧记录沿用原时间。新文件 `frontend/demo/chat-sessions.js` 负责存储和过期处理，`app.js` 管理界面及请求。无关报告和图表不受影响。
- `node --test scripts/check_chat_sessions.cjs` 通过 6 组，覆盖七天边界、旧记录迁移、异步切换、手动删除和过期后迟到回复、跨标签删除、存储失败及空白会话刷新。Computer Use 使用临时本地模拟服务验证总览新建、切换、改名和刷新、0812 与 0830 隔离、同学科两份 Word 独立保存。检查 390×844 手机和 1280×768 桌面。未向付费模型发请求，未删除真实会话或报告。系统体检 0 P0、0 P1、9 P2。
- 云端热更新 4 个前端文件并完成 app 镜像构建，版本 `20261229-5`。公网总览、学科和报告的会话入口已打开检查，静态资源逐字节一致，app 和 onlyoffice 均健康。临时备份 `/tmp/wt-chat.Tv1uCn2i/before.tgz`。后续若需跨设备历史，应先确认用户身份与访问权限设计。

## 2026-12-29 学科工作区贯通

- 新要求覆盖早先的任务页原地切换。选择学科直接到 `/subject/<code>`，顶部切换问答、任务、图表和审阅。子页通过 `?subject=<code>` 保留学科，返回总览退出。初始目标可点「进入学科工作区」。只选学科不会生成报告。
- 侧栏 Word、报告列表、图表、当前任务和 AI 上下文按学科筛选。按学科记住报告 ID，异步返回时核对请求顺序。后端既有 `/api/ai/chat` 会拒绝与所选学科不匹配的报告。此处是操作上下文隔离，未新增访问权限规则。
- Computer Use 本地和公网实测任务页到 0812，再切换到 0830。公网分别列出 2 份和 1 份报告，检查桌面、手机、刷新与本地历史版本恢复。本地临时测试服务模拟 0101 无报告和 0812 带图表两种 AI 请求，均通过，异科报告返回 400。未实发付费 AI，未修改报告。补充 `scripts/check_demo_dashboard.py` 断言，完整脚本未执行。体检 0 P0、0 P1、9 P2。
- 腾讯云主机和运行容器已更新 `index.html`、`app.js`、`workspace.css`，静态版本 `20261229-4`。公网逐字节核对一致。镜像构建成功，app 和 onlyoffice 健康。临时回退包 `/tmp/wt-scope.fwPf0BG5/before.tgz` 可能随系统清理。后续如改生成流程，复测长任务中切换工作区的场景。

## 2026-12-29 工作台布局与窄屏复查

- 总览整合学科入口、四项统计、最近任务和全学科问答。独立学科页保留中央问答与资料面板，窄屏可通过「资料与推荐问题」切换。未发送草稿按学科在当前标签页内存中隔离。
- 当时任务运行页选学科留在原页，此行为已由学科工作区贯通更新。最近任务的审阅和图表链接优先选择该任务的报告。报告库在窄屏内部滚动，加载时定位当前报告。选中未生成素材时清除上一张图的引用。
- 通过 Computer Use 在本地和公网检查六个页面，覆盖 390×844、1024×768、1175×600、1280×768、1440×900 等视口。发现并修复窄屏报告库撑宽页面、AI 入口被导航遮挡、矮屏总览留白过多等问题。公网应用经济学 Word 编辑器实际加载就绪，验证左右栏关闭，没有修改或保存文档。未发起付费模型请求。
- 腾讯云 `/opt/word-tool` 与运行中 app 容器已更新静态资源，入口版本 `20261229-3`。更新前的前端备份在服务器临时目录 `/tmp/wt-7bf29b5e.umpRPmID/before.tgz`，临时文件可能随系统清理。系统体检 0 个 P0、0 个 P1、9 个原有 P2。更新了 `scripts/check_demo_dashboard.py` 中旧导航与 AI 入口断言，完整端到端脚本尚未执行。
- 下次修改继续核对共享额度提示打开与关闭、历史报告列表很长和移动端左右栏切换三类状态。

## 2026-12-29 全学科对话与学科独立工作区

- 总览页底部新增“所有学科 AI 对话”中央聊天框。每次提问由服务端构造 `all_subjects` 上下文：46 个学科目录、学科配置、ESI 标记、全部已生成/历史 Word 的页数/图表数/来源/QA 元数据，以及各学科主报告的素材摘要；支持覆盖情况、ESI 分布、报告数量与跨学科概览问答。总览会话单独保存在浏览器 `word-tool-overview-chat-v1`。
- 总览页学科入口改为“选择学科，进入独立工作区”，跳转 `/subject/<学科代码>`。该路由隐藏左侧导航、原右侧 Word AI 侧栏和页脚，展示独立工作页：中央为该学科专属对话，右侧为学科配置、当前 Word 摘要、打开 Word / 图表解析 / 生成入口和推荐问题。
- 单学科推荐问题点击后直接发送到中央聊天框；切换学科或返回总览时，每个学科使用独立 localStorage 会话前缀 `word-tool-subject-chat-v1:<code>`，切换学科后对话互不串线。
- 服务端新增 `build_scope_context()`：`subject` 范围只构造当前学科配置和所属报告；`/api/ai/chat` 会拒绝学科不存在、报告不属于所选学科或任务不属于所选学科的请求，防止跨学科上下文混入。
- 本地与公网验证：46 个学科目录与 49 份线上 Word 元数据进入全学科上下文；单学科请求携带当前 `report_id` 并返回报告摘要；跨学科报告请求返回 `400 当前报告不属于所选学科`；点击推荐问题自动发送、手动输入、切学科隔离、返回总览、历史恢复、1440/1180/900/390 宽度无横向溢出均通过；浏览器无 JS 错误。
- 提交 `1224087`（新增全学科对话与学科独立工作区）已推送 `main` 与 `codex/mac-portability`；服务器 `/opt/word-tool` 应用补丁并重建重启后，公网 `/overview` 与 `/subject/0830` 验证通过。系统体检 0 个 P0、0 个 P1、9 个原有 P2。

## 2026-12-29 已生成表格素材预览修复与线上复部署

- 用户反馈“软科 peer 排名表（表格 · 已生成）”主体仍显示“图表绘制中”。根因是 `public_report_artifacts()` 只把 `report["charts"]` 中的图片映射为预览，部分已生成表格的 `artifacts/<artifact_id>/table.png` 因而出现 `status=generated` 但 `preview_url=null`；前端旧兜底又把无预览的已生成素材误显示成运行中。
- 修复：`public_report_artifacts()` 对任意 `has_preview=true` 的素材生成 `/api/reports/<report_id>/artifacts/<artifact_id>/preview`；Flask 新增对应预览路由并校验 artifact 目录；前端仅在 `running` 时显示绘制中，已生成但无预览时给出准确说明。
- 本地验证：历史报告“环境科学与工程”的 `table_04_mainland_rank_band_distribution` 预览路由返回 `200 image/png`；`node --check`、`py_compile`、`git diff --check` 通过。
- GitHub：提交 `1fcbf2273f117487f6d5a5014c6287ef26e6fbab`（修复已生成表格素材的预览），已推送 `main` 与 `codex/mac-portability`。
- 线上复部署：通过腾讯云 TAT 分块上传补丁包，服务端 SHA-256 `b068d02327c3e7dbe4406ee07a9bdad5e4db1a58a17272bfc89cf4bd6cd12803` 校验通过；在 `/opt/word-tool` 覆盖三个文件后后台执行 `docker compose build --build-arg PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple app && docker compose up -d --force-recreate app`。
- 公网验证：`http://111.229.177.64:8776/api/reports/f760a79fae55e71fc9` 已返回该表格的 `preview_url`，实际请求预览返回 `200 image/png`（约 51 KB）；`/assets/app.js?v=20261225-3` 已包含修复后的兜底文案；`/api/health` 连续返回 200。

## 2026-12-25 个人 Key、全量图表解析、布局优化与 GitHub 同步

- 新增 `/settings` 个人 Key 页面和左侧“05 个人 Key”入口：支持保存、显示/隐藏、替换、清除个人 DeepSeek Key；Key 只保存在当前浏览器并向 AI 请求发送 `X-User-API-Key`，不写入服务器文件或 Git。
- AI 问答、报告生成和图表结构化解析已支持请求级个人 Key 覆盖；共享试用 Key 与 `AI_KEY_NOTICE` 仍只存在服务器 `.env`。个人 Key 启用后侧栏提示自动隐藏；额度提示框增加关闭按钮并记住关闭状态。
- 报告图表区支持任意 Word：`GET /api/reports/<id>` 返回 `artifacts`；历史报告的逐图节点由 `public_report_artifacts()` 从其 `run_dir`/图表路径恢复，预览通过 `/api/files/<id>/chart/<index>` 提供；右侧 AI 问答接收图表真实数据。本次生成 Word 的“AI 解析这张图”仍使用任务缓存，历史 Word 的解析直接走右侧统一 AI。
- 页面适配优化：左右侧栏缩窄（216px / 304px），压缩 AI 侧栏标题、对象选择、引用、消息、提示和表单内边距；工作区使用 container query，在中心列变窄时把任务设置改为紧凑横向布局、六阶段三列宽卡片，进一步变窄时自动两列/单列。
- 公网验证：个人 Key 保存/清除与提示显示/隐藏通过；历史“环境科学与工程”读取 22 个逐图节点并正常加载预览；1440px 打开左右侧栏时六个阶段卡片宽约 274px，无横向溢出；页面无 JS 错误。
- 服务器信息、目录、端口、TAT/健康检查、环境变量说明、资源快照、新电脑重新部署和更新命令已写入 `docs/SERVER_DOCKER_DEPLOY.md`，并在 `README.md` 顶部给出入口。
- 本轮及此前尚未提交的 Docker 部署、Word 对象工作区、个人 Key、图表和布局改动已整理为本次 GitHub 同步提交；`main` 与 `codex/mac-portability` 推送后再以远端领先核对。`.DS_Store`、`slides_work/`、`runtime_data/` 内容与 `.env` 不提交。

## 2026-12-25 Word 对象工作区重构与线上复部署

用户指出报告页只有示例预览，历史 Word 与运行中的新 Word 不能被选中编辑，生成完也缺少明确对象关系。现已将报告审阅重构为统一的 Word 对象工作区，并完成服务器重建重启。

- `/reports` 改为“Word 对象库 + 当前选中对象”两栏：左侧列出全部已生成/历史 Word，支持搜索、缩略图、对象状态、随机选中，以及卡片级“编辑/预览/删除”；右侧只展示当前选中 Word，并固定提供“打开页面预览 / 在线编辑 Word / 下载 / 用 AI 分析 / 删除 Word”。
- AI 侧栏新增持久“当前 WORD 对象”选择器；选中对象同时更新右侧 scope、推荐问题、AI `/api/ai/chat` 的 `report_id` 与编辑工作区。Word 来源跨页面使用 `localStorage` 记忆，历史 Word 也可直接成为 AI 分析对象。
- `reports()` 统一返回可编辑对象元数据（`editable / workspace_job_id / edited`）；历史报告首次编辑时通过 `POST /api/reports/<id>/workspace` 复制到 `outputs/web_demo_runs/<workspace_id>/report/` 的独立工作副本，原发布文件不覆盖；再次编辑复用同一工作副本。
- 编辑保存的 `finalize_editor_version` 现在保留原 `report.id`、`origin`、来源榜单、图表列表与 ESI 标记，并补 `edited / workspace_job_id`。快速保存与后台重排都绑定当前 Word 的 workspace id，不再误用“最近一次任务”的 job id。
- 删除接口 `POST /api/reports/<id>/delete`：本次生成的 job 会连同报告目录与编辑版本删除；历史/打包 Word 用 `web_demo_runs/_metadata/deleted_reports.json` 墓碑隐藏，不删除发布包原始文件。
- 新任务轮询到 `success` 后自动调用 `selectReport(job.report.id)`；如果用户当时仍在“任务运行”页，会自动跳到 `/reports` 显示刚生成的 Word，并立即启用编辑与删除。
- “图表解析”按当前 Word 所属任务校验；选中历史 Word 时不会把最近任务的图表冒充成它的图表，而是提示切换到本次生成的 Word 或重新生成。
- 本地验证：`scripts/check_demo_dashboard.py` 全量通过；额外实测历史 Word 自动创建 workspace、载入真实分页编辑器、返回 Word 后随机选中切换、合成 job 的 UI 删除成功、生成完成自动选中并跳转报告页。所有测试副本已清理。
- 公网服务器已重建 `word-tool-app:local` 并重启；`/api/reports` 当前 47 个对象全部 `editable=true`（1 个本次生成、46 个历史），最新任务“计算机科学与技术”状态 success。真实 Edge 实测历史“环境科学与工程”可打开 OnlyOffice、完成加载并自动同步“OnlyOffice 选区”引用 chip；验证后测试 workspace 已清理，浏览器已恢复选中最新生成 Word。
- 本轮涉及 `scripts/run_demo_dashboard.py`、`frontend/demo/{index.html,app.js,workspace.css}`、`scripts/check_demo_dashboard.py` 与文档；连同此前 Docker 部署包仍留在工作区，尚未提交或推送 GitHub。

## 2026-12-25 腾讯云轻量服务器实机部署

用户已购买腾讯云轻量应用服务器并要求完成正式部署。部署已在本机之外完成，当前可供公网试用。

- 实例 `lhins-65m0kc4k`（Ubuntu-IV15，Ubuntu 24.04.4，x86_64，4 核 8 GiB，120 GiB SSD），公网 IP `111.229.177.64`；部署目录 `/opt/word-tool`。
- 服务器已安装 Docker 29.1.3 与 Docker Compose 2.40.3，并配置腾讯云内网镜像源；应用镜像在服务器原生 x86_64 构建，OnlyOffice 官方 digest 镜像拉取成功。
- 运行数据已解压到 `/opt/word-tool/runtime_data`：`processed` 4.6 GB、`external_data` 419 MB、`outputs` 1.1 GB；下载的 1.39 GB 压缩包逐项通过 size 与 SHA-256 校验，入口要求的覆盖审计 CSV 存在。
- 腾讯云防火墙已放行 TCP `8776`（应用）与 `8088`（OnlyOffice），来源 `0.0.0.0/0`。当前访问入口：`http://111.229.177.64:8776`。
- 服务器 `.env` 权限为 `600`，已配置试用模型 Key 与 `AI_KEY_NOTICE`；Key 只保存在服务器环境文件，不写入仓库、文档或镜像。`GET /api/ai/status` 返回 `configured=true`，并在右侧 AI 侧栏显示“当前使用开发者个人 DeepSeek Key，额度有限，请尽快添加个人 Key。”提示框。
- 公网实测：`/api/health` 返回 200；OnlyOffice `/healthcheck` 返回 `true`；46 个学科、46 份历史报告可读取；真实 DeepSeek 问答 1.3 秒返回 `ready`，模型答复为 `deepseek-flash`，无 grounding warning。
- 浏览器实测：公网 `/reports` 正常；登录后在线编辑入口可加载 OnlyOffice 文档服务并显示文档；选中 Word 全文后右侧自动生成“OnlyOffice 选区”引用 chip 和针对文字的推荐问题。测试用临时 job 已清理，`/api/bootstrap` 的 `latest_job` 为 `null`。
- 当前公网暴露为 HTTP 且无登录态，OnlyOffice JWT 仍关闭，仅适合短期可信人员演示。长期开放前必须补 HTTPS/域名、登录鉴权、访问限流与 OnlyOffice JWT；共享试用 Key 应设置额度并尽快替换为使用者个人 Key。
- Docker 部署包、容器兼容改动、`AI_KEY_NOTICE` 提示功能与本次文档更新仍在工作区，尚未提交或推送；`.DS_Store`、`slides_work/` 继续排除。

## 2026-12-25 Docker 部署打包

用户准备部署到服务器，已补齐 Docker 部署包，但本轮改动尚未提交。

- 新增 `Dockerfile`、`.dockerignore`、`compose.yaml`、`.env.example`、`deploy/fonts.conf`、`deploy/docker-entrypoint.sh`、`scripts/dashboard_wsgi.py` 和 `docs/SERVER_DOCKER_DEPLOY.md`。
- 应用镜像 `word-tool-app:local` 约 1.5 GB，包含 Python 3.12、Gunicorn、LibreOffice headless、Poppler、Noto CJK / Liberation 字体；OnlyOffice 使用官方镜像 digest `sha256:ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3`，镜像约 3.17 GB。合计约 4.7 GB（未压缩），不含约 6.3 GB 的 `runtime_data`。
- 运行数据通过 `runtime_data/processed`、`runtime_data/external_data`、`runtime_data/outputs` 挂载；当前 `.env.example`、`compose.yaml` 和入口脚本会检查必要数据文件，缺失时拒绝启动并给出中文提示。
- `run_demo_dashboard.py` 增加 Linux/容器兼容：`REPORT_DEMO_HOST/PORT`、`ONLYOFFICE_ENABLED`、`ONLYOFFICE_INTERNAL_URL`、`ONLYOFFICE_PUBLIC_URL`、`ONLYOFFICE_CALLBACK_BASE` 环境变量；历史任务状态中的旧机器绝对路径会按 job id 自动重映射到当前 `outputs/web_demo_runs/<id>`。
- `libreoffice_fields.py` 不再写死 macOS `/private/tmp` 和 `field_update_soffice`，Linux 容器会自动查找 `soffice`。
- 已验证：应用镜像 LibreOffice 字段更新成功（字段 4、目录 1、25 页），Poppler 渲染 24 页 PNG + PDF，字体匹配正确；Gunicorn 健康检查与 46 学科/50 报告读取正常；Compose 联调时 OnlyOffice 可访问 `http://app:8776` 的 DOCX 文件，应用可访问 `http://onlyoffice/healthcheck`，浏览器端可打开 OnlyOffice 并自动同步文字选区。
- 当前服务器部署注意：OnlyOffice JWT 仍关闭，只适合可信内网或带认证的 HTTPS 反向代理；2C/2G 不适合完整栈，建议 4C/8G。当前本机镜像是 arm64，若目标服务器是 x86_64，应在服务器原生构建或使用 `docker buildx --platform linux/amd64`。
- Docker/Compose 相关改动目前留在工作区，尚未提交或推送；`.DS_Store`、`slides_work/` 仍为无关本地未跟踪项。

## 2026-12-24 右侧统一 AI 助手与 OnlyOffice 选区桥接

用户要求把 AI 问答统一到右侧栏，并能直接选中当前图表或 Word 文字继续提问。已完成三栏 Agent 工作台：左侧导航、中间工作区、右侧统一 AI 助手。

- 桌面端右侧 AI 侧栏固定显示；窄屏收为右侧抽屉，通过右下角“✦ AI 助手”悬浮按钮打开。AI 侧栏在 `/overview`、`/generate`、`/charts`、`/reports` 四个页面共享，不随页面切换丢失上下文。
- 右侧 AI 侧栏标题区增加“»”收起按钮；桌面端收起后中间工作区多出 340px（1440px 视口下 864px → 1204px），右下角保留“✦ AI 助手”悬浮按钮恢复。收起状态用 `localStorage` 记忆；移动端继续使用右侧抽屉。
- 中间工作区上方的整条页面抬头已移除，不再占用纵向空间。左侧主导航顶部增加收起按钮，收起后中间工作区增加 236px 宽度，左上角保留悬浮“☰”展开按钮；收起状态写入 `localStorage`，刷新后保持。移动端 AI 入口改为右下角悬浮按钮，不占页面布局。
- 侧栏提供“选图表”和“打开 Word”两个直接入口：前者跳到 `/charts` 并自动带入当前图表；后者直接跳到 `/reports` 并打开 OnlyOffice（或轻量回退编辑器）。编辑器打开后侧栏显示“选区自动同步中”，用户选中的文字或图片会立即更新为右侧引用，不再提供“引用选区到 AI / 取当前 Word 选区”等手动按钮。
- 已引用的图表或 Word chip 可点击回到来源：图表 chip 回到对应 artifact，Word chip 回到报告页并重新打开编辑器；只有点“×”才会移除上下文。
- OnlyOffice 选区改为持续同步：插件开启 `initOnSelectionChanged`，每次重新划选文字都会刷新右侧 chip。图片选区通过 `GetSelectionType` 与 `GetImageDataFromSelection` 读取，上传到任务 `word_selections/` 并用 SHA-256 / 感知哈希匹配报告 artifact；匹配成功时 chip 显示缩略图和图表名，AI 上下文同时带入该图表真实数据。
- Word 编辑器打开时，`app-shell.editor-open` 会隐藏页脚并把工作区上下边距压到 10px，编辑器高度由 `calc(100vh - 165px)` 改为接近整屏 `calc(100dvh - 20px)`；OnlyOffice 开启 `compactHeader`，自定义顶栏压成单行，不再额外挤占文档区域。
- `/charts` 选中任一已生成图表后自动加入图表上下文 chip，可在右侧继续追问；原“AI 解析这张图”结构化解读保留为快捷入口，并新增“在右侧提问”按钮。
- `/charts` 的左侧长缩略图列表已移除，改为顶部“选择图表或表格”下拉框 + 前后切换按钮和位置计数；图表、图表看点和数据预览占满中间宽度，图表展示高度提高到 `clamp(390px, 54vh, 640px)`。
- `/reports` 的 OnlyOffice 和轻量编辑器都改为页内工作区，打开编辑时隐藏报告卡片但不遮挡右侧 AI 侧栏。编辑器顶部只显示“选区自动同步”，侧栏显示“选区自动同步中”。
- 新增本地 OnlyOffice 系统插件 `tools/onlyoffice-plugin/ai-sidebar-bridge/`，GUID 为 `asc.{3E5D8F7A-6B42-4C91-9A73-5F2D8E4B1C66}`。`start_onlyoffice.command` 每次启动会把插件同步到容器的 `/var/www/onlyoffice/documentserver/sdkjs-plugins/ai-sidebar-bridge-v3/`；OnlyOffice 对插件静态资源返回一年 `immutable` 缓存，因此升级插件必须使用新的版本化目录，`report/office/config` 当前指向 `ai-sidebar-bridge-v3/config.json`。插件借 `initOnSelectionChanged` 主动推送选区，经 `Common.Gateway.sendInfo` / `postMessage` 回传页面，并保留 `serviceCommand("aiGetSelection")` 查询能力。
- 新增 `scripts/report_assistant.py`、`GET /api/ai/status`、`POST /api/ai/chat`。请求携带 `message`、历史对话和 `context`（页面、任务、报告、图表节点、Word 文字选区或图片选区）；服务端汇总当前报告正文摘要、图表看点/真实数据预览、匹配图表和选区后调用 OpenAI-compatible 接口，返回 `ready / unavailable / error`。沿用 `web_demo_profile.json` 的 `chart_ai` 配置并继承 `word_pipeline.narrative_llm`；需要环境变量 `DEEPSEEK_API_KEY`，未配置时不伪造回答并明确提示。
- 验证：`scripts/check_demo_dashboard.py` 通过，新增 `unified_ai_sidebar`、`sidebar_direct_flow`、`chart_ai_context`、`automatic_selection_no_buttons`、`word_selection_live_refresh`、`word_image_reference`、`editor_full_height`、`ai_chat_api`、`left_sidebar_collapse`、`ai_sidebar_collapse`、`artifact_selector`、`no_top_header`。真实 Edge/Chromium 已确认：左栏收起后中间宽度 864px → 1100px，右侧 AI 收起后 864px → 1204px；图表页下拉选择器可用且无 22 项缩略图列表；上方 `.workspace-header` 已不存在；OnlyOffice 编辑器高度 885px → 1030px（1050px 视口）；重新划选文字 chip 会变化；真实点选 Word 图表图片会自动出现“指标共性图”缩略图引用并匹配对应 artifact；轻量编辑器也覆盖了选区刷新。无 Key 的对话提示与模拟模型调用均通过。
- OnlyOffice 页内保存也在隔离副本上复测通过：从 v5 保存为 v6，写入测试标记，后台 `editor_finalize` 为 `ready`，QA `pass`，重新分页 24 → 22 页；临时副本已清理，没有改正式报告。
- 主要功能已提交为 `0ef47b1 完成 OnlyOffice 页内编辑与统一 AI 助手`，并已推送 `origin/codex/mac-portability` 与 `origin/main`；本行交接状态的随后文档提交也同步到远端。`.DS_Store`、`slides_work/` 仍为无关本地未跟踪项。

## 2026-12-24 本地工作台端口调整为 8776

用户在 Microsoft Edge 打开 `http://127.0.0.1:8766` 时，旧标签页仍显示另一个本地
舆情项目（`/Users/lx/Documents/person/spider/web/index.html`）；两个项目先后使用
了同一端口，浏览器保留了旧页面。已将 `configs/runtime/agent_runtime_profile.json`
的 `web_demo.port` 改为 `8776`，并同步更新当前文档中的入口地址。

已在 Edge 新标签页验证 `http://127.0.0.1:8776` 显示“学科报告工作台”，能读到
47 份已检查报告、46 个学科选项、23 份完整抽查池和既有环境科学与工程成功任务。
另修复首页条件缓存：`run_demo_dashboard.py` 对 `/` 禁用条件 GET 并返回
`Cache-Control: no-store`，已验证携带未来 `If-Modified-Since` 和旧 ETag 仍返回
`200` 与当前工作台 HTML，避免本机端口复用时浏览器继续展示上一项目的缓存页。
后续本机统一使用 8776；历史 8766 的检查记录保留原文。

## 2026-12-24 OnlyOffice 页内 Word 编辑

用户要求做到标准 Word 那样的页内实时编辑。已完成 OnlyOffice Document Server 接入，报告审阅页的“在线编辑 Word”现在默认打开 OnlyOffice 页内编辑器；原来的左右分栏编辑器保留为服务不可用时的轻量回退。

- 本地检查点在 `e23dbc2 完成 Mac 适配与学科报告 Agent 工作台`，已推送到 `origin/codex/mac-portability` 并快进同步 `origin/main`；`.DS_Store` 与 `slides_work/` 仍是本地未跟踪产物。
- OnlyOffice 镜像 `onlyoffice/documentserver:latest`（arm64，digest `sha256:ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3`，约 947MB），容器 `word-tool-onlyoffice`，只绑定 `127.0.0.1:8088 -> 80`，本地关闭 JWT；数据卷 `word_tool_onlyoffice_data`、日志卷 `word_tool_onlyoffice_log`。Colima default 实例为 4 CPU、8GiB。
- OnlyOffice 10 默认 SSRF 防护会拒绝 `host.docker.internal` 的私有地址；`start_onlyoffice.command` 会把容器 `/etc/onlyoffice/documentserver/local.json` 的 `services.CoAuthoring.request-filtering-agent.allowPrivateIPAddress` 设为 `true` 并重启容器，再等待 `http://127.0.0.1:8088/healthcheck` 返回 true。`start_report_demo.command` 也会先调用它；失败时自动保留轻量编辑器回退。
- Flask 新增接口：`GET /api/jobs/<id>/report/office/config`（创建编辑会话、返回 OnlyOffice 配置和 32 位 session id）、`GET /api/office/files/<job>/<session>`（给容器下载 DOCX）、`POST /api/office/callback/<job>/<session>`（接收状态 1/2/4/6 等回调并保存）、`POST /api/jobs/<id>/report/office/forcesave`（CommandService 强制保存）、`GET /api/jobs/<id>/report/office/session/<session>`、`POST .../finish`（忽略关闭时的重复回调）。回调用 `host.docker.internal:8776` 访问 Flask，文件接口已验证容器可直接读取。
- 最初曾使用 `#office-dialog` 全屏弹窗嵌入 OnlyOffice；现已由上方统一侧栏改动替换为报告页内的 `#office-workspace`，使 OnlyOffice 编辑与右侧 AI 助手同时可见。点击“保存并返回”仍会触发强制保存并轮询会话状态，检测到 changed 后关闭编辑器、更新任务状态，并在后台完成目录更新、真实分页渲染与 QA。重复内容用 `last_uploaded_hash` 去重；较早版本的 finalize 不会覆盖较新版本。
- 验证：`check_demo_dashboard.py` 通过，检查列表包含 `onlyoffice_available`；临时任务副本上用 OnlyOffice 输入“【OnlyOffice保存验证】”并保存，得到 `document_version=6`、后台 finalize ready、QA pass、测试文本写入新 DOCX，随后清理临时副本，没有修改用户正式报告。OnlyOffice 重新分页后页数可能和 LibreOffice 初稿不同（示例从 24 页变为 22 页），以后台最终 QA/页数为准。同一页面连续打开/关闭 OnlyOffice 两次也通过。
- 现有 OnlyOffice 配置是本地单用户模式：JWT 关闭、只绑定 127.0.0.1；开放给多人或局域网前必须启用 JWT、HTTPS、登录和访问控制。

## 2026-12-24 Word 快速保存与后台分页更新

用户反馈在线编辑导出保存太慢。实测原同步链路约 8.6 秒：文字修改约 0.05 秒、LibreOffice 更新目录约 3.6 秒、整份 24 页渲染与 QA 约 4.9 秒，慢点集中在目录更新和整份渲染。

- `report_editor_save` 改为快速路径：应用文字修改、写入新版本 DOCX 和统一字体后立即更新任务状态，把新 DOCX 作为下载文件；旧分页预览暂时保留，返回 `fast_saved=true` 和 `editor_finalize.status=updating`。正常响应约 0.16 秒。
- 后台线程执行 LibreOffice 目录更新、整份渲染与 QA，完成后把 `state.editor_finalize` 置为 `ready`，将任务报告切到新版本的分页预览；若期间已有更新版本保存，旧线程自动放弃写回。后台失败时保留已保存 DOCX，并在状态中返回明确错误。
- 前端保存后立即提示“已保存，正在后台更新分页预览”，轮询任务状态；后台完成自动刷新真实分页并提示“已保存为 vN，真实分页预览已更新”。若用户在后台更新期间继续输入，只刷新左侧分页，不重置右侧未保存文字。
- 验证：隔离副本上的后端保存响应 0.157 秒、后台完成 8.86 秒、24 页 QA pass；浏览器端到端保存约 0.23 秒进入快速保存状态，约 9.17 秒后台完成并自动刷新预览；`check_demo_dashboard.py` 通过。

## 2026-12-24 多页面 Agent 工作台导航

用户反馈一页展示完需要反复滚动、内容分类不清晰，要求按 Agent 系统重整为多页面导航。已完成左侧固定导航和四个独立路由，原有功能与接口保留，只调整信息架构：

- `/overview`：总览，展示当前 Agent 状态、最近任务、已检查报告数、可生成学科数、完整抽查池、当前图表节点数和模块入口；
- `/generate`：任务运行，选择学科、启动任务、查看六个执行阶段、结果区与运行日志；
- `/charts`：图表解析，逐项节点列表、单张图表预览、真实数据预览、图表看点与按需 AI 解读；
- `/reports`：报告审阅，当前报告、分页预览、Word 下载、在线编辑与随机样例。

实现集中在 `frontend/demo/index.html`、`frontend/demo/workspace.css` 和 `frontend/demo/app.js` 的客户端路由；`run_demo_dashboard.py` 为四个路径都返回同一入口 HTML，支持直接访问和刷新。移动端导航改为顶部横向可滚动条，图表列表限制高度并内部滚动，避免页面被长列表拖长。验证 `scripts/check_demo_dashboard.py` 通过，新增覆盖 `multi_page_navigation`、`deep_links`、`mobile_width`；桌面截图在 `outputs/web_demo_validation/overview-desktop.png`、`generate-desktop.png`、`charts-desktop.png`、`reports-desktop.png`，手机截图在 `dashboard-mobile.png`。

## 2026-12-24 图表逐项展示、AI 解读与 Word 在线编辑

本轮把“图表分析”从一次性展示全部图片，改为可逐项查看的节点与结果，并为当前报告增加在线编辑和版本化导出。

- 新增 `scripts/demo_artifacts.py`：从每个素材目录读取真实 CSV、spec、readiness 与 narrative bundle，输出数据摘要、真实数据预览和预览 URL；没有 `state.artifacts` 的旧任务会从磁盘回填，已有任务无需重跑。`demo_worker.py` 在生成事件中写入 `state.artifacts`，`demo_stage_results.py` 只返回当前 artifact 的预览，不再把所有图片塞进同一节点。
- 新增逐项 AI 解读入口：`POST /api/jobs/<id>/artifacts/<artifact_id>/analyze`；配置在 `configs/runtime/web_demo_profile.json` 的 `chart_ai`，继承 `word_pipeline.narrative_llm` 的 provider/base_url/model/api_key_env。当前 `enabled=true`、`auto_analyze=false`，点击按钮才调用；没有 `DEEPSEEK_API_KEY` 时返回明确不可用原因，不生成假解读。结果缓存在素材目录的 `ai_analysis.json`；有模型 Key 时对输出中的数字做材料核对，不通过时自动重试修正。
- 新增 `scripts/demo_document_editor.py` 与 `/api/jobs/<id>/report/editor`、`/save`：编辑器左侧直接显示当前 DOCX 的真实 Word 分页渲染（页数、封面、页眉页脚、缩进与版式与导出一致），右侧按标题、正文、图注或表格分组编辑文字；图片只读。修改后复制为新版本，保留原报告并按 `document_editor/versions/<stem>_edited_vN.docx` 保存；保存时重新更新目录、统一字体、渲染页面并做 QA，更新任务状态中的当前报告；原文件不覆盖。编辑器不再用连续网页长页模拟 Word。
- 前端新增“03 / 图表逐项解析”区（逐项节点列表、单图预览、真实数据表、图表看点、AI 解读）与 Word 编辑器对话框；结果审阅区新增“在线编辑 Word”按钮。旧节点结果中的 artifacts 卡片只保留汇总与跳转入口，详细内容由逐项区展示。
- 验证：`scripts/check_demo_dashboard.py` 通过，新增检查覆盖逐项节点数量、预览 URL、Word 编辑器加载和手机宽度；真实生成了环境科学与工程任务 `c84b8510328348b6a98c6cb39c9c346f`，22 个节点逐个出现（21 个生成、1 个 US News 候选权重跳过），24 页、14 张图；在该任务上实测在线改字保存 v1、恢复原文保存 v2，QA 均为 pass，最终下载文件不含测试文本。AI 解析链路用本地模拟模型验证了 JSON 解析、数字未落地时自动重试和缓存命中；真实模型调用待配置 `DEEPSEEK_API_KEY`。

最近人工核查日期：2026-11-06；本目录初始化于 2026-10-19。后续更新请同时记录日期和证据文件。

## 2026-11-06 ESI 前千分之一学科批量报告

用户要求为同济大学 ESI 前千分之一学科批量生成 Word 报告，提供文件夹与
压缩包。按源报告表 3 口径共 9 份：8 个前千分之一学科，另加已进入前万分
之一的工程学（源报告把“前千分之一”记为 9，含前万分之一）。

- 批量入口：`scripts/build_esi_top_one_per_mille_reports.py`；工程学指标
  配置：`configs/esi_trend/engineering_profile.json`。
- 6 份主报告由现有完整学科报告走 ESI 修订链路重新生成；地球科学、社会
  科学总论、工程学生成 ESI 专题报告。
- 交付目录 `outputs/esi_top1pm_20261106/`：`Word/` 9 份 DOCX、`QA/`
  9 份检查结果、`README.txt`、`generation_manifest.json`。
- 压缩包 `outputs/同济大学ESI前千分之一学科Word报告_20261106.zip`，
  SHA-256 `889e066913f2b9bc8f327a30c786a1791b61dde0e974e9547436611eabe627bc`；
  解包核对 20 个条目，9 份 DOCX 可正常提取。
- 9 份报告页数合计 166：环境/生态学 24、材料科学 29、化学 28、计算机
  科学 27、临床医学 26、药理学与毒理学 27、地球科学 1、社会科学总论 1、
  工程学 3。
- 全部报告 QA 为 pass，字体检查 mismatch 为 0，空白页和稀疏页为 0；
  6 份主报告各 27 条目录页码与实际页一致。
- 本轮未提交、未推送 Git；工作区原有改动保持原状。

## 2026-11-06 Word 字体统一

用户转达导师要求：生成 Word 的中文统一为宋体，字母数字统一为
Times New Roman。已在最终 DOCX 层建立统一机制，不再依赖模板各处的
黑体、仿宋或单独 run 设置。

- 新增 `scripts/report_fonts.py`，统一正文、样式、表格、题注、页眉、
  页脚、脚注和批注中的 `w:rFonts`；清除主题字体覆盖，补齐文档默认字体
  和全部样式字体。
- 字体策略写入 `configs/runtime/agent_runtime_profile.json` 的
  `word_pipeline.font_policy`。Word QA 新增 `fonts` 硬性检查，
  不一致时阻止报告通过。
- Mac 的 LibreOffice 仍在临时渲染副本中把宋体映射为 Songti SC；
  字段更新和导出后恢复宋体 / Times New Roman，不把 Songti SC
  写回交付文件。`configs/runtime/macos-fonts.conf` 增加宋体别名。
- 现有保留报告已统一字体并重新更新目录、渲染。DOCX 字体检查 0 不一致，
  24 页、27 条目录页码全部匹配；原文件备份在
  `/Users/lx/Documents/Codex/word_tool-runtime/outputs/mac_portability/backups/`。
- 使用现有学科素材重新走完整 Word 生成链路，字段更新、字体检查和 QA
  均为 pass。验证版位于
  `/Users/lx/Documents/Codex/word_tool-runtime/outputs/mac_portability/font_policy_regeneration/`。
- 字体验收回执为 `outputs/mac_portability/font_policy_validation.json`。
  7 项 Mac 平台回归和完整可迁移性检查通过；系统体检仍为 P0/P1 = 0，
  P2 = 9。
- 当前统一范围是 Word 可编辑文本与样式。图表和表格图片中的像素文字
  属于栅格素材，尚未改造成中西文混排字体。

## 2026-10-22 项目熟悉核查

本轮按用户“了解项目”的要求阅读交接、配置、数据契约、QA 说明和主要调用链，
未重新生成报告或运行全量审计。实际 Git 分支仍为 `codex/mac-portability`，
已有未提交适配修改保留。本轮仅补充人工交接并刷新自动证据。

- 读取 `outputs/mac_portability/deployment_receipt.json`，确认其记录为 pass；
  对回执指向的 DOCX/PDF 重新计算 SHA-256，两者均与回执一致。
  24 页、14 图、27 条目录核查及视觉检查结论沿用原验收，本轮没有重复渲染。
- 确认 processed/external_data/outputs 三个符号链接指向项目旁正式数据；
  以只读方式打开 ranking.sqlite，确认现有 7 张表。
- 本轮访问 `http://127.0.0.1:8766/api/health` 和 `/api/bootstrap` 均连接被拒绝；
  页面服务当前未启动。需要使用时双击 `start_report_demo.command`。
- 现有 readiness 记录 P0/P1 为 0，P2 为 9：6 项 CSV 回退、
  1 项素材完备性提示、2 项遗留代码提示；这是原审计记录，不是本轮重新体检结果。
- 配置入口存在差异：全局请求为计算机科学与技术 0812，演示默认环境科学与工程
  0830；全局 narrative_llm 开启，demo_worker 按演示配置关闭。
  `run_subject_report.py` 另有显式开关覆盖，调用前应确认具体入口。

下一步依用户新任务确定；如继续维护，优先关注旧说明与入口配置差异、
大型图表/Word 组装模块，以及已披露的数据与素材缺口。

## 2026-10-22 Mac 本机适配

当前执行位置为 `/Users/lx/Documents/Codex/word_tool`，Apple Silicon arm64，
macOS 26.6，项目独立 Python 3.12.15 `.venv`。分支
`codex/mac-portability`，基于 `aeedbc01bfff9ed13227e9b739483245a14485d6`。
本轮用户要求不推送；也没有提交，所有源代码改动仍待用户确认。

正式数据独立存放 `/Users/lx/Documents/Codex/word_tool-runtime`，
项目 processed/external_data/outputs 为符号链接。Release 三个 Mac 所需组
64 + 213 + 20,896 文件已逐文件 SHA-256 校验，未下载 windows_tools。
回执 `.local/runtime-manifest.json`、`.local/restored_groups/`、
`.local/runtime_restore_receipt.json` 保留。不要删除正式数据或历史报告。

Mac 双击 `start_report_demo.command`；初始化为 `setup_new_computer.command`。
完整环境与显式变量见 `docs/MAC_DEPLOYMENT.md`、`tools/migration/setup_mac.py`、
被忽略的 `configs/runtime/local_runtime.json`。当前页面服务监听
`http://127.0.0.1:8766`。机器重启后需要重新双击启动。

修复 Windows 反斜杠与盘符历史路径、外置数据链接、PATH 分隔符、原生中文字体。
Windows pywin32/Word COM 和 CMD 入口保留。Mac 使用项目完整 LibreOffice
的独立 Basic profile 更新目录与域，后续布局处理后再更新一次，
标准 Documents 链路渲染 PDF/PNG。特别注意：只提取到 PDF 中文不代表
字形显示正常；本轮已修复缺少中文字体导致的不可见文字。
目录采用单独紧凑样式，并禁止表格行跨页拆分。

已验证 46 个学科、46 份历史报告索引，真实生成环境科学与工程报告；
核查记录在 `outputs/mac_portability/` 与 `outputs/web_demo_validation/`。
7 项平台回归检查、状态并发读写、桌面/手机浏览器预览和下载、随机抽查通过。
目录 27 条逐项与 PDF 实际章节页匹配，页码域保留。
最终保留任务 `f9448c3aa9da46d39255205cd2bc09bb`，六阶段成功，
24 页、14 张图、21 项素材，24 页 PNG 已逐页查看。
验收回执为 `outputs/mac_portability/deployment_receipt.json`、
`visual_inspection.json`、`cleanup_receipt.json`。
本次三个早期测试任务已在保留小型诊断记录后删除；不要继续使用旧任务中的
20/25 页结果。正式数据恢复分包、LibreOffice 安装 DMG 和测试副本已清理，
安装后的工具、独立环境、原始模板及全部历史数据保留。
系统体检目前 P0/P1 为 0，9 个 P2 为已有 CSV 回退、可选素材缺口及遗留脚本风险。
体检已纳入真实 demo_worker 状态，不再把缺少历史 report_agent 摘要误判为阻塞。
Windows 上真实 Word COM 未在这台 Mac 重测。

旧说明中的“私有仓库”为历史记录，GitHub 当前实际为 public；
本轮没有修改仓库可见性。网络直连下载不稳定，公开数据通过 ghfast.top
转发后仍按官方摘要校验，未向转发站发送凭证。Git origin 已是官方地址。

## 项目目标与当前阶段

项目位于 `E:\projects\water\word_tool`。利用国际排名、分项指标、学科映射、论文指标及核实后的 ESI 数据，按同济大学学科自动生成可审阅的 Word 分析报告，并用本地前端展示真实生成过程，供导师观看操作演示。

当前已存在完整 Word 链路、本地前端、连续录屏、30 秒演示及 GIF。根目录旧 `START_HERE_FOR_NEXT_AGENT.md` 混合保存了不同阶段说明，其中“还没有进入最终 Word 自动填充”等早期句子已被后续实现取代。当前操作入口优先参考 `docs/LOCAL_REPORT_DEMO.md`、运行配置和本目录历史。

## 原始输入 → 中间处理 → 最终任务

1. 原始输入：`data/` 中的排名 Excel、指标、学科映射及 Word 模板；ESI 来源和补充材料见相关 docs。原始文件保留。
2. 中间处理：构建数据治理与学科桥接，产出 `processed/ranking.sqlite`、CSV、来源选择和质量检查。`scripts/build_processed_core.py`、`build_ranking_indicators.py` 负责核心事实层。
3. 单学科任务：`scripts/run_subject_agent.py` 解析学科、选定榜单口径；`subject_artifact_builders.py` 产出图表、表格、来源记录与可用性结果。
4. Word：现有组装与 QA 链路生成 Word、更新域、渲染页面；批量入口包括 `run_batch_reports.py`，具体组装见 `build_word_replacement_trial.py`。
5. 演示：`demo_worker.py` 运行独立任务，`pipeline_observer.py` 发出真实阶段事件，`demo_stage_results.py` 提供阶段预览。前端每次从现有中间层开始，不重新执行全量 Excel 入库。

界面显示六个节点：数据检查、学科解析、来源决策、图表分析、Word 组装、渲染核查。一次运行一个报告任务。单次任务数据位于 `outputs/web_demo_runs/<job_id>/`，请求快照注入工作进程，不改全局学科请求。

## Windows 历史运行方式

双击根目录 `start_report_demo.cmd`，默认使用 `E:\conda_envs\graph-rag\python.exe`，本地地址为 `http://127.0.0.1:8766`。

- 全局配置：`configs/runtime/agent_runtime_profile.json`。
- 演示配置：`configs/runtime/web_demo_profile.json`，当前默认学科 `0830`，随机抽查默认 3 份。
- 目标学科配置：`configs/runtime/current_subject_request.json`。
- 报告编排与 ESI 展示关系：`configs/runtime/report_editorial_policy.json`。
- 软科原始文件选择：`configs/runtime/ranking_source_inputs.json`。

重要配置差异：web demo 的 `enable_narrative_api=false`；全局 runtime profile 的 narrative_llm.enabled 为 true，配置有 DeepSeek 提供方。不要把演示入口无需 API Key 的行为直接推定为所有批量入口的行为；运行前读实际调用链与配置覆盖。

## 最近完成的工作与可核查文件

- 最近项目聊天：`了解 word_tool 项目 (2)`，会话 ID `01a14a0d-e03a-7b02-b997-877581bcef13`。
- 导师希望看到直观操作演示，已建立选择学科、真实生成、节点回看、Word 预览下载和随机抽查流程。
- 30 秒视频：`outputs/web_demo_delivery_30s/operation-demo-30s.mp4`。
- 最新 GIF：`outputs/web_demo_delivery_30s/operation-demo-30s.gif`。本次检查文件存在，大小 11,007,607 字节；历史聊天报告为 30 秒、1280×800，具体检查见同目录 `gif_checks.json`。
- 原录制交付：`outputs/web_demo_delivery_v2/`；紧凑视频检查与帧映射见 30s 目录的 `video_checks.json`、`video_frame_mapping.npz`。
- 录制、导出逻辑与限制：`docs/LOCAL_REPORT_DEMO.md`、`scripts/build_demo_video_30s.py` 等。
- 软科 2026 数据接入：`docs/ARWU_2026_SOURCE_UPGRADE.md`；审计见 `outputs/arwu_source_upgrade_20260915/`。

上述视频/GIF文件存在已由本次读取确认；历史记录中“检查通过”的具体内容属于原任务证据。本次交接初始化没有重新跑报告、浏览器或视频完整解码验证。

## ESI 与学科映射的当前口径

演示继续使用已确认的六个报告关联：环境科学与工程、材料科学与工程、化学、计算机科学与技术、临床医学、药学。地球科学、社会科学总论由当前演示配置排除。ESI 宽领域、软科学科和教育部一级学科分别保留自身统计口径；图表展示关联不等于学科分类完全相同。

软科综合排名、同济历史指标和同行指标复用运行时选中的唯一口径。直接映射没有数据时，按映射置信度和披露策略决定处理，不自行用名称相近学科替换。

## 交接初始化时的 Git 状态（2026-10-19）

初始化前分支为 `codex/agent-overall-optimization`，最新提交 `2bec57d`，提交说明为“备份报告演示界面、ESI精简建议与连续录屏优化”。存在多项未提交业务修改和新增文件，本次全部保留。当前状态以 `state/git_state.json` 和实际 `git status` 为准。

`processed/`、`outputs/`、`external_data/`、`release/` 等在项目忽略规则中，Git 提交不能替代这些目录的文件备份。本交接目录的状态快照也不能代替数据和输出全量备份。

## 2026-10-21 GitHub 迁移阶段

用户明确授权将代码和运行数据迁移到另一台电脑，优先通过 GitHub，并要求传输完成后清理临时压缩包。已创建私有仓库 `https://github.com/Carry-LX/word_tool`，工作分支 `codex/github-migration`。原有业务修改全部保留并准备一并备份。

新增 `tools/migration/`、初始化入口、依赖清单和 `docs/MIGRATION.md`。运行数据计划包含 processed 64 文件（4,916,755,587 bytes）、external_data 213 文件（438,853,973 bytes）、当前演示及索引报告素材 20,896 文件（1,033,428,796 bytes）、Windows 工具 19,601 文件（1,683,187,934 bytes）。代码和原始 data 进 Git，运行数据在 `runtime-data-20261021` Release 分包。实际清单见本机 `outputs/github_migration/package_plan.json`。

运行入口优先项目 `.venv`；本机 Python 与 ASCII 临时目录覆盖记录到被忽略的 `configs/runtime/local_runtime.json`。历史索引旧绝对路径缺失时映射到当前项目，渲染优先项目标准脚本副本和 `.local/` 工具。不改写历史数据文件。

用户已确认本地备份提交，并授权继续上传、清理及提交校验和交接记录。代码和原有业务修改已在 `codex/github-migration` 本地备份，并推送远端 `main`。运行包 40,774 文件，未压缩 8,072,226,290 字节，六个分包共 1,933,116,219 字节；清单逐项保存 SHA-256。

已核查：Python 源码语法、中文内容及目录/文件名跨分包恢复、SHA-256 拦截、保护已有改动、目录穿越拒绝、临时分包清理、页面接口、46 学科选项和 46 历史报告索引。系统体检 P0/P1 为 0。Word 预检核对 COM 注册与 Python 导入。

远端 processed 分包已完整流式回读，64 文件逐文件 SHA-256 一致；Windows 工具已从附件完整恢复到独立中文目录，19,601 文件逐文件 SHA-256 一致，并使用恢复后的工具实际将中文报告转换为 PDF 和页面 PNG，中文输出目录可用。约 1.57 GiB 工具测试副本已删除。上传分包均在远端核验后删除本地副本，最终临时目录清理见本机 `outputs/github_migration/cleanup_receipt.json`。

发布入口为 `https://github.com/Carry-LX/word_tool/releases/tag/runtime-data-20261021`。Release 保留 `runtime-manifest.json` 和 `migration-checks.json`；本机详细证据在 `outputs/github_migration/`。`docs/MIGRATION_CHECKS.md` 保存人工核验结论，`docs/MIGRATION.md` 保存新电脑步骤。打包时提交与最终配套代码提交分别记录在 manifest 的 packaging_commit 和 code_commit。

## 下一位 AI 的第一步

当前用户授权的 GitHub 迁移工作已交付。先读取本目录、迁移文档和用户下一项要求；新电脑按初始化入口恢复运行环境与数据。若继续演示工作，先看本机已有 GIF/MP4 与检查结果；若修改跨学科、数据治理或可维护性逻辑，按项目规则运行 `scripts/audit_agent_system_readiness.py` 并检查 P0/P1，再生成 Word。

涉及界面或录屏时，按文档执行相应 dashboard、state I/O、recording、video 检查，避免重新运行真实任务造成重复。提交前先向用户总结文件和变更并取得确认；只做本地备份，不主动 push。

## 2026-11-28 演示文稿扩展版

- 用户提供 `演示文稿1.pptx`，要求沿用原风格补充 2–3 页特色/能力内容。
- 根据反馈，新增页改为复用真实项目产物：同济大学环境科学与工程 2026 排名概览、2021–2026 排名历史趋势、软科前 200 内地高校分项指标相对表现。
- 最终文件：`slides_work/output/演示文稿1_扩展版_数据可视化.pptx`，共 6 页；源文件未覆盖。
- 结构校验、字体校验、Artifact Tool 回读和最终渲染均通过；校验回执：`slides_work/.codex-finalizer-data/演示文稿1_扩展版_数据可视化.validation.json`。
