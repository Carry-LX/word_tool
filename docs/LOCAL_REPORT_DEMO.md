# 本地报告操作演示

这套界面用于录制“选学科、运行流程、审阅 Word、随机抽查”的操作视频。前端连接项目现有生成链路，运行节点来自实际后台事件。

## 启动

Mac 双击 `start_report_demo.command`，独立部署与依赖说明见
`docs/MAC_DEPLOYMENT.md`；Windows 入口保持不变。

服务器 Docker 部署见 `docs/SERVER_DOCKER_DEPLOY.md`，包含应用镜像、OnlyOffice、数据卷和反向代理安全边界。

双击项目根目录的 `start_report_demo.cmd`。它优先使用项目 `.venv/Scripts/python.exe`，本机兼容入口为 `E:/conda_envs/graph-rag/python.exe`，启动后打开 `http://127.0.0.1:8776`。新电脑先按 `docs/MIGRATION.md` 运行初始化。关闭启动终端会结束服务；已经启动的独立报告任务会继续执行，其结果保存在任务目录中。再次启动服务可恢复显示。

主机、端口与子配置路径在 `configs/runtime/agent_runtime_profile.json` 的 `web_demo` 段设置。学科默认值、报告索引、抽查规则、Word 更新与运行输出在 `configs/runtime/web_demo_profile.json` 设置。脚本使用显式配置，无需命令行参数。

## OnlyOffice 启动

Mac 上双击 `start_onlyoffice.command` 会启动 Colima、`word-tool-onlyoffice` 容器并等待 `http://127.0.0.1:8088/healthcheck` 就绪；`start_report_demo.command` 会先尝试启动它，失败时保留轻量文本编辑器回退。容器配置、端口和是否启用见 `configs/runtime/web_demo_profile.json` 的 `onlyoffice` 段；当前只用于本机单用户，尚未启用 JWT/HTTPS。

启动脚本还会把仓库内的 `tools/onlyoffice-plugin/ai-sidebar-bridge/` 同步到容器的版本化目录 `ai-sidebar-bridge-v3/`，作为右侧 AI 助手的 Word 选区桥接插件。使用版本化目录是为了避开 OnlyOffice 对插件静态资源的一年 `immutable` 缓存。插件随容器服务加载，不使用额外端口或外部服务。

## 右侧 AI 助手

工作台桌面端默认显示右侧 AI 助手，点击标题区“»”可收起，右下角“✦ AI 助手”悬浮按钮可重新展开，收起状态会被记住；窗口窄于 980px 时收为抽屉。侧栏在四个工作区之间共享，并始终显示当前报告范围与已引用上下文：

- 侧栏点击“选图表”会直接跳到 `/charts`，当前图表自动加入“图表”上下文；点击“在右侧提问”可直接聚焦输入框。
- 侧栏点击“打开 Word”会直接跳到 `/reports` 并打开 Word 编辑器，侧栏显示“选区自动同步中”；在 OnlyOffice（或轻量回退编辑器）里选中文字或图片，引用会立即更新到右侧，没有额外的手动引用按钮。
- Word 编辑器打开期间会持续同步选区：重新划选文字会刷新右侧引用；点选文档中的图表图片会自动显示带缩略图的“Word 图片”引用，并匹配回报告中对应的图表数据。
- 已加入的图表或 Word 选区 chip 可以点击返回来源；点右侧“×”才会移除上下文。
- 上下文 chip 可单独移除；未引用图表或选区时，问题默认基于当前报告的正文摘要回答。
- 问答接口为 `GET /api/ai/status` 与 `POST /api/ai/chat`，复用 `web_demo_profile.json` 的 `chart_ai` 配置（未单独配置时继承 `word_pipeline.narrative_llm`）。当前环境需要 `DEEPSEEK_API_KEY`；未配置时侧栏和回答都会明确显示原因。
- `AI_KEY_NOTICE` 可配置右侧 AI 侧栏的额度提示；仅在 AI 已启用且 Key 已配置时显示，适合共享试用 Key 的额度与个人 Key 提醒。

## 页面导航

四个独立工作区通过左侧系统导航切换：

