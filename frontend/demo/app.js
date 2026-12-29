'use strict';
const $ = id => document.getElementById(id);
const LEFT_SIDEBAR_KEY = 'word-tool-left-sidebar-collapsed';
const AI_SIDEBAR_KEY = 'word-tool-ai-sidebar-collapsed';
const SELECTED_REPORT_KEY = 'word-tool-selected-report';
const PERSONAL_KEY_STORAGE = 'word-tool-personal-api-key';
const AI_NOTICE_DISMISS_KEY = 'word-tool-ai-notice-dismissed';
const PAGE_META = {
  overview: {kicker: 'AGENT 工作台', title: '总览', description: '查看 Agent 状态、最近任务和各工作模块的入口。'},
  generate: {kicker: 'AGENT / RUN', title: '任务运行', description: '选择学科，启动任务并观察六个阶段的执行过程。'},
  charts: {kicker: 'AGENT / ARTIFACTS', title: '图表解析', description: '逐图查看真实数据与看点，并在右侧 AI 助手继续追问。'},
  reports: {kicker: 'AGENT / REPORTS', title: '报告审阅', description: '审阅完整分页、在线修改 Word，并选中文字交给右侧 AI 助手。'},
  subject: {kicker: 'SUBJECT / ISOLATED AGENT', title: '学科工作区', description: '在独立页面围绕单个学科提问、查看配置并进入报告工作区。'},
  settings: {kicker: 'AGENT / SETTINGS', title: '个人 Key', description: '配置只保存在当前浏览器的个人 DeepSeek Key。'},
};
let activePage = 'overview';
let activeSubjectCode = null;
let reportRequest = 0, pendingReportId = null;
const subjectRoutes = new Set(['subject', 'generate', 'charts', 'reports']);
function scopedJob() { return !activeSubjectCode || job?.subject?.code === activeSubjectCode ? job : null; }
function scopedReports() { return activeSubjectCode ? reportLibrary.filter(row => row.code === activeSubjectCode) : reportLibrary; }
function selectionKey(code = activeSubjectCode) { return code ? `${SELECTED_REPORT_KEY}:${code}` : SELECTED_REPORT_KEY; }
function savedReport(rows, code) {
  try { const id = localStorage.getItem(selectionKey(code)); return rows.find(row => row.id === id); }
  catch (error) { return null; }
}
let bootstrap, job = null, timer = null, current = null, reportLibrary = [], selectedReportId = null, activeWorkspaceId = null, viewed = null, viewMode = 'pages', pageIndex = 0;
let reportLibraryLoaded = false;
let generation = 0;
let followStage = true, selectedStage = null, resultKey = '', resultImageId = null;
let artifacts = [], selectedArtifactId = null, artifactListKey = '', lastArtifactCount = 0, artifactAiLoading = null;
let editorDoc = null, editorOriginal = new Map(), editorDirty = false, editorPages = [], editorPageIndex = 0, editorFinalizeToken = 0;
let officeEditor = null, officeSessionId = null, officePollToken = 0, officeScriptPromise = null;
let fallbackWordSelection = '', officePluginReady = false;
let aiContext = {chartId: null, chartLabel: '', wordKind: '', wordText: '', wordSource: '', wordAssetId: '', wordImageUrl: '', wordWidth: 0, wordHeight: 0, wordMatchedArtifactId: '', wordMatchedLabel: ''};
let lastOfficeSelectionKey = '', pendingOfficeSelectionKey = '', officeImageCache = new Map();
let lastAiStatus = {};

