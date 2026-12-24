# Mac 部署与本机验证

部署日期：2026-10-21 至 2026-10-22，Asia/Shanghai。本轮只改本地分支
`codex/mac-portability`，没有提交、推送或改动远程 Release。

## 当前机器

- macOS 26.6，Apple Silicon arm64，Git 2.54.0，GitHub CLI 已登录 Carry-LX。
- 代码：`/Users/lx/Documents/Codex/word_tool`。
- 正式运行数据：`/Users/lx/Documents/Codex/word_tool-runtime`。
- 项目 `processed`、`external_data`、`outputs` 为指向正式目录的符号链接。
- Python：项目 `.venv/bin/python`，原生 CPython 3.12.15；无需 conda 或 Rosetta。
- 初始可用空间约 382 GiB。数据原始体积 6,389,038,356 bytes，另留依赖、
  报告输出和单个压缩分包空间；初始化要求至少 12 GiB 可用。

## 日常启动

双击根目录 `start_report_demo.command`。浏览器地址 `http://127.0.0.1:8776`；
关闭启动终端会结束页面服务。报告工作进程独立运行，重启页面后能读取既有任务。
Windows 继续使用原来的 `.cmd`、pywin32 和 Word COM，不安装 Mac 依赖。

在线编辑使用本机 OnlyOffice Document Server：`start_onlyoffice.command` 会启动
Colima 和 `word-tool-onlyoffice` 容器（只绑定 `127.0.0.1:8088`），并等待健康检查；
脚本同时把 `tools/onlyoffice-plugin/ai-sidebar-bridge/` 同步到容器的版本化系统插件目录
`ai-sidebar-bridge-v3/`（用于绕过 OnlyOffice 静态资源的强缓存），
供右侧 AI 助手读取 Word 当前选区。`start_report_demo.command` 会先调用它，失败时回退到项目内置的轻量文本编辑器。
OnlyOffice 当前为本地单用户配置（JWT 关闭，仅本机访问），开放多人使用前需启用
JWT、HTTPS、登录和访问控制。

业务参数仍在 `configs/runtime/agent_runtime_profile.json`、
`current_subject_request.json`、`web_demo_profile.json`；机器路径在被忽略的
`configs/runtime/local_runtime.json`。报告正文生成默认不调用外部叙述 API；
右侧 AI 助手和逐图表解读需要 `DEEPSEEK_API_KEY`，未配置时会明确显示不可用原因，
不会用固定模板冒充模型回答。

## 在另一台 Mac 初始化

1. 安装 Git、GitHub CLI、uv；`gh auth login` 后执行 `gh auth setup-git`。
2. 克隆仓库，保留本地已有修改。安装与芯片一致的 LibreOffice；
   arm64 选 aarch64，Intel 选 x86_64。Poppler 同样使用本机架构版本。
3. 在 `tools/migration/setup_mac.py` 顶部配置正式数据目录、LibreOffice、
   Poppler 目录及中文字体，或提前写入 `local_runtime.json`。
4. 双击 `setup_new_computer.command`。它创建 Python 3.12 `.venv`、
   安装锁定依赖、创建外置数据链接、校验工具后恢复数据。
   可通过标准 `UV_INDEX_URL` 选择可达的 Python 包源；本机使用清华镜像完成安装。
5. 初始数据源是 `runtime-data-20261021` Release。Mac 默认不下载
   `windows_tools`；保留 processed、external_data、demo_reports 三组。
   安装器不会静默覆盖已有实目录或不同数据文件。
6. 首次部署后运行下面的验证入口，再从页面生成一份报告。

初始化不会自动下载完整 LibreOffice 或安装系统包；缺少工具时明确报错，
按上述显式变量配置后重跑。它不会修改已有自定义字体和工具路径。

## 本机工具配置

PDF/PNG 使用 Codex 标准 `tools/documents/render_docx.py`，本机命中原生
headless LibreOffice 与 Poppler：

```text
/Users/lx/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/override
```

域更新使用项目 `.local/tools/LibreOffice.app` 完整 aarch64 版本 26.8.1；
headless 包不包含可用的 Basic 脚本组件，不能替代它更新目录。
安装包来自 LibreOffice 官方站，SHA-256：

```text
ca074e0b13571efb30a31fc531c5f95e997030637325e5d5de92d67aefdf0dfc
```

