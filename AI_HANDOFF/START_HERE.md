# word_tool：其他 AI 接手入口

2026-12-29 更新至 `20261229-5`。会话管理和七天清理见 HANDOFF 最新段落。`frontend/demo/chat-sessions.js` 必须与 `app.js`、`index.html`、`workspace.css` 同步发布，先加载会话脚本。

2026-12-29 更新至 `20261229-4`。任务运行页和总览选学科都进入独立工作区。学科内四个入口、报告筛选和问答校验见 HANDOFF「学科工作区贯通」。

2026-12-29 的界面布局见 HANDOFF「工作台布局与窄屏复查」。前端入口为 `frontend/demo/index.html`，配套 `app.js`、`workspace.css` 和 `campus.svg` 需要同步发布。

初始化日期：2026-10-19（Asia/Shanghai）。本目录可以直接用普通文本编辑器或其他 AI 读取，不依赖 Codex 登录、应用或 API。

## 阅读顺序

当前 Mac 部署优先读 `docs/MAC_DEPLOYMENT.md` 和 HANDOFF 的
“2026-10-22 Mac 本机适配”。Mac 启动入口是 `start_report_demo.command`，
数据在项目旁的 `word_tool-runtime`，不要按下文历史 Windows 路径操作。
2026-10-22 项目熟悉核查见 HANDOFF 同名小节；该次检查时页面服务未启动。
2026-11-06 起的 Word 字体规则见 HANDOFF 的“Word 字体统一”：
中文宋体、字母数字 Times New Roman，QA 不一致会阻断交付。
2026-11-06 的 ESI 前千分之一批量交付见 HANDOFF 同名小节：
`outputs/esi_top1pm_20261106/` 与同名压缩包。
2026-12-24 的右侧统一 AI 助手、图表/Word 选区问答与 OnlyOffice 页内编辑见
HANDOFF 的“右侧统一 AI 助手与 OnlyOffice 选区桥接”小节；本机入口统一为
`http://127.0.0.1:8776`。
当前线上实例、服务器目录与端口、运行数据、密钥边界、另一台电脑重新部署与服务器更新步骤均在 `docs/SERVER_DOCKER_DEPLOY.md`；个人 Key 页面、全量图表解析与布局优化见 HANDOFF 的“2026-12-25 个人 Key、全量图表解析、布局优化与 GitHub 同步”小节。
2026-12-29 已生成表格素材预览修复、本地验证、提交与线上复部署证据见 HANDOFF 的“2026-12-29 已生成表格素材预览修复与线上复部署”小节。
2026-12-29 总览全学科对话、学科独立工作页、推荐问题即点即发与跨学科上下文隔离见 HANDOFF 的“2026-12-29 全学科对话与学科独立工作区”小节。
服务器部署与 Docker 镜像打包见 `docs/SERVER_DOCKER_DEPLOY.md`；首次实机部署结果、公网地址、AI 试用配置与验证证据见 HANDOFF 的“2026-12-25 腾讯云轻量服务器实机部署”小节；当前报告审阅页的 Word 对象库、历史 Word 编辑副本、删除与生成后自动选中规则见“2026-12-25 Word 对象工作区重构与线上复部署”小节。

1. `HANDOFF.md`：当前目标、实现链路、交付物与未完成事项。
2. `DECISIONS.md`：已经形成的关键约定，以及旧文档冲突的处理方式。
3. `USER_RULES.md`、`snapshots/user/GLOBAL_AGENTS.md`、`snapshots/project/AGENTS.md`：用户与项目协作要求。
4. `history/INDEX.md`：按标题找到相关讨论，先看各聊天的 `OVERVIEW.md`，有疑问再读分段对话和原始 JSONL。
5. `state/export_manifest.json`、`state/git_state.json`、`state/project_inventory.json`：自动采集时间、记录范围、Git 与文件索引。
6. 项目实际文件；`snapshots/project/` 是本次保存的文档和配置副本。

`NEXT_AI_PROMPT.md` 可以直接复制到新 AI。只想上传少量资料时，先上传本文件、HANDOFF、DECISIONS、USER_RULES，再按需补充某个聊天分段和相关代码。能访问本机的 AI 直接读取整个目录即可。

## 2026-10-21 迁移任务

用户已授权创建 GitHub 私有仓库、上传当前代码和运行数据，并要求完成传输后删除临时压缩包。仓库为 `Carry-LX/word_tool`；迁移实现与新电脑步骤见 `docs/MIGRATION.md`。GitHub 迁移分支为 `codex/github-migration`。聊天、快照和自动状态仍保留本机，已设为 Git 忽略；人工交接说明随代码迁移。

迁移交付：远端 `main` 保存代码及原始资料，`runtime-data-20261021` Release 保存六个运行分包和清单。核查记录见 `docs/MIGRATION_CHECKS.md`；本机细项回执见 `outputs/github_migration/`。新电脑先运行 `setup_new_computer.cmd`，初始化后运行 `start_report_demo.cmd`，无需安装 Codex。

## 后续怎样保持可用

双击 `refresh.cmd`，可在 Codex 无法打开时重新采集本地聊天、文档快照、文件目录和 Git 状态。Python 路径在 CMD 顶部显式设置；筛选设置在 `tools/refresh_handoff.py` 顶部。没有第三方依赖，不调用模型，不联网。

刷新只更新自动生成的 history、snapshots、state。它不会理解新进度，也不会改写 HANDOFF、DECISIONS 或用户规则。每个稳定阶段由当前协作 AI 更新这几份人工交接文档，再运行刷新。

若某个相关聊天在其他工作目录开始，在脚本 `ADDITIONAL_SESSION_IDS` 中补入会话 ID。已导出的旧文件保留，以当前 INDEX 和 manifest 为本轮索引。日志中的附件引用不等于附件文件已打包。

此目录保存交接背景和证据；完整运行仍需要项目的数据、代码、输出与本机环境。原始聊天可能包含历史敏感文本，外发前按实际需要选取。