function getPersonalApiKey() {
  try { return (localStorage.getItem(PERSONAL_KEY_STORAGE) || '').trim(); } catch (error) { return ''; }
}
function setPersonalApiKey(value) {
  try {
    if (value) localStorage.setItem(PERSONAL_KEY_STORAGE, value);
    else localStorage.removeItem(PERSONAL_KEY_STORAGE);
  } catch (error) { /* storage may be unavailable */ }
}
async function api(path, body, options = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.personalKey) {
    const key = getPersonalApiKey();
    if (key) headers['X-User-API-Key'] = key;
  }
  const response = await fetch(path, body === undefined ? {headers} : {method: 'POST', headers, body: JSON.stringify(body)});
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 409 && data.job) { job = data.job; renderJob(); schedulePoll(); }
    throw new Error(data.error || '请求失败，请稍后重试。');
  }
  return data;
}
function notice(message) { $('notice').hidden = !message; $('notice').textContent = message || ''; }
function element(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; }
const OVERVIEW_CHAT_SUGGESTIONS = [
  '哪些学科已有报告？', '哪些学科包含 ESI 趋势？', '比较各学科的图表数量',
];
let sessionStorageError = false;
function storageWarning() {
  sessionStorageError = true;
  notice('浏览器存储不可用或空间不足，部分会话可能无法保存。');
}
let chatStorage;
try { chatStorage = window.localStorage; } catch { storageWarning(); }
const sessions = new ChatSessions(chatStorage, storageWarning);
function chatScope(kind) {
  if (kind === 'overview') return 'overview';
  if (kind === 'subject') return `subject:${activeSubjectCode}`;
  return current?.id ? `word:${current.id}` : `assistant:${activeSubjectCode || 'global'}`;
}
function chatInput(kind) { return $(kind === 'ai' ? 'ai-input' : `${kind}-chat-input`); }
function activeThread(kind) { return sessions.current(chatScope(kind)); }
function syncChatInput(kind, thread) {
  const input = chatInput(kind);
  if (input.dataset.thread === thread.id) return;
  input.dataset.thread = thread.id;
  input.value = thread.draft || '';
  if (kind === 'ai') updateAiInputHeight(); else updateCentralChatInputHeight(input);
}
function redrawChat(kind) {
  if (!bootstrap) return;
  if (kind === 'overview') renderOverviewChat();
  if (kind === 'subject' && activePage === 'subject') renderSubjectWorkspace();
  if (kind === 'ai') { renderAiMessages(); updateAiFormState(); }
}
let expiryTimer;
function scheduleExpiry() {
  clearTimeout(expiryTimer);
  expiryTimer = setTimeout(refreshSessions, sessions.nextCleanup());
}
function refreshSessions() {
  if (sessions.sync()) {
    if (activePage !== 'subject') $('subject-chat-messages').replaceChildren();
    for (const kind of ['overview', 'subject', 'ai']) redrawChat(kind);
    if ($('sessions').open) renderSessionList();
  }
  scheduleExpiry();
}
function beginChat(thread, message, pending) {
  sessions.begin(thread, message, pending);
  scheduleExpiry();
}
function finishChat(thread, kind) {
  sessions.finish(thread);
  if (thread.scope === chatScope(kind)) {
    redrawChat(kind);
    if ($('sessions').open && sessionKind === kind && !$('session-list').querySelector('form')) renderSessionList();
  }
  scheduleExpiry();
}
let sessionKind;
function chooseSession(kind, thread) {
  const changed = activeThread(kind) !== thread;
  sessions.select(chatScope(kind), thread);
  if ($('sessions').open) $('sessions').close();
  if (kind === 'ai' && changed) resetAiContext();
  redrawChat(kind);
  chatInput(kind).focus();
}
function renderSessionList() {
  const scope = chatScope(sessionKind), rows = sessions.list(scope), selected = sessions.current(scope);
  const list = $('session-list');
  const subject = subjectByCode(activeSubjectCode);
  $('session-scope').textContent = sessionKind === 'overview' ? '全学科问答' : sessionKind === 'subject' ? `${subject.name} · 学科问答`
    : current ? `${current.name} · ${reportBadgeLabel(current)}` : `${subject?.name || '工作台'} · AI 助手`;
  $('session-info').textContent = sessionStorageError ? '浏览器存储空间不足或不可用，部分会话可能无法保存。' : '仅保存在当前浏览器。最后一条消息超过 7 天后自动删除。';
  list.replaceChildren();
  if (!rows.length) {
    list.append(element('p', 'session-empty', '还没有会话，发送第一条消息后会自动保存。'));
    return;
  }
  for (const row of rows) {
    const entry = element('div', 'session-entry');
    const title = row.title || row.messages.find(m => m.role === 'user')?.content.slice(0,50) || '未命名会话';
    const main = element('button', 'session-main');
    const stamp = new Date(row.updated).toLocaleString('zh-CN', {month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit', hour12:false});
    const label = element('strong', '', title); label.title = title;
    main.append(label, element('span', '', `${stamp} · ${row.pending ? '回答中…' : row.messages.length + ' 条消息'}${row === selected ? ' · 当前会话' : ''}`));
    if (row === selected) main.setAttribute('aria-current', 'true');
    main.onclick = () => chooseSession(sessionKind, row);
    const rename = element('button', 'session-action', '改名');
    rename.onclick = () => {
      const form = element('form', 'session-rename');
      const input = element('input'); input.value = title; input.maxLength = 60; input.required = true;
      input.setAttribute('aria-label', '会话名称');
      const save = element('button', 'session-action', '保存');
      const cancel = element('button', 'session-action', '取消'); cancel.type = 'button'; cancel.onclick = renderSessionList;
      form.onsubmit = event => {
        event.preventDefault();
        if (!input.value.trim()) { input.focus(); return; }
        sessions.rename(row, input.value); renderSessionList();
      };
      form.append(input, save, cancel); entry.replaceChildren(form); input.select();
    };
    const remove = element('button', 'session-action session-remove', '删除');
    remove.onclick = () => {
      if (!window.confirm(`确定删除会话「${title}」？删除后无法恢复，Word 和图表将保留。`)) return;
      sessions.remove(row);
      if (row === selected) { if (sessionKind === 'ai') resetAiContext(); redrawChat(sessionKind); }
      renderSessionList(); scheduleExpiry();
    };
    entry.append(main, rename, remove); list.append(entry);
  }
}
function setupSessions() {
  for (const [kind, selector] of [['overview','.overview-chat-head'], ['subject','.subject-chat-head'], ['ai','.ai-side-header']]) {
    const controls = element('div', 'session-controls');
    const history = element('button', 'session-history', '会话'); history.type = 'button';
    history.setAttribute('aria-haspopup','dialog'); history.setAttribute('aria-controls','sessions');
    const start = element('button', 'session-start', '+'); start.type = 'button';
    start.title = '新建会话'; start.setAttribute('aria-label', '新建会话');
    history.onclick = () => {
      refreshSessions(); sessionKind = kind; renderSessionList(); $('sessions').showModal();
    };
    start.onclick = () => chooseSession(kind);
    controls.append(history, start);
    const header = document.querySelector(selector);
    if (kind === 'ai') $('ai-sidebar-collapse').before(controls); else header.append(controls);
    chatInput(kind).addEventListener('input', event => { activeThread(kind).draft = event.target.value; });
  }
  $('sessions').addEventListener('close', () => $('session-list').replaceChildren());
  $('session-close').onclick = () => $('sessions').close();
  $('session-new').onclick = () => chooseSession(sessionKind);
  window.addEventListener('pageshow', refreshSessions);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshSessions(); });
  window.addEventListener('storage', event => { if (!event.key || event.key.startsWith(ChatSessions.PREFIX)) refreshSessions(); });
  scheduleExpiry();
}
function subjectByCode(code) { return (bootstrap?.subjects || []).find(row => row.code === code) || null; }
function primaryReportForSubject(code) {
  const rows = reportLibrary.filter(row => row.code === code);
  if (current?.code === code && rows.some(row => row.id === current.id)) return current;
  return savedReport(rows, code) || rows.find(row => row.origin === 'current' && !row.edited) || rows.find(row => row.origin === 'current') || rows[0] || null;
}
function aiStatusText(status = {}) {
  const personal = !!getPersonalApiKey();
  if (personal) return `${status.model || 'DeepSeek'} · 已启用个人 Key`;
  if (status.configured) return `${status.model || 'DeepSeek'} · 共享试用`;
  return '模型未配置';
}
function syncChatModelNotes(status = lastAiStatus) {
  const text = status && Object.keys(status).length ? aiStatusText(status) : '正在检查模型配置…';
  ['ai-model-note', 'overview-chat-model-note', 'subject-chat-model-note'].forEach(id => { const note = $(id); if (note) note.textContent = text; });
}
function renderCentralChatMessages(box, conversation, emptyTitle, emptyBody) {
  if (!box) return;
  if (!conversation.messages.length) {
    const empty = element('div', 'central-chat-empty');
    empty.append(element('span', 'central-chat-empty-mark', '✦'), element('h3', '', emptyTitle), element('p', '', emptyBody));
    box.replaceChildren(empty); return;
  }
  box.replaceChildren(...conversation.messages.map(message => {
    const error = ['unavailable', 'error'].includes(message.status);
    const article = element('article', `ai-message ${message.role}${error ? ' ai-message-error' : ''}${message.status === 'pending' ? ' ai-typing' : ''}`);
    article.dataset.role = message.role; article.dataset.status = message.status || 'ready';
    article.append(element('span', 'ai-message-label', message.role === 'user' ? '你' : '学科助手'), element('div', 'ai-message-body', message.content || ''));
    if (message.meta) article.append(element('span', 'ai-message-meta', message.meta));
    if (message.warnings?.length) article.append(element('span', 'ai-message-meta', `数字校验提示：以下数字未在引用材料中找到对应项：${message.warnings.join('、')}`));
    return article;
  }));
  box.scrollTop = box.scrollHeight;
}
function renderChatSuggestions(box, suggestions, onPick, buttonClass = 'central-chat-suggestion') {
  if (!box) return;
  box.replaceChildren(...suggestions.map(text => {
    const button = element('button', buttonClass, text); button.type = 'button';
    button.disabled = activeThread(box.id === 'subject-suggestions' ? 'subject' : 'overview').pending;
    button.addEventListener('click', () => onPick(text)); return button;
  }));
}
function updateCentralChatInputHeight(input) {
  if (!input) return;
  input.style.height = 'auto'; input.style.height = `${Math.min(Math.max(input.scrollHeight, 54), 148)}px`;
}
function chatHistory(conversation) {
  return conversation.messages.filter(item => item.role === 'user' || item.status === 'ready').slice(-10).map(item => ({role: item.role, content: item.content}));
}
function settleAssistantResponse(pending, response, basis) {
  if (response.status === 'ready') {
    pending.status = 'ready'; pending.content = response.answer || '';
    pending.meta = `${response.model || 'AI'} · 依据：${basis}`;
    pending.warnings = response.grounding_warnings || [];
  } else {
    pending.status = response.status || 'error';
    pending.content = response.reason || 'AI 助手暂时无法回答。';
    pending.meta = pending.status === 'unavailable' ? '模型尚未配置，问题和上下文已保留。' : '本次回答未完成。';
  }
}
function allSubjectBasis(response) {
  const used = response.context_used || {};
  return `全学科目录（${used.scope_subject_count || 0} 个学科）与报告概况（${used.scope_report_count || 0} 份 Word）`;
}
function subjectBasis(response) {
  const used = response.context_used || {}, parts = ['学科配置'];
  if (used.has_report) parts.push('当前 Word 摘要');
  if (used.chart) parts.push('当前图表');
  if (used.has_word_selection) parts.push('Word 选区');
  return parts.join(' + ');
}
function renderOverviewChat() {
  const box = $('overview-chat-messages'); if (!box || !bootstrap) return;
  const overviewChat = activeThread('overview');
  syncChatInput('overview', overviewChat);
  const withReports = new Set(reportLibrary.map(row => row.code)).size;
  $('overview-chat-meta').textContent = `已覆盖 ${withReports} 个学科的报告`;
  box.hidden = !overviewChat.messages.length;
  if (box.hidden) box.replaceChildren(); else renderCentralChatMessages(box, overviewChat);
  renderChatSuggestions($('overview-chat-suggestions'), OVERVIEW_CHAT_SUGGESTIONS, sendOverviewChatMessage);
  $('overview-chat-send').disabled = overviewChat.pending;
  $('overview-chat-send').textContent = overviewChat.pending ? '思考中…' : '发送';
  syncChatModelNotes();
}
async function sendOverviewChatMessage(messageOverride) {
  refreshSessions();
  const overviewChat = activeThread('overview');
  if (overviewChat.pending) return;
  const input = $('overview-chat-input');
  const message = String(messageOverride === undefined ? input.value : messageOverride).trim();
  if (!message) { input.focus(); return; }
  const history = chatHistory(overviewChat);
  if (messageOverride === undefined) { input.value = ''; updateCentralChatInputHeight(input); }
  overviewChat.draft = input.value;
  const pending = {role: 'assistant', content: '正在汇总全部学科目录与报告概况', status: 'pending'};
  beginChat(overviewChat, message, pending); renderOverviewChat();
  try {
    const response = await api('/api/ai/chat', {message, history, context: {page: 'overview', scope: 'all_subjects'}}, {personalKey: true});
    settleAssistantResponse(pending, response, allSubjectBasis(response));
  } catch (error) {
    pending.status = 'error'; pending.content = `AI 助手请求失败：${error.message}`; pending.meta = '请稍后重试，或检查服务状态。';
  } finally {
    finishChat(overviewChat, 'overview');
  }
}
function showSubjectTools(open) {
  $('subject-tools').setAttribute('aria-expanded', String(open));
  $('subject-tools').textContent = open ? '返回对话' : '资料与推荐问题';
  document.querySelector('.subject-page').classList.toggle('tools-open', open);
}
function subjectSuggestions(primary, hasEsi) {
  if (!primary) return ['有哪些可用数据？', '生成报告需要哪些材料？', '应该关注哪些排名口径？', '列出学科分析的关注点'];
  return ['总结这份报告的核心结论', '有哪些关键数字值得关注？', '哪些统计口径需要核实？',
    hasEsi ? '分析本学科的 ESI 发展趋势' : '重新生成报告前需要检查什么？'];
}
function renderSubjectWorkspace() {
  const page = document.querySelector('.subject-page'); if (!page || !bootstrap) return;
  const subject = subjectByCode(activeSubjectCode);
  if (!subject) return;
  const reports = reportLibrary.filter(row => row.code === subject.code);
  const primary = primaryReportForSubject(subject.code);
  const hasEsi = (bootstrap.esi_subject_codes || []).includes(subject.code) || reports.some(row => row.has_esi);
  document.title = `${subject.name} · 学科工作区 · 学科报告 Agent`;
  syncChatInput('subject', activeThread('subject'));
  const switcher = $('subject-switch-select');
  if (switcher.options.length !== bootstrap.subjects.length) switcher.replaceChildren(...bootstrap.subjects.map(row => { const option = element('option', '', `${row.name} (${row.code})`); option.value = row.code; return option; }));
  switcher.value = subject.code;
  $('subject-info-code').textContent = subject.code;
  $('subject-info-college').textContent = subject.college || bootstrap.university;
  $('subject-info-esi').textContent = hasEsi ? '含 ESI 发展趋势' : '未纳入 ESI 趋势';
  $('subject-info-esi').className = hasEsi ? 'subject-info-positive' : '';
  $('subject-chat-badge').textContent = `${reports.length} 份`;
  $('subject-chat-scope').textContent = `仅限当前学科 · ${subject.code}`;
  $('subject-report-title').textContent = primary?.name || '暂未生成报告';
  $('subject-report-meta').textContent = primary
    ? `${primary.page_count || 0} 页 · ${primary.chart_count || 0} 张分析图 · ${(primary.sources || []).join(' / ') || '无榜单信息'}`
    : '生成后可查看 Word 和分析图表。';
  $('subject-generate-open').textContent = primary ? '重新生成报告' : '生成报告';
  $('subject-word-open').disabled = !primary;
  $('subject-charts-open').disabled = !primary;
  $('subject-chat-input').placeholder = `向${subject.name}学科助手提问…`;
  const conversation = activeThread('subject');
  renderCentralChatMessages($('subject-chat-messages'), conversation, `关于${subject.name}，你想了解什么？`,
    primary ? '可以询问排名变化、关键数据，或选择推荐问题开始对话。' : '可以先了解学科信息，或准备生成报告所需的材料。');
  renderChatSuggestions($('subject-suggestions'), subjectSuggestions(primary, hasEsi), text => {
    showSubjectTools(false);
    sendSubjectChatMessage(text);
  }, 'subject-suggestion');
  $('subject-chat-send').disabled = conversation.pending;
  $('subject-chat-send').textContent = conversation.pending ? '思考中…' : '发送';
  syncChatModelNotes();
}
async function sendSubjectChatMessage(messageOverride) {
  const subject = subjectByCode(activeSubjectCode); if (!subject) return;
  refreshSessions();
  const conversation = activeThread('subject'); if (conversation.pending) return;
  const input = $('subject-chat-input');
  const message = String(messageOverride === undefined ? input.value : messageOverride).trim();
  if (!message) { input.focus(); return; }
  const history = chatHistory(conversation);
  if (messageOverride === undefined) { input.value = ''; updateCentralChatInputHeight(input); }
  conversation.draft = input.value;
  const pending = {role: 'assistant', content: `正在阅读${subject.name}的配置与报告资料`, status: 'pending'};
  beginChat(conversation, message, pending); renderSubjectWorkspace();
  const report = primaryReportForSubject(subject.code);
  const context = {page: 'subject', scope: 'subject', subject_code: subject.code, job_id: report?.workspace_job_id || '', report_id: report?.id || ''};
  try {
    const response = await api('/api/ai/chat', {message, history, context}, {personalKey: true});
    settleAssistantResponse(pending, response, subjectBasis(response));
  } catch (error) {
    pending.status = 'error'; pending.content = `AI 助手请求失败：${error.message}`; pending.meta = '请稍后重试，或检查服务状态。';
  } finally {
    finishChat(conversation, 'subject');
  }
}
function updateAiScope() {
  const scope = $('ai-scope'); if (!scope) return;
  const job = scopedJob();
  const report = current || (!activeSubjectCode && job?.report);
  if (report) scope.textContent = `当前 Word：${report.name || report.code}`;
  else if (activeSubjectCode) scope.textContent = `当前学科：${subjectByCode(activeSubjectCode).name}`;
  else if (job?.subject?.name) scope.textContent = `当前任务：${job.subject.name}`;
  else scope.textContent = '当前未选择报告，默认基于工作台上下文。';
  scope.title = scope.textContent;
}
function resetAiContext() {
  aiContext = {chartId: null, chartLabel: '', wordKind: '', wordText: '', wordSource: '', wordAssetId: '', wordImageUrl: '', wordWidth: 0, wordHeight: 0, wordMatchedArtifactId: '', wordMatchedLabel: ''};
  lastOfficeSelectionKey = ''; pendingOfficeSelectionKey = ''; officeImageCache = new Map();
  fallbackWordSelection = '';
  renderAiContext();
}
function setAiChartContext(item) {
  if (!item || item.status !== 'generated') return;
  const label = item.label || item.id || '当前图表';
  if (aiContext.chartId === item.id && aiContext.chartLabel === label) return;
  aiContext.chartId = item.id;
  aiContext.chartLabel = label;
  renderAiContext();
}
function setAiWordContext(text, source) {
  const cleaned = String(text || '').trim();
  if (!cleaned) return false;
  aiContext.wordKind = 'text';
  aiContext.wordText = cleaned;
  aiContext.wordSource = source || 'Word';
  aiContext.wordAssetId = ''; aiContext.wordImageUrl = ''; aiContext.wordWidth = 0; aiContext.wordHeight = 0;
  aiContext.wordMatchedArtifactId = ''; aiContext.wordMatchedLabel = '';
  renderAiContext();
  return true;
}
function clearWordAiContext() {
  aiContext.wordKind = ''; aiContext.wordText = ''; aiContext.wordSource = '';
  aiContext.wordAssetId = ''; aiContext.wordImageUrl = ''; aiContext.wordWidth = 0; aiContext.wordHeight = 0;
  aiContext.wordMatchedArtifactId = ''; aiContext.wordMatchedLabel = '';
}
function hasWordAiContext() {
  return aiContext.wordKind === 'image' ? !!aiContext.wordAssetId : !!aiContext.wordText;
}
function setAiWordImageContext(metadata, source) {
  if (!metadata || !metadata.asset_id) return false;
  const matched = metadata.matched_artifact || {};
  clearWordAiContext();
  aiContext.wordKind = 'image';
  aiContext.wordSource = source || 'OnlyOffice';
  aiContext.wordAssetId = metadata.asset_id;
  aiContext.wordImageUrl = metadata.url || `/api/jobs/${activeWorkspaceId || ''}/word-selections/${metadata.asset_id}`;
  aiContext.wordWidth = Number(metadata.width || 0) || 0;
  aiContext.wordHeight = Number(metadata.height || 0) || 0;
  aiContext.wordMatchedArtifactId = matched.id || '';
  aiContext.wordMatchedLabel = matched.label || '';
  renderAiContext();
  return true;
}
function aiContextChip(kind, label, preview, options = {}) {
  const chip = element('div', 'ai-context-chip'); chip.dataset.kind = kind;
  if (options.wordType) chip.dataset.wordType = options.wordType;
  const mark = element('span', 'ai-context-chip-mark', kind === 'chart' || options.wordType === 'image' ? '图' : '选');
  const copy = element('span', 'ai-context-chip-copy', label); copy.title = preview || label;
  copy.setAttribute('role', 'button'); copy.tabIndex = 0;
  copy.title = `${preview || label} · 点击回到来源`;
  const openSource = () => {
    if (kind === 'chart') {
      if (aiContext.chartId) { selectedArtifactId = aiContext.chartId; artifactListKey = ''; }
      go('charts'); renderArtifacts(); closeAiSidebar(); return;
    }
    returnToWordSource().catch(error => notice(error.message));
  };
  copy.addEventListener('click', openSource);
  copy.addEventListener('keydown', event => {if (event.key === 'Enter' || event.key === ' ') {event.preventDefault(); openSource();}});
  const remove = element('button', '', '×'); remove.type = 'button'; remove.setAttribute('aria-label', `移除${kind === 'chart' ? '图表' : 'Word 选区'}上下文`);
  remove.addEventListener('click', () => {
    if (kind === 'chart') { aiContext.chartId = null; aiContext.chartLabel = ''; }
    else { clearWordAiContext(); }
    renderAiContext();
  });
  if (options.imageUrl) {
    const thumb = element('img', 'ai-context-chip-thumb'); thumb.src = options.imageUrl; thumb.alt = '';
    chip.append(thumb, copy, remove);
  } else chip.append(mark, copy, remove);
  return chip;
}
function updateAiWordAction() {
  const button = $('ai-word-open'), status = $('ai-word-sync-status'); if (!button || !status) return;
  const officeOpen = !$('office-workspace').hidden, fallbackOpen = !$('editor-dialog').hidden;
  const editorOpen = officeOpen || fallbackOpen;
  button.hidden = editorOpen; status.hidden = !editorOpen;
}
function renderAiContext() {
  const box = $('ai-context-chips'); if (!box) return;
  const chips = [];
  if (aiContext.chartId) chips.push(aiContextChip('chart', `图表 · ${aiContext.chartLabel}`, aiContext.chartLabel));
  if (aiContext.wordKind === 'image' && aiContext.wordAssetId) {
    const size = aiContext.wordWidth && aiContext.wordHeight ? `${aiContext.wordWidth}×${aiContext.wordHeight}` : '图片';
    const label = aiContext.wordMatchedLabel ? `Word 图片 · ${aiContext.wordMatchedLabel}` : `Word 图片 · ${size}`;
    chips.push(aiContextChip('word', label, `${label} · 点击回到 Word`, {wordType: 'image', imageUrl: aiContext.wordImageUrl}));
  } else if (aiContext.wordText) {
    const preview = aiContext.wordText.replace(/\s+/g, ' ');
    chips.push(aiContextChip('word', `${aiContext.wordSource || 'Word'} 选区 · ${preview.slice(0, 34)}${preview.length > 34 ? '…' : ''}`, preview, {wordType: 'text'}));
  }
  if (!chips.length) chips.push(element('span', 'ai-context-empty', '选中图表、Word 文字或图片即可引用。'));
  updateAiWordAction();
  box.replaceChildren(...chips);
  renderAiSuggestions();
}
function renderAiSuggestions() {
  const box = $('ai-suggestions'); if (!box) return;
  let suggestions;
  if (aiContext.wordKind === 'image' && aiContext.chartId) suggestions = ['结合图表解释这张 Word 图片', '图片和图表是否一致', '指出需要核实的数字'];
  else if (aiContext.wordKind === 'image') suggestions = ['解释这张 Word 图片', '它对应报告里的哪张图', '提取图中的关键数字'];
  else if (aiContext.chartId && hasWordAiContext()) suggestions = ['结合图表解释这段文字', '图表和这段文字是否一致', '指出需要核实的数字'];
  else if (aiContext.chartId) suggestions = ['这张图的核心结论是什么', '有哪些关键数字', '这个口径有什么局限'];
  else if (hasWordAiContext()) suggestions = ['解释这段文字的意思', '这段表述有什么问题', '帮我改得更简洁'];
  else if (activeSubjectCode && !current) suggestions = subjectSuggestions(null, false);
  else suggestions = current ? [`总结《${current.name}》的核心结论`, '有哪些关键数字？', '列出三点摘要'] : ['这份报告的核心结论是什么', '有哪些关键数字值得关注', '列出三点摘要'];
  box.replaceChildren(...suggestions.map(text => {
    const button = element('button', 'ai-suggestion', text); button.type = 'button';
    button.addEventListener('click', () => sendAiMessage(text)); return button;
  }));
}
function renderAiMessages() {
  const thread = activeThread('ai'), aiMessages = thread.messages;
  syncChatInput('ai', thread);
  const box = $('ai-messages'); if (!box) return;
  if (!aiMessages.length) {
    const empty = element('div', 'ai-empty');
    const subject = subjectByCode(activeSubjectCode);
    empty.append(element('span', 'ai-empty-mark', '✦'), element('h3', '', subject ? `向${subject.name}学科助手提问` : '围绕当前报告提问'),
      element('p', '', subject && !current ? '可以先了解学科信息和生成报告所需的材料。' : '我可以解读图表、核对数据或润色选中的文字。'));
    box.replaceChildren(empty); return;
  }
  box.replaceChildren(...aiMessages.map(message => {
    const error = ['unavailable', 'error'].includes(message.status);
    const article = element('article', `ai-message ${message.role}${error ? ' ai-message-error' : ''}${message.status === 'pending' ? ' ai-typing' : ''}`);
    article.dataset.role = message.role; article.dataset.status = message.status || 'ready';
    article.append(element('span', 'ai-message-label', message.role === 'user' ? '你' : 'AI 助手'),
      element('div', 'ai-message-body', message.content || ''));
    if (message.meta) article.append(element('span', 'ai-message-meta', message.meta));
    if (message.warnings?.length) article.append(element('span', 'ai-message-meta', `数字校验提示：以下数字未在引用材料中找到对应项：${message.warnings.join('、')}`));
    return article;
  }));
  box.scrollTop = box.scrollHeight;
}
function updateAiFormState() {
  const aiPending = activeThread('ai').pending;
  $('ai-send').disabled = aiPending || !!pendingReportId;
  $('ai-send').textContent = aiPending ? '回答中…' : '发送';
}
function updateAiInputHeight() {
  const input = $('ai-input'); input.style.height = 'auto'; input.style.height = `${Math.min(Math.max(input.scrollHeight, 58), 150)}px`;
}
function openAiSidebar() {
  if (!window.matchMedia('(max-width: 1120px)').matches) { setAiSidebarCollapsed(false); return; }
  $('ai-sidebar').classList.add('open');
  $('ai-sidebar-backdrop').hidden = false;
  $('ai-sidebar-toggle').setAttribute('aria-expanded', 'true');
}
function closeAiSidebar() {
  $('ai-sidebar').classList.remove('open');
  $('ai-sidebar-backdrop').hidden = true;
  $('ai-sidebar-toggle').setAttribute('aria-expanded', 'false');
}
function focusAiInput() {
  openAiSidebar();
  setTimeout(() => $('ai-input').focus(), 60);
}
function normalizeOfficeSelection(value) {
  if (typeof value === 'string') {
    const text = value.trim();
    return text ? {kind: 'text', selectionType: 'text', text: text, image: null} : {kind: 'none', selectionType: 'none', text: '', image: null};
  }
  if (!value || typeof value !== 'object') return {kind: 'none', selectionType: 'none', text: '', image: null};
  const image = value.image && typeof value.image === 'object' ? value.image : null;
  const src = image && typeof image.src === 'string' ? image.src : '';
  if ((value.kind === 'image' || value.selectionType === 'drawing' || src) && src) {
    return {kind: 'image', selectionType: 'drawing', text: '', image: {src: src, width: Number(image.width || 0) || 0, height: Number(image.height || 0) || 0}};
  }
  const text = String(value.text || '').trim();
  if (text) return {kind: 'text', selectionType: String(value.selectionType || 'text'), text: text, image: null};
  return {kind: 'none', selectionType: String(value.selectionType || 'none'), text: '', image: null};
}
function simpleTextHash(value) {
  let hash = 2166136261;
  const text = String(value || '');
  for (let index = 0; index < text.length; index += 1) { hash ^= text.charCodeAt(index); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(16);
}
function officeSelectionKey(selection) {
  if (!selection || selection.kind === 'none') return '';
  if (selection.kind === 'image' && selection.image?.src) return `img:${simpleTextHash(selection.image.src)}:${selection.image.width}x${selection.image.height}`;
  if (selection.kind === 'text' && selection.text) return `txt:${simpleTextHash(selection.text)}:${selection.text.length}`;
  return '';
}
async function uploadOfficeSelectionImage(image) {
  if (!activeWorkspaceId || !current?.id || !image?.src) return null;
  const cache = officeImageCache;
  const cacheKey = simpleTextHash(image.src);
  if (officeImageCache.has(cacheKey)) return officeImageCache.get(cacheKey);
  try {
    const metadata = await api(`/api/jobs/${activeWorkspaceId}/report/word-selection-image`, {src: image.src, width: image.width, height: image.height});
    if (cache !== officeImageCache) return null;
    officeImageCache.set(cacheKey, metadata);
    return metadata;
  } catch (error) {
    notice(`Word 图片引用失败：${error.message}`);
    return null;
  }
}
async function applyOfficeSelection(value) {
  const selection = normalizeOfficeSelection(value);
  if (selection.kind === 'none') return false;
  const key = officeSelectionKey(selection);
  if (!key || key === lastOfficeSelectionKey || key === pendingOfficeSelectionKey) return false;
  pendingOfficeSelectionKey = key;
  try {
    if (selection.kind === 'image') {
      const metadata = await uploadOfficeSelectionImage(selection.image);
      if (!metadata) return false;
      setAiWordImageContext(metadata, 'OnlyOffice');
    } else if (!setAiWordContext(selection.text, 'OnlyOffice')) return false;
    lastOfficeSelectionKey = key;
    renderAiContext(); updateAiWordAction(); notice('');
    return true;
  } finally {
    if (pendingOfficeSelectionKey === key) pendingOfficeSelectionKey = '';
  }
}
function handleOfficeBridgePayload(raw) {
  let payload = raw;
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch (error) { return null; } }
    if (payload && (payload.command || payload.type === 'onlyoffice-ai-selection')) break;
    if (payload && payload.data) { payload = payload.data; continue; }
    return null;
  }
  if (!payload || !payload.command) return null;
  if (payload.command === 'aiPluginReady') { officePluginReady = true; return payload; }
  if (payload.command !== 'aiSelection' || $('office-workspace').hidden) return payload;
  const data = payload.data && typeof payload.data === 'object' ? payload.data : payload;
  const selection = normalizeOfficeSelection(data);
  if (selection.kind !== 'none') applyOfficeSelection(selection).catch(error => notice(`Word 选区同步失败：${error.message}`));
  return payload;
}
function captureFallbackWordSelection() {
  let selected = '';
  const active = document.activeElement;
  if (active && active.matches && active.matches('#editor-blocks textarea.doc-text')) {
    const start = active.selectionStart ?? 0, end = active.selectionEnd ?? 0;
    if (end > start) selected = active.value.slice(start, end).trim();
  } else {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && $('editor-blocks').contains(selection.anchorNode)) selected = selection.toString().trim();
  }
  if (selected) fallbackWordSelection = selected;
  if (selected && !$('editor-dialog').hidden && (selected !== aiContext.wordText || aiContext.wordKind !== 'text')) {
    setAiWordContext(selected, 'Word');
    notice('');
  }
  return fallbackWordSelection;
}
async function openWordEditorFromSidebar() {
  closeAiSidebar();
  if ((officeEditor && !$('office-workspace').hidden) || !$('editor-dialog').hidden) { go('reports'); return; }
  go('reports');
  if (!current?.id) {
    const rows = scopedReports();
    const fallback = rows.find(row => row.id === selectedReportId) || rows[0];
    if (fallback) await selectReport(fallback.id);
  }
  if (!current?.id) {
    notice('请先选择一个 Word 对象，或在“任务运行”生成一份新报告。'); return;
  }
  notice('正在打开 Word 编辑器…');
  await openOnlyOfficeEditor();
  if (!$('office-workspace').hidden || !$('editor-dialog').hidden) notice('');
  else notice('Word 编辑器未能打开，请稍后重试。');
}
async function returnToWordSource() { await openWordEditorFromSidebar(); }
async function sendAiMessage(messageOverride) {
  refreshSessions();
  const thread = activeThread('ai');
  if (thread.pending || pendingReportId) return;
  const input = $('ai-input');
  const message = String(messageOverride === undefined ? input.value : messageOverride).trim();
  if (!message) { input.focus(); return; }
  const history = chatHistory(thread);
  input.value = ''; thread.draft = ''; updateAiInputHeight();
  const pending = {role: 'assistant', content: '正在阅读当前报告与引用材料', status: 'pending'};
  beginChat(thread, message, pending); updateAiFormState(); renderAiMessages();
  const context = {
    page: activePage,
    ...(activeSubjectCode ? {scope: 'subject', subject_code: activeSubjectCode} : {}),
    job_id: activeWorkspaceId || current?.workspace_job_id || '',
    report_id: current?.id || (!activeSubjectCode && job?.report?.id) || '',
    artifact_id: aiContext.chartId || '',
    word_selection: aiContext.wordKind === 'text' ? (aiContext.wordText || '') : '',
    word_image: aiContext.wordKind === 'image' && aiContext.wordAssetId ? {asset_id: aiContext.wordAssetId} : null,
  };
  try {
    const response = await api('/api/ai/chat', {message, history, context}, {personalKey: true});
    if (response.status === 'ready') {
      pending.status = 'ready'; pending.content = response.answer || '';
      const used = response.context_used || {}, sources = [];
      if (used.has_report) sources.push('报告摘要');
      if (used.chart) sources.push('当前图表');
      if (used.has_word_selection) sources.push('Word 选区');
      if (used.word_image) sources.push(used.word_image_match ? `Word 图片（${used.word_image_match}）` : 'Word 图片');
      pending.meta = `${response.model || 'AI'} · 依据：${sources.length ? sources.join(' + ') : '当前上下文'}`;
      pending.warnings = response.grounding_warnings || [];
    } else {
      pending.status = response.status || 'error';
      pending.content = response.reason || 'AI 助手暂时无法回答。';
      pending.meta = pending.status === 'unavailable' ? '模型尚未配置，问题和上下文已保留。' : '本次回答未完成。';
    }
  } catch (error) {
    pending.status = 'error'; pending.content = `AI 助手请求失败：${error.message}`; pending.meta = '请稍后重试，或检查本机服务状态。';
  } finally {
    finishChat(thread, 'ai');
  }
}
function renderPersonalKeyPage(status = {}) {
  const hasPersonal = !!getPersonalApiKey();
  const badge = $('personal-key-state'), input = $('personal-key-input'), clearButton = $('clear-personal-key');
  if (badge) {
    badge.textContent = hasPersonal ? '个人 Key 已启用' : (status.configured ? '共享试用 Key' : '未配置 Key');
    badge.className = `badge ${hasPersonal ? 'success' : status.configured ? 'running' : 'error'}`;
  }
  if (input) input.placeholder = hasPersonal ? '已保存个人 Key；输入新 Key 可替换' : 'sk-...';
  if (clearButton) clearButton.disabled = !hasPersonal;
}
function applyAiKeyUi(status) {
  const personal = !!getPersonalApiKey();
  syncChatModelNotes(status);
  const keyNotice = $('ai-key-notice'), textNode = $('ai-key-notice-text');
  if (!keyNotice) return;
  const serverNotice = String(status.notice || '').trim();
  keyNotice.dataset.serverNotice = serverNotice;
  let dismissed = ''; try { dismissed = localStorage.getItem(AI_NOTICE_DISMISS_KEY) || ''; } catch (error) { dismissed = ''; }
  if (textNode) textNode.textContent = serverNotice;
  keyNotice.hidden = personal || !serverNotice || dismissed === serverNotice;
  renderPersonalKeyPage(status);
}
async function initializeAi() {
  renderAiContext(); renderAiMessages(); updateAiFormState(); updateAiInputHeight(); renderPersonalKeyPage();
  try {
    const status = await api('/api/ai/status');
    lastAiStatus = status;
    applyAiKeyUi(status);
  } catch (error) { $('ai-model-note').textContent = '模型状态读取失败'; }
}
function busy() { return job && ['pending', 'running'].includes(job.status); }
function setAiSidebarCollapsed(collapsed, persist = true) {
  const shell = document.querySelector('.app-shell'); if (!shell) return;
  shell.classList.toggle('ai-collapsed', !!collapsed);
  $('ai-sidebar-collapse').setAttribute('aria-expanded', String(!collapsed));
  $('ai-sidebar-toggle').setAttribute('aria-expanded', window.matchMedia('(max-width: 1120px)').matches ? 'false' : String(!collapsed));
  if (persist) { try { localStorage.setItem(AI_SIDEBAR_KEY, collapsed ? '1' : '0'); } catch (error) { /* storage may be unavailable */ } }
}
function restoreAiSidebarState() {
  let collapsed = false;
  try { collapsed = localStorage.getItem(AI_SIDEBAR_KEY) === '1'; } catch (error) { collapsed = false; }
  setAiSidebarCollapsed(collapsed, false);
}
function setLeftSidebarCollapsed(collapsed, persist = true) {
  const shell = document.querySelector('.app-shell'); if (!shell) return;
  shell.classList.toggle('left-collapsed', !!collapsed);
  $('sidebar-collapse').setAttribute('aria-expanded', String(!collapsed));
  $('sidebar-expand').setAttribute('aria-expanded', String(!collapsed));
  if (persist) { try { localStorage.setItem(LEFT_SIDEBAR_KEY, collapsed ? '1' : '0'); } catch (error) { /* storage may be unavailable */ } }
}
function restoreLeftSidebarState() {
  let collapsed = false;
  try { collapsed = localStorage.getItem(LEFT_SIDEBAR_KEY) === '1'; } catch (error) { collapsed = false; }
  setLeftSidebarCollapsed(collapsed, false);
}
function parseAppPath() {
  const parts = location.pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  const first = parts[0] || 'overview';
  if (first === 'subject') {
    let code = '';
    try { code = decodeURIComponent(parts[1] || ''); } catch (error) { code = ''; }
    return {route: 'subject', subjectCode: code};
  }
  const route = PAGE_META[first] ? first : 'overview';
  return {route, subjectCode: subjectRoutes.has(route) ? new URLSearchParams(location.search).get('subject') : null};
}
function routePath(route) {
  if (route === 'subject') return `/subject/${encodeURIComponent(activeSubjectCode)}`;
  return `/${route}` + (activeSubjectCode && subjectRoutes.has(route) ? `?subject=${encodeURIComponent(activeSubjectCode)}` : '');
}
async function restoreReportSelection() {
  const preferred = activeSubjectCode ? primaryReportForSubject(activeSubjectCode) :
    savedReport(reportLibrary, null) || reportLibrary.find(row => row.id === job?.report?.id)
      || reportLibrary.find(row => row.code === bootstrap.default_subject_code) || reportLibrary[0];
  if (preferred) return selectReport(preferred.id);
  renderEmptyReportState();
  renderArtifacts();
}
function changeSubjectScope(code) {
  activeSubjectCode = code;
  pendingReportId = null;
  ++reportRequest; ++generation; ++officePollToken; ++editorFinalizeToken;
  if ($('viewer').open) $('viewer').close();
  if (officeEditor) destroyOnlyOfficeEditor();
  showReportWorkspace('review'); editorDoc = null; editorDirty = false;
  notice('');
  $('word-search').placeholder = code ? '搜索报告版本或榜单' : '搜索学科名称或学科代码';
  $('subject').value = code || job?.subject?.code || bootstrap.default_subject_code;
  updateSubject();
  $('word-search').value = '';
  selectedArtifactId = null; artifactListKey = ''; lastArtifactCount = 0; artifactAiLoading = null;
  followStage = true; selectedStage = null; resultKey = ''; resultImageId = null;
  renderEmptyReportState(); renderReportLibrary(); renderJob();
  if (reportLibraryLoaded) restoreReportSelection().catch(error => notice(error.message));
}
function updateRouteUi(route, push = false, replace = false, subjectCode = activeSubjectCode) {
  if (!PAGE_META[route]) route = 'overview';
  const code = subjectRoutes.has(route) ? subjectCode || null : null;
  const selectedSubject = subjectByCode(code);
  if ((code || route === 'subject') && !selectedSubject) {
    updateRouteUi('overview', false, true, null);
    notice('未找到这个学科，已返回总览。'); return;
  }
  if (code !== activeSubjectCode && (officeEditor || editorDirty) && !window.confirm('切换学科将关闭编辑器，未保存的编辑可能丢失。确定继续吗？')) {
    if (!push) history.pushState({}, '', routePath(activePage));
    $('subject').value = activeSubjectCode || job?.subject?.code || bootstrap.default_subject_code;
    $('subject-switch-select').value = activeSubjectCode || ''; return;
  }
  if ($('sessions').open) $('sessions').close();
  activePage = route;
  if (code !== activeSubjectCode) changeSubjectScope(code);
  const meta = PAGE_META[route];
  document.title = `${selectedSubject ? selectedSubject.name + ' · ' : ''}${meta.title} · 学科报告 Agent`;
  const shell = document.querySelector('.app-shell');
  shell.dataset.page = route;
  shell.classList.toggle('subject-scoped', !!code);
  $('subject-bar').hidden = !code;
  if (code) {
    $('subject-switch-select').value = code;
    document.querySelectorAll('.subject-nav a').forEach(link => {
      link.href = routePath(link.dataset.route);
      if (link.dataset.route === route) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  }
  if ($('ai-sidebar').classList.contains('open')) closeAiSidebar();
  showSubjectTools(false);
  const noticeTarget = route === 'subject' || route === 'overview' ? $(`${route}-chat-form`) : $('ai-messages');
  noticeTarget.before($('ai-key-notice'));

  document.querySelectorAll('.app-page').forEach(page => { page.hidden = page.dataset.page !== route; });
  document.querySelectorAll('.nav-item').forEach(item => { const active = item.dataset.route === route; item.classList.toggle('active', active); if (active) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current'); });
  const path = routePath(route);
  if (push) { if (location.pathname + location.search !== path) history.pushState({route, subjectCode: activeSubjectCode || ''}, '', path); }
  else if (replace) { if (location.pathname + location.search !== path) history.replaceState({route, subjectCode: activeSubjectCode || ''}, '', path); }
  if (route === 'generate') renderStageResult();
  if (route === 'charts') renderArtifacts();
  if (route === 'reports') { updateEditButton(); revealSelectedReport(); }
  if (route === 'subject') { closeAiSidebar(); renderSubjectWorkspace(); }
  window.scrollTo(0, 0);
}
function go(route) { updateRouteUi(route, true); }
function openSubject(code) {
  const selected = subjectByCode(code);
  if (!selected) { notice('未找到这个学科。'); return false; }
  updateRouteUi('subject', true, false, selected.code);
  return true;
}
function jobStatusText(status) { return ({pending: '等待中', running: '执行中', success: '已完成', error: '需处理'}[status] || '待命'); }
function renderOverview() {
  if (!bootstrap || !$('overview-subject-count')) return;
  $('overview-subject-count').textContent = bootstrap.subjects.length;
  $('report-count').textContent = reportLibraryLoaded ? reportLibrary.length : bootstrap.report_count;
  $('overview-sample-count').textContent = bootstrap.sample_pool_count;
  const latest = job || bootstrap.latest_job;
  const status = latest?.status || 'idle';
  const working = ['pending', 'running'].includes(status);
  const artifactList = Array.isArray(latest?.artifacts) ? latest.artifacts : [];
  const generatedCount = artifactList.filter(item => item.status === 'generated').length;
  $('sidebar-agent-status').textContent = working ? `正在执行 · ${generatedCount} 个节点` : status === 'success' ? '最近任务已完成' : status === 'error' ? '最近任务需处理' : '待命';
  $('overview-chart-count').textContent = generatedCount;
  const badge = $('overview-latest-badge');
  badge.textContent = jobStatusText(status); badge.className = `badge ${status}`;
  $('overview-latest-subject').textContent = latest ? `${latest.subject.name}（${latest.subject.code}）` : '还没有生成任务';
  document.querySelector('.recent-actions').hidden = !latest?.report?.id || !reportLibrary.some(row => row.id === latest.report.id);
  renderOverviewChat();
}
function currentLabel() {
  if (!current) return;
  const isThisJob = job?.status === 'success' && job.report?.id === current.id;
  const usingWorkspace = !isThisJob && !!activeWorkspaceId;
  $('current-label').textContent = current.edited ? '已编辑 Word' : current.origin === 'current' ? (isThisJob ? '本次生成' : '已生成 Word') : '历史 Word';
  $('current-label').className = `label ${isThisJob ? 'current' : ''}`;
  const updating = isThisJob && job?.editor_finalize?.status === 'updating';
  $('current-status').textContent = current.edited
    ? '已保存为这个 Word 的独立编辑版本；可继续编辑、预览、下载或删除。'
    : isThisJob
      ? (updating ? '已保存修改，正在后台更新真实分页预览…' : '本次生成的 Word · 已自动选中，可直接编辑、删除或交给 AI 分析。')
      : current.origin === 'current'
        ? '之前生成的 Word · 可直接预览、在线编辑、下载或删除。'
        : '历史 Word · 可在线编辑，修改会写入独立工作副本并保留原文件。';
}
function updateSubject() {
  const subject = bootstrap.subjects.find(row => row.code === $('subject').value);
  $('subject-details').textContent = subject ? `${subject.code} · ${subject.college || bootstrap.university}` : '';
  $('esi-note').hidden = !(bootstrap.esi_subject_codes || ['0830', '0805', '0703', '0812', '1002', '1007']).includes($('subject').value);
}
function metricText(node) {
  const m = node.metrics || {};
  if (node.status !== 'success') return '';
  return ({data: () => `${m.checked_inputs || 0} 项输入已检查`, resolve: () => `${m.ranking_records || 0} 条排名记录`, sources: () => `${m.available_sources || 0} 个可用榜单`, artifacts: () => `${m.generated_artifacts ?? m.completed_artifacts ?? 0} 项素材已生成`, word: () => 'Word 文件已保存', qa: () => `${m.page_count || 0} 页 · ${m.chart_count || 0} 张分析图`}[node.id] || (() => ''))();
}
function renderJob() {
  const job = scopedJob();
  const stages = job ? job.stages : bootstrap.stages.map(row => ({...row, status: 'pending', message: row.description}));
  $('nodes').replaceChildren(...stages.map((node, index) => {
    const container = element('article', `node ${node.status}`);
    container.dataset.stage = node.id; container.dataset.status = node.status;
    container.setAttribute('role', 'button'); container.tabIndex = 0;
    const selectNode = () => {followStage = false; selectedStage = node.id; resultKey = ''; resultImageId = null; renderStageResult();};
    container.addEventListener('click', selectNode);
    container.addEventListener('keydown', event => {if (event.key === 'Enter' || event.key === ' ') {event.preventDefault(); selectNode();}});
    const top = element('div', 'node-top');
    top.append(element('span', 'node-icon', node.status === 'success' ? '✓' : node.status === 'error' ? '!' : `${index + 1}`), element('h3', '', node.name));
    container.append(top, element('p', '', node.status === 'pending' ? node.description : node.message), element('div', 'node-metric', metricText(node)));
    return container;
  }));
  const active = stages.find(row => row.status === 'running');
  const completed = stages.filter(row => row.status === 'success').length;
  const statusLabel = !job ? '等待开始' : job.status === 'success' ? '已完成' : job.status === 'error' ? '运行中断' : `进行中 ${completed} / ${stages.length}`;
  $('job-badge').textContent = statusLabel; $('job-badge').className = `badge ${job?.status || ''}`;
  $('start').disabled = !!busy(); $('subject').disabled = false;
  $('start').querySelector('span').textContent = busy() ? (job ? '正在生成报告…' : '其他任务运行中') : '开始生成报告';
  $('activity-icon').textContent = job?.status === 'success' ? '✓' : job?.status === 'error' ? '!' : '→';
  $('activity-title').textContent = active ? active.name : job?.status === 'success' ? '报告已生成并完成页面检查' : job?.status === 'error' ? '本次生成未完成' : '准备开始';
  $('activity-message').textContent = job?.status === 'error' ? job.error : active ? active.message : job?.status === 'success' ? `${job.subject.name} · 可在下方预览并下载 Word` : '选定学科后，点击“开始生成报告”。';
  const events = job?.events || [];
  $('event-count').textContent = `${events.length} 条`;
  $('event-list').replaceChildren(...events.map(event => {
    const item = element('li'); item.append(element('time', '', event.at.slice(11, 19)), document.createTextNode(event.message)); return item;
  }));
  $('log-link').hidden = !job;
  if (job) $('log-link').href = `/api/jobs/${job.id}/log`;
  renderElapsed();
  currentLabel();
  renderStageResult();
  renderArtifacts();
  updateEditButton();
  renderOverview();
  updateAiScope();
}
function artifactStatusText(status) { return ({generated: '已生成', running: '绘制中', pending: '等待中', skipped: '已跳过', error: '失败'}[status] || status || '等待中'); }
function artifactTypeText(type) { return type === 'chart' ? '图表' : '表格'; }
function renderArtifacts() {
  const job = scopedJob();
  const ownerMatches = !current?.id || (job?.report?.id === current.id);
  const reportArtifacts = Array.isArray(current?.artifacts) ? current.artifacts : null;
  const list = reportArtifacts && reportArtifacts.length ? reportArtifacts : (ownerMatches && Array.isArray(job?.artifacts) ? job.artifacts : []);
  artifacts = list;
  const panel = $('artifact-explorer');
  const empty = $('charts-empty');
  if (!list.length) {
    panel.hidden = true;
    if (empty) {
      empty.hidden = false;
      const title = empty.querySelector('h3'), copy = empty.querySelector('p');
      if (title) title.textContent = current?.id ? `《${current.name}》没有可展示的逐图节点` : '当前还没有图表节点';
      if (copy) copy.textContent = current?.id ? '这份 Word 未携带逐图数据，请查看页面预览或重新生成该学科。' : '先在“任务运行”里生成一份报告，图表会在这里逐个出现。';
    }
    selectedArtifactId = null; artifactListKey = ''; lastArtifactCount = 0; return;
  }
  panel.hidden = false; if ($('charts-empty')) $('charts-empty').hidden = true;
  const generated = list.filter(item => item.status === 'generated').length;
  const running = list.find(item => item.status === 'running');
  $('artifact-progress').textContent = `${list.length} 项素材 · 已生成 ${generated} 项${running ? ` · 正在绘制：${running.label}` : ''}`;
  if (list.length > lastArtifactCount && followStage && busy()) {
    const newest = [...list].reverse().find(item => ['generated', 'running'].includes(item.status));
    if (newest) selectedArtifactId = newest.id;
  }
  lastArtifactCount = list.length;
  if (!selectedArtifactId || !list.some(item => item.id === selectedArtifactId)) {
    selectedArtifactId = (list.find(item => item.status === 'generated') || list[0]).id;
  }
  const key = JSON.stringify([current?.id, job?.id, list.map(item => [item.id, item.status, item.ai?.status])]);
  if (key !== artifactListKey) {
    artifactListKey = key;
    $('artifact-select').replaceChildren(...list.map((item, index) => {
      const aiText = item.ai?.status === 'ready' ? ' · AI 已解读' : item.ai?.status === 'error' ? ' · AI 失败' : item.ai?.status === 'unavailable' ? ' · AI 未配置' : '';
      const option = element('option', '', `${String(index + 1).padStart(2, '0')} · ${item.label || item.id}（${artifactTypeText(item.artifact_type)} · ${artifactStatusText(item.status)}${aiText}）`);
      option.value = item.id;
      return option;
    }));
  }
  const selectedIndex = Math.max(0, list.findIndex(item => item.id === selectedArtifactId));
  $('artifact-select').value = selectedArtifactId;
  $('artifact-prev').disabled = selectedIndex <= 0;
  $('artifact-next').disabled = selectedIndex >= list.length - 1;
  $('artifact-picker-meta').textContent = `${String(selectedIndex + 1).padStart(2, '0')} / ${list.length}`;
  renderArtifactDetail();
}
function stepArtifact(offset) {
  if (!artifacts.length) return;
  const currentIndex = Math.max(0, artifacts.findIndex(item => item.id === selectedArtifactId));
  const nextIndex = Math.min(Math.max(currentIndex + offset, 0), artifacts.length - 1);
  if (artifacts[nextIndex].id === selectedArtifactId) return;
  selectedArtifactId = artifacts[nextIndex].id;
  renderArtifacts();
}
function renderArtifactDetail() {
  const item = artifacts.find(row => row.id === selectedArtifactId) || artifacts[0];
  if (!item) return;
  if (activePage === 'charts') {
    if (item.status === 'generated') setAiChartContext(item);
    else if (aiContext.chartId) {
      aiContext.chartId = null; aiContext.chartLabel = ''; renderAiContext();
    }
  }
  $('artifact-detail-type').textContent = artifactTypeText(item.artifact_type);
  $('artifact-detail-title').textContent = item.label || item.id;
  $('artifact-detail-index').textContent = artifactStatusText(item.status);
  const image = $('artifact-image'), placeholder = $('artifact-image-placeholder');
  if (item.preview_url && item.status === 'generated') {
    image.src = item.preview_url; image.alt = `${item.label || item.id}预览`; image.hidden = false; placeholder.hidden = true;
  } else {
    image.removeAttribute('src'); image.hidden = true; placeholder.hidden = false;
    placeholder.textContent = item.status === 'skipped' ? (item.message || '该图表数据条件不满足，已跳过')
      : item.status === 'error' ? (item.message || '图表生成失败')
      : item.status === 'generated' ? (item.message || '该素材已生成，但暂无图片预览；可在右侧通过 AI 继续分析。')
      : item.status === 'running' ? '图表绘制中，请稍候…' : '该素材尚未生成。';
  }
  $('artifact-summary').textContent = item.summary || '该素材尚未生成数据摘要。';
  $('artifact-highlights').replaceChildren(...(item.highlights || []).filter(text => !item.summary?.includes(text)).map(text => element('li', '', text)));
  const data = item.data_preview || {};
  const head = element('thead'), headRow = element('tr');
  (data.columns || []).forEach(column => headRow.append(element('th', '', column))); head.append(headRow);
  const body = element('tbody');
  (data.rows || []).forEach(row => { const tr = element('tr'); row.forEach(value => tr.append(element('td', '', String(value)))); body.append(tr); });
  $('artifact-data-table').replaceChildren(head, body);
  $('artifact-data-count').textContent = data.row_count ? `（共 ${data.row_count} 行，展示前 ${Math.min(data.row_count, (data.rows || []).length)} 行）` : '';
  const ai = item.ai || {status: 'not_requested'};
  const analyzing = artifactAiLoading === item.id;
  const structuredAvailable = !!(current?.origin === 'current' && job?.id && current.workspace_job_id === job.id && Array.isArray(job.artifacts) && job.artifacts.some(row => row.id === item.id));
  $('artifact-ai-status').textContent = analyzing ? 'AI 正在解析…' : ai.status === 'ready' ? `已生成${ai.model ? ` · ${ai.model}` : ''}` : ai.status === 'unavailable' ? '暂不可用' : ai.status === 'error' ? '解析失败' : '尚未生成';
  const analyzeButton = $('artifact-analyze');
  analyzeButton.disabled = analyzing || item.status !== 'generated';
  analyzeButton.textContent = analyzing ? '正在解析…' : structuredAvailable ? (ai.status === 'ready' ? '重新解析' : 'AI 解析这张图') : '用右侧 AI 解析这张图';
  $('artifact-ask-ai').disabled = item.status !== 'generated';
  const box = $('artifact-ai-content');
  if (analyzing) { box.replaceChildren(element('p', 'quiet', '正在依据该图的真实数据生成解读，请稍候…')); return; }
  if (ai.status === 'ready') {
    const nodes = [];
    if (ai.analysis) nodes.push(element('p', '', ai.analysis));
    if (ai.key_points?.length) { const list = element('ul'); ai.key_points.forEach(text => list.append(element('li', '', text))); nodes.push(list); }
    if (ai.cautions?.length) nodes.push(element('p', 'quiet', `口径提示：${ai.cautions.join(' ')}`));
    if (ai.grounding_warnings?.length) nodes.push(element('p', 'ai-warning', `提示：以下数字未在材料中找到对应项：${ai.grounding_warnings.join('、')}`));
    box.replaceChildren(...nodes); return;
  }
  if (ai.status === 'unavailable' || ai.status === 'error') { box.replaceChildren(element('p', 'ai-error', ai.reason || 'AI 解析暂不可用。')); return; }
  box.replaceChildren();
}
function askAiAboutSelectedArtifact() {
  const item = artifacts.find(row => row.id === selectedArtifactId) || artifacts[0];
  if (!item || item.status !== 'generated') return;
  setAiChartContext(item);
  focusAiInput();
}
async function analyzeSelectedArtifact() {
  if (!selectedArtifactId || artifactAiLoading) return;
  const artifactId = selectedArtifactId;
  const item = artifacts.find(row => row.id === artifactId) || artifacts[0];
  if (!item) return;
  const structuredAvailable = !!(current?.origin === 'current' && job?.id && current.workspace_job_id === job.id && Array.isArray(job.artifacts) && job.artifacts.some(row => row.id === artifactId));
  if (!structuredAvailable) {
    setAiChartContext(item); openAiSidebar();
    const prompt = `请解析《${current?.name || '当前 Word'}》中的${artifactTypeText(item.artifact_type)}“${item.label || item.id}”，说明主要发现、关键数字和口径局限。`;
    await sendAiMessage(prompt).catch(error => notice(`AI 解析失败：${error.message}`));
    return;
  }
  const jobId = job.id, report = current;
  artifactAiLoading = artifactId; renderArtifacts();
  try {
    await api(`/api/jobs/${jobId}/artifacts/${encodeURIComponent(artifactId)}/analyze`, {force: false}, {personalKey: true});
    const updated = (await api(`/api/jobs/${jobId}`)).job;
    if (report !== current || jobId !== scopedJob()?.id) return;
    job = updated; artifactListKey = '';
    if (current?.id) await showCurrent({id: current.id});
    renderJob();
  } catch (error) { notice(`AI 解析失败：${error.message}`); }
  finally { if (artifactAiLoading === artifactId && jobId === scopedJob()?.id) { artifactAiLoading = null; renderArtifacts(); } }
}
function updateEditButton() {
  const canEdit = !!(current && current.id);
  $('edit-docx').disabled = !canEdit;
  $('preview').disabled = !canEdit;
  $('delete-report').disabled = !canEdit;
  $('ask-ai-word').disabled = !canEdit;
  $('ai-edit-word').disabled = !canEdit;
  $('regenerate-report').disabled = !canEdit;
}
function showReportWorkspace(mode) {
  $('review').hidden = mode !== 'review';
  $('office-workspace').hidden = mode !== 'office';
  $('editor-dialog').hidden = mode !== 'editor';
  document.querySelector('.app-shell').classList.toggle('editor-open', mode === 'office' || mode === 'editor');
  updateAiWordAction();
}
async function ensureActiveWorkspace() {
  if (!current?.id) return '';
  if (activeWorkspaceId) return activeWorkspaceId;
  const report = current;
  const result = await api(`/api/reports/${report.id}/workspace`, {});
  if (current !== report) return '';
  activeWorkspaceId = result.workspace_job_id || '';
  current.workspace_job_id = activeWorkspaceId;
  const item = reportLibrary.find(row => row.id === current.id);
  if (item) item.workspace_job_id = activeWorkspaceId;
  renderReportLibrary();
  return activeWorkspaceId;
}
async function openDocumentEditor() {
  const workspaceId = await ensureActiveWorkspace();
  if (!workspaceId || !current?.id) return;
  editorDoc = null; editorDirty = false; editorOriginal = new Map(); editorPages = []; editorPageIndex = 0;
  fallbackWordSelection = ''; officePluginReady = false;
  editorFinalizeToken += 1;
  $('editor-preview-stage').classList.remove('updating');
  $('editor-status').textContent = '正在读取 DOCX 文档…'; $('editor-version').textContent = '';
  $('editor-blocks').replaceChildren(); $('editor-preview-stage').dataset.empty = '正在生成真实分页预览…'; $('editor-page-image').removeAttribute('src'); $('save-document').disabled = true;
  showReportWorkspace('editor'); $('editor-dialog').focus();
  api(`/api/jobs/${workspaceId}/report/editor`).then(payload => {
    if (workspaceId !== activeWorkspaceId) return;
    editorDoc = payload; renderEditor(payload); $('editor-status').textContent = '已加载真实 Word 分页与文字内容；选区会自动同步到右侧 AI 助手。';
  }).catch(error => { $('editor-status').textContent = `读取失败：${error.message}`; });
}
function autoGrow(area) { area.style.height = 'auto'; area.style.height = `${Math.max(area.scrollHeight, 26)}px`; }
function blockKindLabel(kind) {
  return ({title: '封面文字', heading1: '一级标题', heading2: '二级标题', caption: '图注 / 表注', body: '正文', image: '图片（保留原样）'}[kind] || '文字内容');
}
function renderEditorPreview() {
  const total = editorPages.length;
  $('editor-page-indicator').textContent = `${total ? editorPageIndex + 1 : 0} / ${total}`;
  $('editor-prev').disabled = editorPageIndex <= 0;
  $('editor-next').disabled = editorPageIndex >= total - 1;
  const image = $('editor-page-image'), stage = $('editor-preview-stage');
  if (!total) { image.removeAttribute('src'); stage.classList.add('empty-stage'); $('editor-preview-stage').dataset.empty = '正在等待页面预览'; return; }
  stage.classList.remove('empty-stage'); $('editor-preview-stage').dataset.empty = '';
  image.src = editorPages[editorPageIndex]; image.alt = `Word 第 ${editorPageIndex + 1} 页`;
}
function setEditorPage(index) { if (!editorPages.length) return; editorPageIndex = Math.min(Math.max(index, 0), editorPages.length - 1); renderEditorPreview(); }
function renderEditor(payload) {
  editorPages = Array.isArray(payload.page_urls) ? payload.page_urls : [];
  editorPageIndex = 0;
  $('editor-preview-meta').textContent = `共 ${payload.page_count || editorPages.length} 页`;
  renderEditorPreview();
  const list = element('div', 'doc-edit-list');
  editorOriginal = new Map();
  let paragraphs = 0, tables = 0;
  (payload.blocks || []).forEach(block => {
    if (block.kind === 'image') return;
    if (block.kind === 'table') {
      tables += 1;
      const section = element('section', 'doc-edit-table');
      section.append(element('div', 'doc-edit-label', `表格 ${tables} · 可直接编辑单元格`));
      const wrap = element('div', 'doc-table-wrap'); const table = element('table', 'doc-table');
      (block.rows || []).forEach(row => {
        const tr = element('tr');
        row.forEach(cell => {
          const td = element('td', '', cell.text);
          td.contentEditable = cell.editable ? 'true' : 'false';
          td.dataset.cellId = cell.id; td.dataset.table = String(cell.table_index); td.dataset.row = String(cell.row); td.dataset.column = String(cell.column);
          if (cell.editable) {
            editorOriginal.set(cell.id, cell.text);
            td.addEventListener('input', () => { editorDirty = true; $('save-document').disabled = false; });
          } else td.classList.add('doc-readonly');
          tr.append(td);
        });
        table.append(tr);
      });
      wrap.append(table); section.append(wrap); list.append(section); return;
    }
    paragraphs += 1;
    const row = element('div', 'doc-edit-row');
    const label = element('label', 'doc-edit-label', `${blockKindLabel(block.kind)} · 段落 ${block.paragraph_index + 1}`);
    const area = element('textarea', `doc-text doc-edit-field ${block.kind || 'body'}`);
    area.value = block.text || ''; area.rows = 1; area.dataset.paragraphIndex = String(block.paragraph_index);
    area.readOnly = !block.editable;
    if (!block.editable) area.classList.add('doc-readonly');
    editorOriginal.set(`p:${block.paragraph_index}`, block.text || '');
    area.addEventListener('input', () => { editorDirty = true; $('save-document').disabled = false; autoGrow(area); });
    row.append(label, area); list.append(row);
  });
  $('editor-blocks').replaceChildren(list);
  $('editor-block-summary').textContent = `${paragraphs} 个文字段落 · ${tables} 张表格 · ${payload.stats?.inline_shapes || 0} 张图片保留原样`;
  $('editor-preview-stage').classList.toggle('updating', payload.finalize?.status === 'updating');
  $('editor-version').textContent = `当前版本 v${payload.version || 0}`;
  $('save-document').disabled = true; editorDirty = false; $('editor-search').value = '';
  requestAnimationFrame(() => list.querySelectorAll('textarea.doc-text').forEach(autoGrow));
}
function filterEditorBlocks() {
  const query = $('editor-search').value.trim().toLowerCase();
  document.querySelectorAll('#editor-blocks .doc-edit-row, #editor-blocks .doc-edit-table').forEach(row => {
    const text = row.innerText.toLowerCase();
    row.hidden = !!query && !text.includes(query);
  });
}
function normalizeEditorText(value) { return String(value || '').replace(/\u00a0/g, ' ').replace(/\r/g, '').replace(/\n+$/, ''); }
async function pollEditorFinalize(version, token) {
  const workspaceId = activeWorkspaceId;
  while (workspaceId && token === editorFinalizeToken && !$('editor-dialog').hidden) {
    await new Promise(resolve => setTimeout(resolve, 800));
    if (token !== editorFinalizeToken) return;
    try {
      const latest = (await api(`/api/jobs/${workspaceId}`)).job;
      if (token !== editorFinalizeToken) return;
      if (job?.id === workspaceId) { job = latest; renderJob(); } else { renderOverview(); currentLabel(); }
      const finalize = latest.editor_finalize || {};
      if (finalize.version >= version && finalize.status === 'ready') {
        if (current?.id) await showCurrent({id: current.id});
        if (token !== editorFinalizeToken) return;
        const payload = await api(`/api/jobs/${workspaceId}/report/editor`);
        if (token !== editorFinalizeToken) return;
        const hasUnsavedInput = editorDirty;
        editorDoc = payload;
        if (hasUnsavedInput) {
          editorPages = Array.isArray(payload.page_urls) ? payload.page_urls : [];
          editorPageIndex = 0; renderEditorPreview();
          $('editor-preview-stage').classList.remove('updating');
          $('editor-status').textContent = `已保存为 v${version}，真实分页预览已更新；右侧还有未保存修改。`;
        } else {
          renderEditor(payload);
          $('editor-status').textContent = `已保存为 v${version}，真实分页预览已更新。`;
        }
        notice(''); return;
      }
      if (finalize.version >= version && finalize.status === 'error') {
        $('editor-preview-stage').classList.remove('updating');
        $('editor-status').textContent = `已保存为 v${version}，但分页预览更新失败：${finalize.error || '未知错误'}`;
        notice(`分页预览更新失败，Word 文件仍可下载：${finalize.error || '未知错误'}`); return;
      }
      $('editor-status').textContent = `已保存为 v${version}，正在后台更新目录和真实分页预览…`;
    } catch (error) { /* 后台仍在运行，继续读取状态 */ }
  }
}
async function saveDocumentEdits() {
  if (!activeWorkspaceId || !editorDoc) return;
  const edits = [];
  document.querySelectorAll('#editor-blocks textarea.doc-text').forEach(area => {
    if (area.readOnly) return;
    const key = `p:${area.dataset.paragraphIndex}`; const original = editorOriginal.get(key) || '';
    const value = area.value.replace(/\r/g, '');
    if (value !== original) edits.push({kind: 'paragraph', index: Number(area.dataset.paragraphIndex), text: value});
  });
  document.querySelectorAll('#editor-blocks td[contenteditable="true"]').forEach(td => {
    const key = td.dataset.cellId; const original = normalizeEditorText(editorOriginal.get(key) || ''); const value = normalizeEditorText(td.innerText);
    if (value !== original) edits.push({kind: 'cell', table: Number(td.dataset.table), row: Number(td.dataset.row), column: Number(td.dataset.column), text: value});
  });
  if (!edits.length) { $('editor-status').textContent = '当前没有修改内容。'; return; }
  editorFinalizeToken += 1; const token = editorFinalizeToken;
  $('save-document').disabled = true; $('editor-status').textContent = '正在保存 Word 修改…'; notice('');
  try {
    const response = await api(`/api/jobs/${activeWorkspaceId}/report/editor/save`, {edits});
    if (job?.id === activeWorkspaceId) job = response.job;
    editorDoc = response.document; editorDirty = false;
    if (current?.id) await showCurrent({id: current.id});
    if (job?.id === activeWorkspaceId) { renderJob(); renderEditor(response.document); }
    $('editor-preview-stage').classList.add('updating');
    $('editor-status').textContent = `已保存为 v${response.document.version}，正在后台更新目录和真实分页预览…`;
    notice(`已保存 v${response.document.version}，Word 文件可立即下载，分页预览正在后台更新。`);
    pollEditorFinalize(response.document.version, token);
  } catch (error) {
    $('editor-status').textContent = `保存失败：${error.message}`; $('save-document').disabled = false; notice(`保存失败：${error.message}`);
  }
}
function closeDocumentEditor() {
  if (editorDirty && !window.confirm('当前有未保存的修改，确定关闭编辑器吗？')) return;
  editorFinalizeToken += 1; $('editor-preview-stage').classList.remove('updating');
  showReportWorkspace('review'); editorDoc = null; editorDirty = false; fallbackWordSelection = '';
}
function waitMilliseconds(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function loadOfficeApi(url) {
  if (window.DocsAPI && window.DocsAPI.DocEditor) return Promise.resolve();
  if (officeScriptPromise) return officeScriptPromise;
  officeScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url; script.async = true;
    script.onload = () => resolve();
    script.onerror = () => { officeScriptPromise = null; reject(new Error('OnlyOffice 前端脚本加载失败')); };
    document.head.append(script);
  });
  return officeScriptPromise;
}
function resetOnlyOfficeHost() {
  const workspace = $('office-workspace');
  workspace.querySelectorAll('iframe').forEach(frame => frame.remove());
  workspace.querySelectorAll('.office-editor-host').forEach(host => host.remove());
  const host = element('div', 'office-editor-host'); host.id = 'office-editor-host'; workspace.append(host);
  return host;
}
function destroyOnlyOfficeEditor() {
  if (officeEditor) { try { officeEditor.destroyEditor(); } catch (error) { /* editor may already be closed */ } officeEditor = null; }
  const workspace = $('office-workspace');
  if (workspace) { workspace.querySelectorAll('iframe').forEach(frame => frame.remove()); workspace.querySelectorAll('.office-editor-host').forEach(host => host.remove()); }
  officeSessionId = null; officePluginReady = false;
  lastOfficeSelectionKey = ''; pendingOfficeSelectionKey = ''; officeImageCache = new Map();
}
async function pollOfficeFinalize(workspaceId, version) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    await waitMilliseconds(900);
    if (!current?.id || current.workspace_job_id !== workspaceId) return;
    try {
      const latest = (await api(`/api/jobs/${workspaceId}`)).job;
      if (job?.id === workspaceId) { job = latest; renderJob(); } else { renderOverview(); currentLabel(); }
      const finalize = latest.editor_finalize || {};
      if (finalize.version === version && finalize.status === 'ready') {
        await showCurrent({id: current.id});
        notice(`OnlyOffice 已保存为 v${finalize.version}，真实分页预览已更新。`);
        return;
      }
      if (finalize.version === version && finalize.status === 'error') {
        notice(`OnlyOffice 已保存但分页预览更新失败：${finalize.error || '未知错误'}`);
        return;
      }
    } catch (error) { /* close callback may still be in flight */ }
  }
}
async function openOnlyOfficeEditor() {
  if (!current?.id) return;
  const workspaceId = await ensureActiveWorkspace();
  if (!workspaceId) return;
  activeWorkspaceId = workspaceId;
  if (officeEditor) destroyOnlyOfficeEditor();
  officePollToken += 1; const token = officePollToken;
  $('office-status').textContent = '正在连接 OnlyOffice 文档服务…';
  $('office-save').disabled = true;
  showReportWorkspace('office');
  resetOnlyOfficeHost();
  try {
    const response = await api(`/api/jobs/${workspaceId}/report/office/config`);
    if (token !== officePollToken) return;
    if (!response.available) {
      showReportWorkspace('review');
      notice(`${response.reason || 'OnlyOffice 文档服务暂时不可用'} 已切换到轻量文本编辑器。`);
      openDocumentEditor(); return;
    }
    await loadOfficeApi(response.api_js);
    if (token !== officePollToken) return;
    officeSessionId = response.session_id;
    const editorConfig = response.config;
    editorConfig.events = {
      onDocumentReady: () => {
        if (token !== officePollToken) return;
        $('office-status').textContent = 'OnlyOffice 已就绪，可直接修改；选中文字或图片会自动同步到右侧 AI 助手。';
        $('office-save').disabled = false;
      },
      onError: event => {
        const data = event?.data || {};
        $('office-status').textContent = `OnlyOffice 错误：${data.errorDescription || data.errorCode || '未知错误'}`;
      },
      onInfo: event => {
        handleOfficeBridgePayload(event?.data || event);
      },
    };
    officeEditor = new window.DocsAPI.DocEditor('office-editor-host', editorConfig);
    $('office-status').textContent = '正在加载 Word 文档…';
  } catch (error) {
    $('office-status').textContent = `OnlyOffice 无法加载：${error.message}`;
    $('office-save').disabled = true;
    notice(`OnlyOffice 无法加载：${error.message}`);
  }
}
async function saveAndCloseOnlyOffice() {
  const workspaceId = activeWorkspaceId;
  if (!workspaceId || !officeSessionId) return;
  const sessionId = officeSessionId;
  officePollToken += 1; const token = officePollToken;
  const startedAt = Date.now();
  $('office-save').disabled = true; $('office-status').textContent = '正在请求 OnlyOffice 保存当前文档…';
  try {
    await api(`/api/jobs/${workspaceId}/report/office/forcesave`, {session_id: sessionId});
    let lastSave = null;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && token === officePollToken) {
      await waitMilliseconds(600);
      const session = await api(`/api/jobs/${workspaceId}/report/office/session/${sessionId}`);
      if (session.last_error) throw new Error(session.last_error.message || 'OnlyOffice 保存失败');
      if (session.last_save && Date.parse(session.last_save.at) >= startedAt - 1500) { lastSave = session.last_save; break; }
    }
    if (!lastSave) throw new Error('等待 OnlyOffice 保存回调超时');
    try { await api(`/api/jobs/${workspaceId}/report/office/session/${sessionId}/finish`, {}); } catch (error) { /* duplicate close callback is deduplicated by content hash */ }
    destroyOnlyOfficeEditor(); showReportWorkspace('review');
    if (lastSave.changed) {
      const saved = (await api(`/api/jobs/${workspaceId}`)).job;
      if (job?.id === workspaceId) { job = saved; renderJob(); } else { renderOverview(); currentLabel(); }
      if (current?.id) await showCurrent({id: current.id});
      notice(`OnlyOffice 已保存为 v${lastSave.version}，真实分页预览正在后台更新。`);
      pollOfficeFinalize(workspaceId, lastSave.version);
    } else { renderOverview(); currentLabel(); notice('文档没有新的修改。'); }
  } catch (error) {
    $('office-status').textContent = `保存失败：${error.message}`; $('office-save').disabled = false; notice(`OnlyOffice 保存失败：${error.message}`);
  }
}
async function closeOnlyOfficeEditor() {
  const workspaceId = activeWorkspaceId, sessionId = officeSessionId;
  officePollToken += 1; const token = officePollToken;
  destroyOnlyOfficeEditor(); showReportWorkspace('review');
  if (!workspaceId || !sessionId) return;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await waitMilliseconds(600);
    if (token !== officePollToken) return;
    try {
      const session = await api(`/api/jobs/${workspaceId}/report/office/session/${sessionId}`);
      if (session.last_error) { notice(`OnlyOffice 保存失败：${session.last_error.message || '未知错误'}`); return; }
      if (session.last_save) {
        if (session.last_save.changed) {
          const saved = (await api(`/api/jobs/${workspaceId}`)).job;
          if (job?.id === workspaceId) { job = saved; renderJob(); } else { renderOverview(); currentLabel(); }
          if (current?.id) await showCurrent({id: current.id});
          notice(`OnlyOffice 已保存为 v${session.last_save.version}，真实分页预览正在后台更新。`);
          pollOfficeFinalize(workspaceId, session.last_save.version);
        }
        return;
      }
    } catch (error) { /* close callback may still be in flight */ }
  }
}
function renderStageResult() {
  const job = scopedJob();
  const stages = job?.stages || bootstrap.stages;
  if (followStage) selectedStage = stages.find(node => node.status === 'running')?.id || stages.filter(node => node.status === 'success').at(-1)?.id || stages[0].id;
  const node = stages.find(node => node.id === selectedStage) || stages[0];
  document.querySelectorAll('.node').forEach(card => {const selected = card.dataset.stage === node.id; card.classList.toggle('selected', selected); card.setAttribute('aria-pressed', String(selected));});
  $('follow-stage').setAttribute('aria-pressed', String(followStage)); $('follow-stage').textContent = followStage ? '跟随运行 ●' : '跟随运行 ○';
  $('stage-result-label').textContent = `${node.name} · ${node.status === 'success' ? '已完成' : node.status === 'running' ? '运行中' : '节点结果'}`;
  if (node.id === 'artifacts' && Array.isArray(job?.artifacts) && job.artifacts.length) {
    const items = job.artifacts;
    const key = JSON.stringify(['artifacts', job?.id, items.map(item => [item.id, item.status, item.ai?.status])]);
    if (key === resultKey) return;
    resultKey = key;
    const body = $('stage-result-content'); body.parentElement.classList.remove('with-images');
    const generated = items.filter(item => item.status === 'generated').length;
    const skipped = items.filter(item => item.status === 'skipped').length;
    const errors = items.filter(item => item.status === 'error').length;
    const running = items.find(item => item.status === 'running');
    const title = element('h3', 'stage-title', running ? '图表分析 · 正在逐项绘制' : '图表分析 · 逐项完成');
    title.id = 'stage-result-title';
    const summary = element('p', 'stage-summary', running ? `正在生成：${running.label}` : `共 ${items.length} 个独立图表/表格节点；已生成 ${generated} 项，跳过 ${skipped} 项，失败 ${errors} 项。`);
    const stats = element('div', 'stage-stats');
    [{value: generated, label: '已生成'}, {value: skipped, label: '已跳过'}, {value: errors, label: '失败'}].forEach(stat => { const box = element('div', 'stage-stat'); box.append(element('strong', '', String(stat.value)), element('span', '', stat.label)); stats.append(box); });
    const jump = element('button', 'secondary stage-jump-button', '查看逐项图表与 AI 解读 →'); jump.type = 'button';
    jump.addEventListener('click', () => openLatestReport('charts'));
    body.replaceChildren(title, summary, stats, jump);
    return;
  }
  let result = node.result;
  if (!result && job?.report && node.id === 'qa') result = {title: '页面检查通过', summary: '已生成的报告页面', images: [{id: 'first', url: `/api/files/${job.report.id}/page/0`, label: '报告首页'}, {id: 'last', url: `/api/files/${job.report.id}/page/${job.report.page_count - 1}`, label: 'ESI 与精简建议'}]};
  const key = JSON.stringify([job?.id, node.id, result, resultImageId]);
  if (key === resultKey) return;
  resultKey = key;
  const body = $('stage-result-content');
  const images = result?.images || [];
  body.parentElement.classList.toggle('with-images', !!images.length);
  if (!result || (!result.rows?.length && !images.length && !result.stats?.length)) {
    const empty = element('div', 'stage-empty'); empty.append(element('span', '', '↗'), element('h3', '', job ? (node.status === 'pending' ? '此步骤尚未运行' : '正在准备本步骤的结果') : '当前步骤的结果会显示在这里'), element('p', '', node.description));
    empty.querySelector('h3').id = 'stage-result-title'; body.replaceChildren(empty); return;
  }
  const title = element('h3', 'stage-title', result.title); title.id = 'stage-result-title';
  const stats = element('div', 'stage-stats');
  (result.stats || []).forEach(stat => {const item = element('div', 'stage-stat'); item.append(element('strong', '', String(stat.value)), element('span', '', stat.label)); stats.append(item);});
  body.replaceChildren(title, element('p', 'stage-summary', result.summary), stats);
  if (images.length) {
    const selected = images.find(item => item.id === resultImageId) || images.at(-1);
    const picture = element('div', 'stage-picture'), image = element('img'); image.src = selected.url; image.alt = selected.label; picture.append(image); body.append(picture);
    const thumbs = element('div', 'stage-thumbs');
    images.forEach(item => {const button = element('button', item.id === selected.id ? 'selected' : ''); button.title = item.label; button.setAttribute('aria-label', item.label); const img = element('img'); img.src = item.url; img.alt = ''; button.append(img); button.addEventListener('click', () => {resultImageId = item.id; resultKey = ''; renderStageResult();}); thumbs.append(button);});
    body.append(thumbs);
  } else if (result.rows?.length) {
    const table = element('table', 'stage-table'), head = element('thead'), row = element('tr'); (result.columns || []).forEach(text => row.append(element('th', '', text))); head.append(row); table.append(head);
    const rows = element('tbody'); result.rows.forEach(values => {const row = element('tr'); values.forEach(text => row.append(element('td', '', String(text)))); rows.append(row);}); table.append(rows); body.append(table);
  }
}
function renderElapsed() {
  const job = scopedJob();
  let seconds = job?.started_at ? Math.max(0, Math.floor(((job.finished_at ? Date.parse(job.finished_at) : Date.now()) - Date.parse(job.started_at)) / 1000)) : 0;
  $('elapsed').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
function reportBadgeLabel(report) {
  if (report?.edited) return '已编辑';
  return report?.origin === 'current' ? '本次生成' : '历史 Word';
}
function sortReportLibrary(rows) {
  return [...rows].sort((a, b) => {
    const group = (a.origin === 'current' ? 0 : 1) - (b.origin === 'current' ? 0 : 1);
    if (group) return group;
    return String(a.code || '').localeCompare(String(b.code || ''), 'zh-CN') || String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
  });
}
function setSelectedReportStorage(identifier) {
  try { if (identifier) localStorage.setItem(selectionKey(), identifier); else localStorage.removeItem(selectionKey()); } catch (error) { /* storage may be unavailable */ }
}
function renderReportObjectPicker() {
  const reportLibrary = scopedReports();
  const select = $('ai-report-select'), meta = $('ai-report-object-meta'); if (!select || !meta) return;
  if (!reportLibrary.length) {
    select.replaceChildren(element('option', '', '暂无 Word'));
    select.options[0].value = ''; select.disabled = true; $('ai-edit-word').disabled = true;
    meta.textContent = '还没有可用的 Word，请先生成一份报告。';
    return;
  }
  const options = [element('option', '', '请选择 Word 对象')]; options[0].value = '';
  reportLibrary.forEach(report => {
    const option = element('option', '', `【${reportBadgeLabel(report)}】${report.name} (${report.code})`);
    option.value = report.id; options.push(option);
  });
  select.replaceChildren(...options); select.disabled = false; select.value = pendingReportId || selectedReportId || '';
  if (pendingReportId) {
    $('ai-edit-word').disabled = true; meta.textContent = '正在加载报告…'; return;
  }
  $('ai-edit-word').disabled = !current?.id;
  meta.textContent = current?.id
    ? `${current.page_count || 0} 页 · ${current.sources?.length || 0} 个榜单`
    : '选择后，预览、编辑和 AI 问答都会针对同一个 Word。';
}
function renderReportLibrary() {
  const reportLibrary = scopedReports();
  const listBox = $('word-library-list'); if (!listBox) return;
  const query = ($('word-search')?.value || '').trim().toLowerCase();
  const visible = reportLibrary.filter(report => {
    if (!query) return true;
    return [report.name, report.code, ...(report.sources || []), reportBadgeLabel(report)].some(value => String(value || '').toLowerCase().includes(query));
  });
  $('word-library-count').textContent = `${visible.length} 份`;
  $('sample').disabled = reportLibrary.length < 2;
  if (!visible.length) {
    listBox.replaceChildren(element('p', 'quiet', reportLibrary.length ? '没有匹配的 Word 对象。' : '还没有可用的 Word，请先在“任务运行”生成报告。'));
    renderReportObjectPicker();
    return;
  }
  listBox.replaceChildren(...visible.map(report => {
    const item = element('div', `word-library-item${report.id === selectedReportId ? ' active' : ''}`);
    item.dataset.reportId = report.id; item.dataset.origin = report.origin || 'history';
    const main = element('button', 'word-item-main'); main.type = 'button';
    main.setAttribute('aria-label', `选择 ${report.name}，${report.page_count} 页`);
    main.setAttribute('aria-pressed', String(report.id === selectedReportId));
    const thumb = element('div', 'word-item-thumb'); const cover = element('img');
    cover.src = `/api/files/${report.id}/page/0`; cover.alt = ''; cover.loading = 'lazy'; thumb.append(cover);
    const copy = element('span', 'word-item-copy');
    copy.append(element('strong', 'word-item-name', report.name), element('span', 'word-item-meta', `${report.code} · ${report.page_count} 页 · ${(report.sources || []).slice(0, 3).join(' / ') || '暂无榜单'}`), element('span', 'word-item-badge', reportBadgeLabel(report)));
    main.append(thumb, copy);
    main.addEventListener('click', () => selectReport(report.id).catch(error => notice(error.message)));
    const actions = element('div', 'word-item-actions');
    const edit = element('button', 'word-mini-btn', '编辑'); edit.type = 'button'; edit.setAttribute('aria-label', `编辑 ${report.name}`);
    edit.addEventListener('click', () => selectReport(report.id).then(report => report && openOnlyOfficeEditor()).catch(error => notice(error.message)));
    const preview = element('button', 'word-mini-btn', '预览'); preview.type = 'button'; preview.setAttribute('aria-label', `预览 ${report.name}`);
    preview.addEventListener('click', () => selectReport(report.id).then(report => report && openViewer(report)).catch(error => notice(error.message)));
    const remove = element('button', 'word-mini-btn danger', '删除'); remove.type = 'button'; remove.setAttribute('aria-label', `删除 ${report.name}`);
    remove.addEventListener('click', () => deleteReport(report).catch(error => notice(error.message)));
    actions.append(edit, preview, remove); item.append(main, actions);
    return item;
  }));
  if (!query) revealSelectedReport();
  renderReportObjectPicker();
}
function revealSelectedReport() {
  const list = $('word-library-list');
  const selected = list.querySelector('.active');
  if (!selected || !list.clientWidth) return;
  const item = selected.getBoundingClientRect(), box = list.getBoundingClientRect();
  const dx = item.left - box.left, dy = item.top - box.top;
  if (dx < 0 || dx + item.width > list.clientWidth) list.scrollLeft += dx;
  if (dy < 0 || dy + item.height > list.clientHeight) list.scrollTop += dy;

}
async function refreshReportLibrary() {
  const rows = (await api('/api/reports')).reports || [];
  reportLibrary = sortReportLibrary(rows);
  reportLibraryLoaded = true;
  renderReportLibrary();
  renderOverview();
  if (activePage === 'subject') renderSubjectWorkspace();
  return reportLibrary;
}
function renderEmptyReportState() {
  current = null; selectedReportId = null; activeWorkspaceId = null;
  redrawChat('ai');
  $('ai-input').placeholder = activeSubjectCode ? `向${subjectByCode(activeSubjectCode).name}学科助手提问…` : '针对当前报告、图表或 Word 选区提问…';
  $('current-label').textContent = '暂无 Word'; $('current-label').className = 'label';
  $('current-pages').textContent = ''; $('current-code').textContent = '—'; $('current-name').textContent = '暂无 Word';
  $('current-meta').textContent = '请先在“任务运行”生成一份报告。'; $('current-tags').replaceChildren();
  $('current-cover').replaceChildren(element('div', 'empty-page', '暂无 Word')); $('current-cover').disabled = true;
  $('download').hidden = true; $('current-status').textContent = '生成完成后会自动选中新 Word。';
  $('sample').disabled = scopedReports().length < 2;
  resetAiContext(); updateEditButton(); updateAiScope(); renderReportObjectPicker(); renderOverview();
}
function renderCurrentReport() {
  if (!current?.id) { renderEmptyReportState(); return; }
  const detail = current;
  $('current-pages').textContent = `${detail.page_count} 页`;
  $('current-code').textContent = `${bootstrap.university} · ${detail.code}`;
  $('current-name').textContent = detail.name;
  $('current-meta').textContent = `${detail.chart_count || 0} 张分析图 · ${detail.sources?.length || 0} 个榜单`;
  $('current-tags').replaceChildren(...[...(detail.sources || []), ...(detail.has_esi ? ['ESI 趋势'] : [])].map(text => element('span', '', text)));
  const cover = element('img'); cover.src = detail.pages[0]; cover.alt = `${detail.name}报告首页`;
  $('current-cover').replaceChildren(cover); $('current-cover').disabled = false;
  $('preview').disabled = false; $('download').hidden = false; $('download').href = detail.docx_url;
  $('edit-docx').disabled = false; $('delete-report').disabled = false; $('ask-ai-word').disabled = false;
  currentLabel(); updateEditButton(); renderOverview(); updateAiScope();
  const input = $('ai-input'); if (input) input.placeholder = `询问《${detail.name}》或引用内容…`;
  renderArtifacts();
  if (activePage === 'subject') renderSubjectWorkspace();
}
async function selectReport(identifier, options = {}) {
  const request = ++reportRequest;
  if (!identifier) { renderEmptyReportState(); return null; }
  const wasOpen = !$('office-workspace').hidden || !$('editor-dialog').hidden;
  pendingReportId = identifier; renderReportObjectPicker(); updateAiFormState();
  let detail;
  try {
    detail = await api(`/api/reports/${encodeURIComponent(identifier)}`);
    if (request !== reportRequest) return null;
    if (activeSubjectCode && detail.code !== activeSubjectCode) throw new Error('该报告不属于当前学科。');
  } catch (error) {
    if (request !== reportRequest) return null;
    pendingReportId = null; renderReportObjectPicker(); throw error;
  } finally {
    if (request === reportRequest) { pendingReportId = null; updateAiFormState(); }
  }
  const changed = !current || current.id !== detail.id || selectedReportId !== detail.id;
  if (officeEditor) destroyOnlyOfficeEditor();
  if (wasOpen) showReportWorkspace('review');
  current = detail; selectedReportId = detail.id; activeWorkspaceId = detail.workspace_job_id || null;
  setSelectedReportStorage(detail.id);
  if (changed) {
    if (sessionKind === 'ai' && $('sessions').open) $('sessions').close();
    selectedArtifactId = null; resetAiContext();
  }
  renderCurrentReport(); renderReportLibrary();
  if (changed) { redrawChat('ai'); renderAiSuggestions(); }
  if (options.navigate) go('reports');
  return current;
}
async function showCurrent(report) {
  if (!report?.id) return null;
  return selectReport(report.id);
}
async function deleteReport(report) {
  if (!report?.id) return false;
  const historyOnly = report.origin !== 'current' && !report.edited;
  const message = historyOnly
    ? `确定删除 Word《${report.name}》吗？它会从工作台列表移除，发布包原始文件保留。`
    : `确定删除 Word《${report.name}》吗？它的编辑版本和生成结果都会从服务器删除。`;
  if (!window.confirm(message)) return false;
  const deletingSelected = current?.id === report.id || selectedReportId === report.id;
  const request = reportRequest;
  const deletedWorkspace = deletingSelected ? activeWorkspaceId : (report.workspace_job_id || '');
  if (officeEditor) destroyOnlyOfficeEditor();
  if ($('viewer').open) $('viewer').close();
  await api(`/api/reports/${encodeURIComponent(report.id)}/delete`, {});
  const deletedJob = job?.id && job.id === deletedWorkspace;
  bootstrap = await api('/api/bootstrap');
  $('report-count').textContent = bootstrap.report_count;
  if (deletedJob) job = bootstrap.latest_job || null;
  else job = job || bootstrap.latest_job || null;
  renderJob(); await refreshReportLibrary();
  if (request !== reportRequest) return true;
  if (deletingSelected && current?.id === report.id) {
    resetAiContext();
    setSelectedReportStorage('');
    renderEmptyReportState();
    await restoreReportSelection();
  } else {
    renderReportLibrary();
  }
  notice(`已删除 Word《${report.name}》。`);
  return true;
}
function sampleReports() {
  const reportLibrary = scopedReports();
  if (!reportLibrary.length) return Promise.resolve(null);
  const pool = reportLibrary.filter(row => row.id !== selectedReportId);
  const candidates = pool.length ? pool : reportLibrary;
  const report = candidates[Math.floor(Math.random() * candidates.length)];
  return selectReport(report.id).then(selected => selected && notice(`已选中 Word《${report.name}》。`));
}
function schedulePoll() { clearTimeout(timer); if (busy()) timer = setTimeout(pollJob, 900); }
async function pollJob() {
  try {
    job = (await api(`/api/jobs/${job.id}`)).job; renderJob();
    if (job.status === 'success') {
      const generatedId = job.report?.id;
      const shouldOpenReport = activePage === 'generate';
      await refreshReportLibrary();
      $('report-count').textContent = reportLibrary.length;
      if (generatedId && scopedJob()?.report?.id === generatedId && !officeEditor && !editorDirty) {
        if (!await selectReport(generatedId)) return;
        notice(`本次生成的 Word《${current?.name || job.subject?.name || ''}》已自动选中。`);
        if (shouldOpenReport && activePage === 'generate') go('reports');
      }
    } else if (scopedJob()?.status === 'error') notice(job.error);
  } catch (error) { notice(`进度连接暂时中断：${error.message} 页面会继续尝试读取本次任务。`); }
  schedulePoll();
}
async function startJob() {
  if (busy()) return;
  const code = activeSubjectCode || $('subject').value;
  if (!activeSubjectCode) updateRouteUi('generate', true, false, code);
  if (activeSubjectCode !== code) return;
  notice(''); $('start').disabled = true;
  followStage = true; resultImageId = null; resultKey = '';
  resetAiContext();
  artifacts = []; selectedArtifactId = null; artifactListKey = ''; lastArtifactCount = 0; $('artifact-explorer').hidden = true;
  try {
    job = (await api('/api/jobs', {subject_code: code}, {personalKey: true})).job;
    renderJob(); schedulePoll();
  } catch (error) { notice(error.message); if (!busy()) $('start').disabled = false; }
}
async function openViewer(report) {
  const token = ++generation;
  try {
    const detail = await api(`/api/reports/${report.id}`);
    if (token !== generation) return;
    viewed = detail; viewMode = 'pages'; pageIndex = 0;
    $('viewer-title').textContent = `${report.name} · 学科发展分析报告`;
    $('viewer-origin').textContent = reportBadgeLabel(detail);
    $('viewer-download').href = detail.docx_url;
    $('charts-tab').disabled = !detail.charts.length;
    renderViewer(true);
    if (!$('viewer').open) $('viewer').showModal();
  } catch (error) { notice(error.message); }
}
function renderViewer(rebuild = false) {
  const images = viewed[viewMode];
  pageIndex = Math.min(Math.max(pageIndex, 0), images.length - 1);
  $('pages-tab').setAttribute('aria-selected', String(viewMode === 'pages'));
  $('charts-tab').setAttribute('aria-selected', String(viewMode === 'charts'));
  $('page-total').textContent = `/ ${images.length}`; $('page-number').value = pageIndex + 1; $('page-number').max = images.length;
  $('previous').disabled = pageIndex === 0; $('next').disabled = pageIndex === images.length - 1;
  $('last-page').hidden = viewMode !== 'pages';
  $('image-state').textContent = '正在读取页面…';
  $('page-image').src = images[pageIndex];
  $('page-image').alt = `${viewed.name} ${viewMode === 'pages' ? '第' : '图'} ${pageIndex + 1} ${viewMode === 'pages' ? '页' : ''}`;
  $('image-stage').classList.toggle('chart', viewMode === 'charts');
  $('image-stage').scrollTo(0, 0);
  if (rebuild) {
    $('thumbnails').replaceChildren(...images.map((url, index) => {
      const button = element('button'); const image = element('img');
      image.src = url; image.alt = ''; image.loading = 'lazy';
      button.append(image, document.createTextNode(`${viewMode === 'pages' ? '第' : '图'} ${index + 1}${viewMode === 'pages' ? ' 页' : ''}`));
      button.setAttribute('aria-label', `查看${viewMode === 'pages' ? '第' : '图'}${index + 1}${viewMode === 'pages' ? '页' : ''}`);
      button.addEventListener('click', () => {pageIndex = index; renderViewer();}); return button;
    }));
  }
  Array.from($('thumbnails').children).forEach((button, index) => {button.classList.toggle('selected', index === pageIndex); button.setAttribute('aria-current', String(index === pageIndex));});
}
function movePage(offset) { if (!viewed) return; pageIndex += offset; renderViewer(); }
$('subject').addEventListener('change', event => openSubject(event.target.value));
$('enter-subject').addEventListener('click', () => openSubject($('subject').value));
$('follow-stage').addEventListener('click', () => {followStage = !followStage; resultKey = ''; resultImageId = null; renderStageResult();});
$('start').addEventListener('click', startJob);
$('sample').addEventListener('click', () => sampleReports().catch(error => notice(error.message)));
$('preview').addEventListener('click', () => current && openViewer(current));
$('current-cover').addEventListener('click', () => current && openViewer(current));
$('word-search').addEventListener('input', renderReportLibrary);
$('ai-report-select').addEventListener('change', event => {
  const identifier = event.target.value;
  if (!identifier) return;
  selectReport(identifier).catch(error => notice(error.message));
});
$('ai-edit-word').addEventListener('click', () => openWordEditorFromSidebar().catch(error => notice(error.message)));
$('ask-ai-word').addEventListener('click', () => {
  if (!current) return;
  resetAiContext(); focusAiInput();
  sendAiMessage(`请概括《${current.name}》这份 Word 的核心结论、关键数字和需要关注的问题。`).catch(error => notice(error.message));
});
$('delete-report').addEventListener('click', () => current && deleteReport(current).catch(error => notice(error.message)));
$('regenerate-report').addEventListener('click', async () => {
  if (!current?.code) return;
  if (busy()) { go('generate'); notice('已有报告正在生成，请等待当前任务完成。'); return; }
  $('subject').value = current.code; updateSubject(); go('generate');
  await startJob();
});
$('close-viewer').addEventListener('click', () => $('viewer').close());
$('artifact-select').addEventListener('change', event => {selectedArtifactId = event.target.value; renderArtifacts();});
$('artifact-prev').addEventListener('click', () => stepArtifact(-1));
$('artifact-next').addEventListener('click', () => stepArtifact(1));
$('artifact-ask-ai').addEventListener('click', askAiAboutSelectedArtifact);
$('artifact-analyze').addEventListener('click', analyzeSelectedArtifact);
$('edit-docx').addEventListener('click', () => openOnlyOfficeEditor().catch(error => notice(error.message)));
$('close-editor').addEventListener('click', closeDocumentEditor);
$('save-document').addEventListener('click', saveDocumentEdits);
$('editor-prev').addEventListener('click', () => setEditorPage(editorPageIndex - 1));
$('editor-next').addEventListener('click', () => setEditorPage(editorPageIndex + 1));
$('editor-fit').addEventListener('click', () => { const stage = $('editor-preview-stage'); const fit = stage.classList.toggle('fit-page'); $('editor-fit').textContent = fit ? '适应宽度' : '查看整页'; });
$('editor-search').addEventListener('input', filterEditorBlocks);
$('previous').addEventListener('click', () => movePage(-1)); $('next').addEventListener('click', () => movePage(1));
$('last-page').addEventListener('click', () => {pageIndex = viewed.pages.length - 1; renderViewer();});
$('fit-page').addEventListener('click', () => {const fit = $('image-stage').classList.toggle('fit-page'); $('fit-page').textContent = fit ? '放大阅读' : '查看整页';});
$('page-number').addEventListener('change', () => {pageIndex = Number($('page-number').value) - 1 || 0; renderViewer();});
['pages', 'charts'].forEach(mode => $(`${mode}-tab`).addEventListener('click', () => {viewMode = mode; pageIndex = 0; renderViewer(true);}));
$('page-image').addEventListener('load', () => {$('image-state').textContent = '';});
$('page-image').addEventListener('error', () => {$('image-state').textContent = '页面读取失败，请切换后重试。';});
$('viewer').addEventListener('keydown', event => {if (event.target.tagName === 'INPUT') return; if (event.key === 'ArrowLeft') movePage(-1); if (event.key === 'ArrowRight') movePage(1);});
$('editor-dialog').addEventListener('keydown', event => {if (event.key === 'Escape') {event.preventDefault(); closeDocumentEditor();}});
$('office-save').addEventListener('click', saveAndCloseOnlyOffice);
$('office-close').addEventListener('click', closeOnlyOfficeEditor);
$('editor-blocks').addEventListener('mouseup', captureFallbackWordSelection);
$('editor-blocks').addEventListener('keyup', captureFallbackWordSelection);
document.addEventListener('selectionchange', () => {if (!$('editor-dialog').hidden) captureFallbackWordSelection();});
$('ai-form').addEventListener('submit', event => {event.preventDefault(); sendAiMessage();});
$('ai-input').addEventListener('input', updateAiInputHeight);
$('ai-input').addEventListener('keydown', event => {if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {event.preventDefault(); sendAiMessage();}});
async function openLatestReport(route) {
  const id = scopedJob()?.report?.id;
  if (!id) { go(route); return; }
  try {
    if (current?.id !== id && !await selectReport(id)) return;
    go(route);
  } catch (error) { notice(error.message); }
}
document.querySelectorAll('[data-latest]').forEach(link => link.addEventListener('click', event => {
  event.preventDefault();
  openLatestReport(link.dataset.latest);
}));
$('subject-tools').addEventListener('click', () => showSubjectTools($('subject-tools').getAttribute('aria-expanded') !== 'true'));
$('overview-subject-picker').addEventListener('change', event => { const code = event.target.value; if (code && openSubject(code)) event.target.value = ''; });
$('subject-back').addEventListener('click', () => go('overview'));
$('subject-switch-select').addEventListener('change', event => { if (event.target.value && event.target.value !== activeSubjectCode) openSubject(event.target.value); });
$('subject-chat-form').addEventListener('submit', event => {event.preventDefault(); sendSubjectChatMessage();});
$('subject-chat-input').addEventListener('input', event => updateCentralChatInputHeight(event.target));
$('subject-chat-input').addEventListener('keydown', event => {if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {event.preventDefault(); sendSubjectChatMessage();}});
$('overview-chat-form').addEventListener('submit', event => {event.preventDefault(); sendOverviewChatMessage();});
$('overview-chat-input').addEventListener('input', event => updateCentralChatInputHeight(event.target));
$('overview-chat-input').addEventListener('keydown', event => {if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {event.preventDefault(); sendOverviewChatMessage();}});
$('subject-generate-open').addEventListener('click', async () => {
  const subject = subjectByCode(activeSubjectCode); if (!subject) return;
  if (busy()) { go('generate'); notice('已有报告正在生成，请等待当前任务完成。'); return; }
  $('subject').value = subject.code; updateSubject(); go('generate');
  await startJob();
});
$('subject-word-open').addEventListener('click', () => go('reports'));
$('subject-charts-open').addEventListener('click', () => go('charts'));
$('sidebar-collapse').addEventListener('click', () => setLeftSidebarCollapsed(true));
$('sidebar-expand').addEventListener('click', () => setLeftSidebarCollapsed(false));
$('ai-sidebar-collapse').addEventListener('click', () => setAiSidebarCollapsed(true));
$('ai-sidebar-toggle').addEventListener('click', () => {$('ai-sidebar').classList.contains('open') ? closeAiSidebar() : openAiSidebar();});
$('ai-sidebar-close').addEventListener('click', closeAiSidebar);
$('ai-sidebar-backdrop').addEventListener('click', closeAiSidebar);
$('ai-grab-chart').addEventListener('click', () => {go('charts'); closeAiSidebar(); notice('选择一张图表，它会自动进入右侧 AI 助手。');});
$('ai-word-open').addEventListener('click', () => openWordEditorFromSidebar().catch(error => notice(error.message)));
$('ai-key-notice-close').addEventListener('click', () => {
  const keyNotice = $('ai-key-notice');
  const text = keyNotice?.dataset.serverNotice || '';
  try { if (text) localStorage.setItem(AI_NOTICE_DISMISS_KEY, text); } catch (error) { /* storage may be unavailable */ }
  if (keyNotice) keyNotice.hidden = true;
});
$('personal-key-form').addEventListener('submit', event => {
  event.preventDefault();
  const input = $('personal-key-input'), message = $('personal-key-message');
  const key = String(input.value || '').trim();
  if (!/^sk-[A-Za-z0-9_-]{16,}$/.test(key)) {
    message.textContent = 'Key 格式看起来不正确，应以 sk- 开头并至少 20 个字符。';
    message.className = 'quiet settings-error'; input.focus(); return;
  }
  setPersonalApiKey(key); input.value = ''; input.type = 'password'; $('toggle-personal-key').textContent = '显示';
  message.textContent = '个人 Key 已保存，只存在当前浏览器中。'; message.className = 'quiet settings-success';
  applyAiKeyUi({...(lastAiStatus || {}), provider: lastAiStatus?.provider || 'deepseek', model: lastAiStatus?.model || 'DeepSeek', configured: true});
  notice('个人 Key 已启用，后续 AI 请求将优先使用你的 Key。');
});
$('clear-personal-key').addEventListener('click', () => {
  setPersonalApiKey(''); $('personal-key-input').value = '';
  const message = $('personal-key-message'); message.textContent = '已清除个人 Key，恢复使用共享试用 Key。'; message.className = 'quiet';
  applyAiKeyUi(lastAiStatus || {configured: true});
  notice('已清除个人 Key。');
});
$('toggle-personal-key').addEventListener('click', () => {
  const input = $('personal-key-input'); const show = input.type === 'password'; input.type = show ? 'text' : 'password';
  $('toggle-personal-key').textContent = show ? '隐藏' : '显示';
});
window.addEventListener('message', event => {handleOfficeBridgePayload(event.data);});
document.addEventListener('click', event => {
  const target = event.target.closest('[data-route]');
  if (!target || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || target.target === '_blank') return;
  event.preventDefault(); go(target.dataset.route);
});
window.matchMedia('(max-width: 1120px)').addEventListener('change', () => {
  closeAiSidebar();
  setAiSidebarCollapsed(document.querySelector('.app-shell').classList.contains('ai-collapsed'), false);
});
window.addEventListener('popstate', () => { const next = parseAppPath(); if (bootstrap) updateRouteUi(next.route, false, false, next.subjectCode); });
setInterval(() => {if (busy()) renderElapsed();}, 1000);

setupSessions();
(async function init() {
  restoreLeftSidebarState();
  restoreAiSidebarState();
  try {
    bootstrap = await api('/api/bootstrap');
    $('university').textContent = `${bootstrap.university} · 学科发展分析`;
    $('report-count').textContent = bootstrap.report_count;
    $('subject').replaceChildren(...bootstrap.subjects.map(row => {const option = element('option', '', `${row.name} (${row.code})`); option.value = row.code; return option;}));
    $('subject').value = bootstrap.default_subject_code; $('subject').disabled = false; updateSubject();
    const launchPicker = $('overview-subject-picker');
    const launchPlaceholder = element('option', '', '选择学科'); launchPlaceholder.value = '';
    launchPicker.replaceChildren(launchPlaceholder, ...bootstrap.subjects.map(row => {const option = element('option', '', `${row.name} (${row.code})`); option.value = row.code; return option;}));
    launchPicker.disabled = false;
    $('subject-switch-select').replaceChildren(...bootstrap.subjects.map(row => {const option = element('option', '', `${row.name} (${row.code})`); option.value = row.code; return option;}));
    const fresh = new URLSearchParams(location.search).get('new') === '1';
    job = fresh && !['pending', 'running'].includes(bootstrap.latest_job?.status) ? null : bootstrap.latest_job;
    if (job) {$('subject').value = job.subject.code; updateSubject();}
    renderJob(); $('sample').disabled = false;
    const initialRoute = parseAppPath();
    updateRouteUi(initialRoute.route, false, true, initialRoute.subjectCode);
    schedulePoll();
    initializeAi();
    await refreshReportLibrary();
    await restoreReportSelection();
  } catch (error) {notice(`工作台未能初始化：${error.message}`);}
})();