- `/overview`：总览，查看 Agent 状态、最近任务和快捷入口；
- `/generate`：任务运行，选学科并观察六个阶段；
- `/charts`：图表解析，逐项查看素材和 AI 解读；
- `/reports`：报告审阅，统一 Word 对象库。可搜索并选择本次生成或历史 Word，围绕选中对象预览、下载、在线编辑、删除或交给右侧 AI 分析。

左侧导航顶部有“«”收起按钮，收起后中间工作区增加 236px 宽度，左上角悬浮“☰”用于展开；收起状态会被浏览器记住。导航会更新浏览器地址，支持直接打开对应路径和前进后退；手机宽度下导航折叠为顶部横向滚动条，AI 助手入口为右下角悬浮按钮。中间区域不再显示独立的页面抬头，页面内容直接从各自工作区开始。

## 页面操作

1. 选择目标学科，点击“开始生成报告”。同一时间运行一个报告任务，防止图表、Word 与渲染争用资源。
2. 六个节点依次展示数据检查、学科解析、来源决策、图表分析、Word 组装与渲染核查。右侧结果区展示真实输入统计、匹配记录、榜单口径和 Word 检查结果；点击“图表分析”节点可跳到下方的“图表逐项解析”，每个图表或表格都有独立节点、单图预览、真实数据表和生成状态。点击节点可回看该步结果，点击“跟随运行”继续自动切换。记录按钮可展开事件与下载日志。页面刷新后恢复最近任务。
3. “图表逐项解析”顶部使用下拉选择器选择图表或表格，也可用左右按钮切换；不再展示长列缩略图。选中后查看图表、看点与真实数据，并自动带入右侧 AI 助手的图表上下文，也可以点击“在右侧提问”继续追问。点击“AI 解析这张图”仍会按需调用结构化图表解读并缓存（模型配置与 Key 见下文）。旧任务没有逐项状态时会从素材目录回填。
4. 新任务完成后，系统自动选中这份刚生成的 Word；如果用户仍在“任务运行”页，会自动跳到 `/reports` 显示它。后续随时可以在左侧“全部 Word”对象库选择本次或历史报告，或用 AI 侧栏的“当前 WORD 对象”下拉框切换；选中 id 会被浏览器记住。
5. 当前选中对象提供“打开页面预览 / 在线编辑 Word / 下载 Word / 用 AI 分析这个 Word / 删除 Word”。左侧每份 Word 也直接提供“编辑/预览/删除”快捷操作。删除本次生成的报告会移除其任务目录；删除历史报告仅从工作台隐藏，不删除发布包数据。
6. 任意选中 Word 都可在线编辑。历史 Word 第一次编辑时自动复制到独立 workspace，原文件不覆盖；默认在报告页内以接近整屏的高度打开 OnlyOffice，隐藏页脚并压缩顶栏，可以像标准 Word 一样直接修改并实时排版，同时保留右侧 AI 助手；选中文字或图片后，选区会自动同步到右侧并刷新引用。点击“保存并返回”（或在编辑器内 Ctrl+S）会生成新的 DOCX 版本，随后后台更新目录、重新渲染真实分页并做 QA；保存后仍保持同一 `report.id` 并继续选中。OnlyOffice 不可用时自动回退到页内“左侧真实分页预览 + 右侧文字编辑”的轻量编辑器。

## 处理链路与隔离

原始输入（排名 Excel、ESI 原始报告） → 已有处理层（SQLite、CSV、学科映射、已核实 ESI 序列） → 单学科任务（请求快照、来源决策、图表及数据） → Word 组装（现有模板、精简建议、适用的 ESI 章节） → 页面渲染与检查 → 浏览器审阅与下载。界面每次运行从已有处理层开始，不重复执行全量 Excel 入库。

`run_subject_agent.py` 通过 `pipeline_observer.py` 发出前四个阶段的事件，`subject_artifact_builders.py` 每完成一项素材就发出一次更新。普通脚本运行默认无观察者。`demo_worker.py` 在独立进程中接入观察者，`demo_stage_results.py` 从实际数据库、来源决策、完成的图表文件和 Word 读取预览；既有生成器、Word 组装器和 `audit_word_report.audit_docx` 继续负责生成及核查。检查未通过时任务显示错误并保留日志。Windows 状态文件读取允许共享删除，并对短暂占用做有界重试，保证高频刷新时仍原子替换完整 JSON。