每次更新使用独立临时用户配置，运行项目自带 Basic 宏，不执行文档宏；
刷新正文及页眉页脚域、目录，保存为 DOCX，检查目录未丢失后原子替换。
超时会结束本次独立进程组，不关闭用户正在编辑的 Office 文档。
交付 DOCX 固定使用宋体与 Times New Roman，并收紧目录专属样式；
Mac 渲染时仅临时把宋体映射为 Songti SC，字段更新后恢复交付字体名。
原始模板不改。图片和尾部空段处理后再次更新域，最后才渲染和检查。
Word、LibreOffice 不保证逐像素一致，目录页码以本次实际 PDF 为验收依据。

中文渲染需要 `configs/runtime/macos-fonts.conf` 与 `SAL_FONTPATH`，
由 `scripts/platform_runtime.py` 注入子进程。仅能提取 PDF 中文文本不代表
字形真的显示；本轮曾发现这一缺陷，必须实际查看 PNG。

## 数据安全与网络

先检查恢复脚本，再恢复 Release 数据。每个压缩分包核对官方 manifest
中的 SHA-256，每个解压文件再次核验；拒绝路径穿越和未配置的外部符号链接。
已恢复文件不同默认停止，不覆盖。流式恢复最多留一个分包，消费后删除。
回执保留在 `.local/restored_groups/`、`.local/runtime_restore_receipt.json`
和 `.local/runtime-manifest.json`。

本机直连 GitHub 大文件超时，使用了 `ghfast.top` 公共转发；Git origin
已经恢复官方地址。仅对公开仓库启用转发，不发送 GitHub 凭证，并校验官方
摘要。仓库当前实际为 public，旧文档的 private 是历史描述。本轮不改变可见性。
需要直连时删除本机 `public_release_download_prefix` 配置。

## 验证入口

以下命令均在项目目录运行，不接收业务命令行参数：

```sh
.venv/bin/python -B tools/migration/check_portability.py
.venv/bin/python -B tools/migration/check_mac_portability.py
.venv/bin/python -B scripts/check_demo_state_io.py
.venv/bin/python -B scripts/check_demo_dashboard.py
.venv/bin/python -B scripts/audit_agent_system_readiness.py
```

浏览器检查是开发验收工具，额外安装 `playwright==1.59.0`，使用已安装的
Edge 或 Chrome；普通启动不需要 Playwright。可用环境变量
`REPORT_DEMO_BROWSER_CHANNEL` 指定已安装浏览器。
核查记录在 `outputs/mac_portability/`、`outputs/web_demo_validation/`；
正式报告、PDF、每页 PNG 和输入快照位于 `outputs/web_demo_runs/<job_id>/`。
体检明确读取真实 demo_worker 状态，而不是伪造 report_agent 成功摘要。
未恢复的历史 report_agent 汇总不等于当前演示链路失败。

## 本次验收结果

保留的实际生成任务：`f9448c3aa9da46d39255205cd2bc09bb`，环境科学与工程
0830，2026-10-22 00:22:21 至 00:23:07，六阶段成功。
DOCX/PDF 共 24 页、14 张分析图；27 条目录项与最终 PDF 章节页逐条一致，
正文页码域已核查，24 页 PNG 已逐页查看，中文、图表和表格可见，
没有空白页或稀疏页。保留原有业务内容与数据缺口披露，不作新一轮事实研究。
模板仍有个别表题与表格分处相邻页的原有排版行为，不影响阅读与页码核查。

7 项平台回归、46 学科与 46 份历史报告索引、状态并发读写、
桌面和手机端浏览器、下载与预览检查通过。系统体检 P0/P1 为 0；
9 项 P2 是既有 CSV 回退、可选素材及遗留脚本提醒，不等于数据完整无缺。
完整回执为 `outputs/mac_portability/deployment_receipt.json`，
逐页摘要为 `visual_inspection.json`，清理清单为 `cleanup_receipt.json`。

2026-11-06 补充：保留报告已统一为中文宋体、字母数字 Times New Roman，
重新更新目录并渲染；字体检查 0 不一致，24 页和 27 条目录页码保持匹配。
详细字体验收回执为 `outputs/mac_portability/font_policy_validation.json`。

仅删除本轮临时压缩包、安装 DMG、字段/渲染探针及三个重复测试任务。
早期失败原因与状态摘要保留在 `outputs/mac_portability/diagnostics/`；
Release 原有正式报告与全部恢复校验回执不删除。

跨平台代码保留 Windows COM 分支。本机只实测 macOS；
Windows 真实 Word 自动化仍需在 Windows 上回归，不能由 Mac 结果代替。