每次任务位于 `outputs/web_demo_runs/<job_id>/`，包含请求快照、事件、图表、Word、QA 与运行日志。请求通过 `SUBJECT_REQUEST_PATH` 注入工作进程，不改写全局 `current_subject_request.json`。界面不接受任意脚本或文件路径，仅接受配置中已有学科代码。网页报告正文的外部叙述 API 默认关闭，读取项目数据和已有分析规则即可生成报告。逐图表 AI 解读与右侧统一问答共用 `web_demo_profile.json` 的 `chart_ai` 配置（默认开启入口、用户提问才调用）；真实调用需要环境变量 `DEEPSEEK_API_KEY`，未配置时界面会显示明确提示。`chart_ai` 的 provider/base_url/model/api_key_env 未单独填写时继承 `word_pipeline.narrative_llm`。

## ESI 范围

继续使用 `report_editorial_policy.json` 中已确认的 6 个对应关系：环境科学与工程、材料科学与工程、化学、计算机科学与技术、临床医学、药学。地球科学与社会科学总论从本轮生成和界面列表中排除。保留原始核实数据与历史文件，后续批量入口默认不生成这两个专题。

## 验证与录制

`scripts/check_demo_dashboard.py` 检查接口校验、六个 ESI 对应关系、两类专题过滤、抽查排除、下载内容、实际页面预览、图表导航、右侧 AI 上下文、OnlyOffice 选区桥接、无 Key 对话提示与手机宽度，结果在 `outputs/web_demo_validation/`。

服务启动后直接运行 `scripts/record_demo_operation.py`，会通过 Edge 浏览器真实点击按钮生成一份环境科学与工程报告，持续录制流程、页面预览、ESI 与建议、下载及随机抽查。显式配置在脚本顶部。录制使用 `E:/tools/playwright` 中的 FFmpeg；MP4 编码由已安装 OpenCV 完成。录制脚本会启动真实任务；意外退出后先查看任务状态，等待或继续观察当前任务，再决定下一次录制。

本轮交付产物在 `outputs/web_demo_delivery_v2/`，第一版保留在旧目录。`operation-demo.mp4` 按实际等待状态做连续变速，默认 15 倍速，可在 `web_demo_profile.json` 的 `video_idle_speed` 改为 30；鼠标移动、点击、翻页、节点结果查看均保留原速。指针有移动轨迹与点击扩散圆环，在报告弹窗中同样可见。录屏用帧内标记区分等待和操作，逐帧按原始顺序输出，不通过估算墙钟时间拼接片段；`video_frame_mapping.npz` 记录成片帧对应的原始帧。完整 MP4 与 WebM、六个节点结果截图、Word、操作时间线和验证清单同时保留。页面预览继续通过标准 Documents 链路生成。

录屏期间固定视口为1600×1000，截图只截取当前视口；整页长截图在另一个未录制的浏览器上下文中完成。录屏时使用整页截图会短暂改变浏览器视口，在视频中出现整体缩小及灰边，因此禁止混用。

`scripts/check_demo_recording.py` 验证弹窗中的鼠标显示与帧标记；`scripts/check_demo_state_io.py` 验证并发读写；`scripts/check_demo_video.py` 解码核对成片帧数，检查操作帧保留、帧顺序、六个节点回看、原始视频灰边和固定页眉的像素稳定性。`scripts/finalize_demo_delivery.py` 完成这些检查后再打包，包内包含 `video_continuity_check.json`，并校验 ZIP 内容可完整读取。

系统体检仍执行 `scripts/audit_agent_system_readiness.py`。本轮所有源文件保留本地未提交状态。

## 30 秒快速演示

`scripts/build_demo_video_30s.py` 从已通过连续性检查的完整录屏生成 30 秒版，配置集中在 `web_demo_profile.json` 的 `compact_video`。五段分别分配 3、8、5、10、4 秒，用于设置、生成、六个节点回看、Word 预览及下载、随机抽查。整个源时间轴连续变速，不删除中间片段；保留录制中的鼠标轨迹，并按真实点击事件的位置和时间加强圆环提示。输出在 `outputs/web_demo_delivery_30s/`，原版视频保留。脚本逐帧核对来源顺序、成片时长、尺寸及缩放灰边，验证记录与帧映射一起落盘。
