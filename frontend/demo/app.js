'use strict';
const $ = id => document.getElementById(id);
const LEFT_SIDEBAR_KEY = 'word-tool-left-sidebar-collapsed';
const AI_SIDEBAR_KEY = 'word-tool-ai-sidebar-collapsed';
const PAGE_META = {
  overview: {kicker: 'AGENT 工作台', title: '总览', description: '查看 Agent 状态、最近任务和各工作模块的入口。'},
  generate: {kicker: 'AGENT / RUN', title: '任务运行', description: '选择学科，启动任务并观察六个阶段的执行过程。'},
  charts: {kicker: 'AGENT / ARTIFACTS', title: '图表解析', description: '逐图查看真实数据与看点，并在右侧 AI 助手继续追问。'},
  reports: {kicker: 'AGENT / REPORTS', title: '报告审阅', description: '审阅完整分页、在线修改 Word，并选中文字交给右侧 AI 助手。'},
};
let activePage = 'overview';
let bootstrap, job = null, timer = null, current = null, samples = [], viewed = null, viewMode = 'pages', pageIndex = 0;
let generation = 0;
let followStage = true, selectedStage = null, resultKey = '', resultImageId = null;
let artifacts = [], selectedArtifactId = null, artifactListKey = '', lastArtifactCount = 0, artifactAiLoading = null;
let editorDoc = null, editorOriginal = new Map(), editorDirty = false, editorPages = [], editorPageIndex = 0, editorFinalizeToken = 0;
let officeEditor = null, officeSessionId = null, officePollToken = 0, officeScriptPromise = null;
let aiMessages = [], aiPending = false, fallbackWordSelection = '', officePluginReady = false;
let aiContext = {chartId: null, chartLabel: '', wordKind: '', wordText: '', wordSource: '', wordAssetId: '', wordImageUrl: '', wordWidth: 0, wordHeight: 0, wordMatchedArtifactId: '', wordMatchedLabel: ''};
let lastOfficeSelectionKey = '', pendingOfficeSelectionKey = '', officeImageCache = new Map();

async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 409 && data.job) { job = data.job; renderJob(); schedulePoll(); }
    throw new Error(data.error || '请求失败，请稍后重试。');
  }
  return data;
}
function notice(message) { $('notice').hidden = !message; $('notice').textContent = message || ''; }
function element(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; }
function updateAiScope() {
  const scope = $('ai-scope'); if (!scope) return;
  const report = current || job?.report || bootstrap?.latest_job?.report;
  if (report) scope.textContent = `当前报告：${report.name || report.code}`;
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
  aiContext.wordImageUrl = metadata.url || `/api/jobs/${job?.id || ''}/word-selections/${metadata.asset_id}`;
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
  if (!chips.length) chips.push(element('span', 'ai-context-empty', '还没引用材料。点上方“选图表”或“打开 Word”，选中的文字或图片会自动进入这里。'));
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
  else suggestions = ['这份报告的核心结论是什么', '有哪些关键数字值得关注', '给我一个三点摘要'];
  box.replaceChildren(...suggestions.map(text => {
    const button = element('button', 'ai-suggestion', text); button.type = 'button';
    button.addEventListener('click', () => sendAiMessage(text)); return button;
  }));
}
function renderAiMessages() {
  const box = $('ai-messages'); if (!box) return;
  if (!aiMessages.length) {
    const empty = element('div', 'ai-empty');
    empty.append(element('span', 'ai-empty-mark', '✦'), element('h3', '', '围绕当前报告提问'),
      element('p', '', '在“图表解析”选择一张图，或在 Word 编辑器里选中文字、图片，这里会自动带入上下文。'));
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
  $('ai-send').disabled = aiPending;
  $('ai-send').textContent = aiPending ? '回答中…' : '发送';
}
function updateAiInputHeight() {
  const input = $('ai-input'); input.style.height = 'auto'; input.style.height = `${Math.min(Math.max(input.scrollHeight, 58), 150)}px`;
}
function openAiSidebar() {
  if (!window.matchMedia('(max-width: 980px)').matches) { setAiSidebarCollapsed(false); return; }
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
  if (!job?.id || !image?.src) return null;
  const cacheKey = simpleTextHash(image.src);
  if (officeImageCache.has(cacheKey)) return officeImageCache.get(cacheKey);
  try {
    const metadata = await api(`/api/jobs/${job.id}/report/word-selection-image`, {src: image.src, width: image.width, height: image.height});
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
  if (payload.command !== 'aiSelection') return payload;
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
  if (!(job?.id && job?.status === 'success' && job?.report)) {
    notice('当前没有可编辑的 Word。请先在“任务运行”生成一份报告。'); return;
  }
  if (!current || current.id !== job.report.id) {
    try { await showCurrent(job.report); }
    catch (error) { notice(error.message); return; }
  }
  notice('正在打开 Word 编辑器…');
  await openOnlyOfficeEditor();
  if (!$('office-workspace').hidden || !$('editor-dialog').hidden) notice('');
  else notice('Word 编辑器未能打开，请稍后重试。');
}
async function returnToWordSource() { await openWordEditorFromSidebar(); }
async function sendAiMessage(messageOverride) {
  if (aiPending) return;
  const input = $('ai-input');
  const message = String(messageOverride === undefined ? input.value : messageOverride).trim();
  if (!message) { input.focus(); return; }
  const history = aiMessages.filter(item => item.role === 'user' || item.status === 'ready').slice(-10).map(item => ({role: item.role, content: item.content}));
  input.value = '';
  updateAiInputHeight();
  aiMessages.push({role: 'user', content: message, status: 'ready'});
  const pending = {role: 'assistant', content: '正在阅读当前报告与引用材料', status: 'pending'};
  aiMessages.push(pending); aiPending = true; updateAiFormState(); renderAiMessages();
  const context = {
    page: activePage,
    job_id: job?.id || '',
    report_id: current?.id || job?.report?.id || '',
    artifact_id: aiContext.chartId || '',
    word_selection: aiContext.wordKind === 'text' ? (aiContext.wordText || '') : '',
    word_image: aiContext.wordKind === 'image' && aiContext.wordAssetId ? {asset_id: aiContext.wordAssetId} : null,
  };
  try {
    const response = await api('/api/ai/chat', {message, history, context});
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
    aiPending = false; updateAiFormState(); renderAiMessages();
    if (aiMessages.length > 40) aiMessages = aiMessages.slice(-40);
  }
}
async function initializeAi() {
  renderAiContext(); renderAiMessages(); updateAiFormState(); updateAiInputHeight();
  try {
    const status = await api('/api/ai/status');
    $('ai-model-note').textContent = status.configured ? `${status.provider} · ${status.model} · 模型已配置` : (status.reason || '模型尚未配置');
  } catch (error) { $('ai-model-note').textContent = '模型状态读取失败'; }
}
function busy() { return job && ['pending', 'running'].includes(job.status); }
function setAiSidebarCollapsed(collapsed, persist = true) {
  const shell = document.querySelector('.app-shell'); if (!shell) return;
  shell.classList.toggle('ai-collapsed', !!collapsed);
  $('ai-sidebar-collapse').setAttribute('aria-expanded', String(!collapsed));
  $('ai-sidebar-toggle').setAttribute('aria-expanded', window.matchMedia('(max-width: 980px)').matches ? 'false' : String(!collapsed));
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
function pageFromPath() { const first = location.pathname.replace(/^\/+|\/+$/g, '').split('/')[0]; return PAGE_META[first] ? first : 'overview'; }
function updateRouteUi(route, push = false, replace = false) {
  if (!PAGE_META[route]) route = 'overview';
  activePage = route;
  const meta = PAGE_META[route];
  document.title = `${meta.title} · 学科报告 Agent`;
  document.querySelectorAll('.app-page').forEach(page => { page.hidden = page.dataset.page !== route; });
  document.querySelectorAll('.nav-item').forEach(item => { const active = item.dataset.route === route; item.classList.toggle('active', active); if (active) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current'); });
  if (push) { const path = route === 'overview' ? '/overview' : `/${route}`; if (location.pathname !== path) history.pushState({route}, '', path); }
  else if (replace) { const path = route === 'overview' ? '/overview' : `/${route}`; if (location.pathname !== path) history.replaceState({route}, '', path); }
  if (route === 'generate') renderStageResult();
  if (route === 'charts') renderArtifacts();
  if (route === 'reports') updateEditButton();
  window.scrollTo(0, 0);
}
function go(route) { updateRouteUi(route, true); }
function jobStatusText(status) { return ({pending: '等待中', running: '执行中', success: '已完成', error: '需处理'}[status] || '待命'); }
function renderOverview() {
  if (!bootstrap || !$('overview-subject-count')) return;
  $('overview-subject-count').textContent = bootstrap.subjects.length;
  $('overview-sample-count').textContent = bootstrap.sample_pool_count;
  const latest = job || bootstrap.latest_job;
  const status = latest?.status || 'idle';
  const working = ['pending', 'running'].includes(status);
  const artifactList = Array.isArray(latest?.artifacts) ? latest.artifacts : [];
  const generatedCount = artifactList.filter(item => item.status === 'generated').length;
  $('sidebar-agent-status').textContent = working ? `正在执行 · ${generatedCount} 个节点` : status === 'success' ? '最近任务已完成' : status === 'error' ? '最近任务需处理' : '待命';
  $('overview-agent-state').textContent = working ? '执行中' : status === 'success' ? '已就绪' : status === 'error' ? '需处理' : '待命';
  $('overview-agent-desc').textContent = working
    ? (artifactList.length ? `已生成 ${generatedCount} 个图表节点，Agent 仍在继续执行后续阶段。` : 'Agent 正在执行流程，可前往“任务运行”查看实时阶段。')
    : status === 'success' ? `最近完成：${latest.subject.name}${latest.report ? `，共 ${latest.report.page_count} 页` : ''}。`
    : status === 'error' ? (latest.error || '最近任务未完成，请前往“任务运行”查看运行记录。') : '选择学科后，Agent 将依次运行六个阶段。';
  $('overview-chart-count').textContent = artifactList.length || '0';
  const badge = $('overview-latest-badge');
  badge.textContent = jobStatusText(status); badge.className = `badge ${status}`;
  if (latest) {
    $('overview-latest-subject').textContent = `${latest.subject.name}（${latest.subject.code}）`;
    $('overview-latest-meta').textContent = latest.report ? `${latest.report.sources.join(' / ') || '报告'} · ${latest.report.chart_count} 张分析图 · ${artifactList.length} 个图表/表格节点` : `任务状态：${jobStatusText(status)}`;
    $('overview-latest-pages').textContent = latest.report?.page_count || '—';
    $('overview-latest-artifacts').textContent = artifactList.length || '—';
  } else {
    $('overview-latest-subject').textContent = '还没有生成任务'; $('overview-latest-meta').textContent = '选择一个学科开始第一份报告。';
    $('overview-latest-pages').textContent = '—'; $('overview-latest-artifacts').textContent = '—';
  }
}
function currentLabel() {
  if (!current) return;
  const isThisJob = job?.status === 'success' && job.report?.id === current.id;
  $('current-label').textContent = current.origin === 'current' ? (isThisJob ? '本次生成' : '上次生成') : '已验收报告示例';
  $('current-label').className = `label ${isThisJob ? 'current' : ''}`;
  const updating = isThisJob && job?.editor_finalize?.status === 'updating';
  $('current-status').textContent = current.origin === 'current' ? (isThisJob ? (updating ? '已保存修改，正在后台更新真实分页预览…' : '本次真实运行结果 · 页面检查通过') : '此前运行结果 · 可预览并下载') : '历史已验收结果 · 可打开完整页面检查';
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
  $('start').disabled = !!busy(); $('subject').disabled = !!busy();
  $('start').querySelector('span').textContent = busy() ? '正在生成报告…' : '开始生成报告';
  $('activity-icon').textContent = job?.status === 'success' ? '✓' : job?.status === 'error' ? '!' : '→';
  $('activity-title').textContent = active ? active.name : job?.status === 'success' ? '报告已生成并完成页面检查' : job?.status === 'error' ? '本次生成未完成' : '准备开始';
  $('activity-message').textContent = job?.status === 'error' ? job.error : active ? active.message : job?.status === 'success' ? `${job.subject.name} · 可在下方预览并下载 Word` : '选定学科后，点击左侧按钮运行。';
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
  const list = Array.isArray(job?.artifacts) ? job.artifacts : [];
  artifacts = list;
  const panel = $('artifact-explorer');
  if (!list.length) { panel.hidden = true; if ($('charts-empty')) $('charts-empty').hidden = false; selectedArtifactId = null; artifactListKey = ''; lastArtifactCount = 0; return; }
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
  const key = JSON.stringify([job?.id, list.map(item => [item.id, item.status, item.ai?.status])]);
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
  if (activePage === 'charts') setAiChartContext(item);
  $('artifact-detail-type').textContent = artifactTypeText(item.artifact_type);
  $('artifact-detail-title').textContent = item.label || item.id;
  $('artifact-detail-index').textContent = `节点 ${String(item.order || (artifacts.indexOf(item) + 1)).padStart(2, '0')} / ${artifacts.length}`;
  const image = $('artifact-image'), placeholder = $('artifact-image-placeholder');
  if (item.preview_url && item.status === 'generated') {
    image.src = item.preview_url; image.alt = `${item.label || item.id}预览`; image.hidden = false; placeholder.hidden = true;
  } else {
    image.removeAttribute('src'); image.hidden = true; placeholder.hidden = false;
    placeholder.textContent = item.status === 'skipped' ? (item.message || '该图表数据条件不满足，已跳过') : item.status === 'error' ? (item.message || '图表生成失败') : '图表绘制中，请稍候…';
  }
  $('artifact-summary').textContent = item.summary || '该素材尚未生成数据摘要。';
  $('artifact-highlights').replaceChildren(...(item.highlights || []).map(text => element('li', '', text)));
  const data = item.data_preview || {};
  const head = element('thead'), headRow = element('tr');
  (data.columns || []).forEach(column => headRow.append(element('th', '', column))); head.append(headRow);
  const body = element('tbody');
  (data.rows || []).forEach(row => { const tr = element('tr'); row.forEach(value => tr.append(element('td', '', String(value)))); body.append(tr); });
  $('artifact-data-table').replaceChildren(head, body);
  $('artifact-data-count').textContent = data.row_count ? `（共 ${data.row_count} 行，展示前 ${Math.min(data.row_count, (data.rows || []).length)} 行）` : '';
  const ai = item.ai || {status: 'not_requested'};
  const analyzing = artifactAiLoading === item.id;
  $('artifact-ai-status').textContent = analyzing ? 'AI 正在解析…' : ai.status === 'ready' ? `已生成${ai.model ? ` · ${ai.model}` : ''}` : ai.status === 'unavailable' ? '暂不可用' : ai.status === 'error' ? '解析失败' : '尚未生成';
  const analyzeButton = $('artifact-analyze');
  analyzeButton.disabled = analyzing || item.status !== 'generated';
  analyzeButton.textContent = analyzing ? '正在解析…' : ai.status === 'ready' ? '重新解析' : 'AI 解析这张图';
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
  box.replaceChildren(element('p', 'quiet', '可以点击“在右侧提问”围绕这张图继续问答，或点击“AI 解析这张图”生成结构化解读。'));
}
function askAiAboutSelectedArtifact() {
  const item = artifacts.find(row => row.id === selectedArtifactId) || artifacts[0];
  if (!item || item.status !== 'generated') return;
  setAiChartContext(item);
  focusAiInput();
}
async function analyzeSelectedArtifact() {
  if (!job?.id || !selectedArtifactId || artifactAiLoading) return;
  const artifactId = selectedArtifactId;
  artifactAiLoading = artifactId; renderArtifacts();
  try {
    await api(`/api/jobs/${job.id}/artifacts/${encodeURIComponent(artifactId)}/analyze`, {force: false});
    job = (await api(`/api/jobs/${job.id}`)).job; artifactListKey = ''; renderJob();
  } catch (error) { notice(`AI 解析失败：${error.message}`); }
  finally { artifactAiLoading = null; renderArtifacts(); }
}
function updateEditButton() {
  const canEdit = !!(job?.id && job?.status === 'success' && job?.report && current && current.id === job.report.id);
  $('edit-docx').hidden = !canEdit;
}
function showReportWorkspace(mode) {
  $('review').hidden = mode !== 'review';
  $('office-workspace').hidden = mode !== 'office';
  $('editor-dialog').hidden = mode !== 'editor';
  document.querySelector('.app-shell').classList.toggle('editor-open', mode === 'office' || mode === 'editor');
  updateAiWordAction();
}
function openDocumentEditor() {
  if (!job?.id || !job?.report) return;
  editorDoc = null; editorDirty = false; editorOriginal = new Map(); editorPages = []; editorPageIndex = 0;
  fallbackWordSelection = ''; officePluginReady = false;
  editorFinalizeToken += 1;
  $('editor-preview-stage').classList.remove('updating');
  $('editor-status').textContent = '正在读取 DOCX 文档…'; $('editor-version').textContent = '';
  $('editor-blocks').replaceChildren(); $('editor-preview-stage').dataset.empty = '正在生成真实分页预览…'; $('editor-page-image').removeAttribute('src'); $('save-document').disabled = true;
  showReportWorkspace('editor'); $('editor-dialog').focus();
  api(`/api/jobs/${job.id}/report/editor`).then(payload => {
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
  while (token === editorFinalizeToken && !$('editor-dialog').hidden) {
    await new Promise(resolve => setTimeout(resolve, 800));
    if (token !== editorFinalizeToken) return;
    try {
      const latest = (await api(`/api/jobs/${job.id}`)).job;
      if (token !== editorFinalizeToken) return;
      job = latest; renderOverview(); currentLabel();
      const finalize = job.editor_finalize || {};
      if (finalize.version >= version && finalize.status === 'ready') {
        if (job.report) await showCurrent(job.report);
        if (token !== editorFinalizeToken) return;
        const payload = await api(`/api/jobs/${job.id}/report/editor`);
        if (token !== editorFinalizeToken) return;
        const hasUnsavedInput = editorDirty;
        editorDoc = payload;
        if (hasUnsavedInput) {
          editorPages = Array.isArray(payload.page_urls) ? payload.page_urls : [];
          editorPageIndex = 0; renderEditorPreview();
          $('editor-preview-stage').classList.remove('updating');
          $('editor-status').textContent = `已保存为 v${version}，真实分页预览已更新；右侧还有未保存修改。`;
        } else {
          renderJob(); renderEditor(payload);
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
  if (!job?.id || !editorDoc) return;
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
    const response = await api(`/api/jobs/${job.id}/report/editor/save`, {edits});
    job = response.job; editorDoc = response.document; editorDirty = false;
    if (job.report) await showCurrent(job.report);
    renderJob(); renderEditor(response.document);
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
async function pollOfficeFinalize(jobId, version) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    await waitMilliseconds(900);
    if (!job || job.id !== jobId) return;
    try {
      const latest = (await api(`/api/jobs/${jobId}`)).job;
      if (!job || job.id !== jobId) return;
      job = latest; renderOverview(); currentLabel();
      const finalize = job.editor_finalize || {};
      if (finalize.version === version && finalize.status === 'ready') {
        if (job.report) await showCurrent(job.report);
        renderJob(); notice(`OnlyOffice 已保存为 v${finalize.version}，真实分页预览已更新。`);
        return;
      }
      if (finalize.version === version && finalize.status === 'error') {
        notice(`OnlyOffice 已保存但分页预览更新失败：${finalize.error || '未知错误'}`);
        return;
      }
    } catch (error) { /* background finalize is still running */ }
  }
}
async function openOnlyOfficeEditor() {
  if (!job?.id || !job?.report) return;
  if (officeEditor) destroyOnlyOfficeEditor();
  officePollToken += 1; const token = officePollToken;
  $('office-status').textContent = '正在连接 OnlyOffice 文档服务…';
  $('office-save').disabled = true;
  showReportWorkspace('office');
  resetOnlyOfficeHost();
  try {
    const response = await api(`/api/jobs/${job.id}/report/office/config`);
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
  if (!job?.id || !officeSessionId) return;
  const jobId = job.id, sessionId = officeSessionId;
  officePollToken += 1; const token = officePollToken;
  const startedAt = Date.now();
  $('office-save').disabled = true; $('office-status').textContent = '正在请求 OnlyOffice 保存当前文档…';
  try {
    await api(`/api/jobs/${jobId}/report/office/forcesave`, {session_id: sessionId});
    let lastSave = null;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && token === officePollToken) {
      await waitMilliseconds(600);
      const session = await api(`/api/jobs/${jobId}/report/office/session/${sessionId}`);
      if (session.last_error) throw new Error(session.last_error.message || 'OnlyOffice 保存失败');
      if (session.last_save && Date.parse(session.last_save.at) >= startedAt - 1500) { lastSave = session.last_save; break; }
    }
    if (!lastSave) throw new Error('等待 OnlyOffice 保存回调超时');
    try { await api(`/api/jobs/${jobId}/report/office/session/${sessionId}/finish`, {}); } catch (error) { /* duplicate close callback is deduplicated by content hash */ }
    destroyOnlyOfficeEditor(); showReportWorkspace('review');
    job = (await api(`/api/jobs/${jobId}`)).job; renderOverview(); currentLabel();
    if (lastSave.changed) {
      if (job.report) await showCurrent(job.report);
      renderJob();
      notice(`OnlyOffice 已保存为 v${lastSave.version}，真实分页预览正在后台更新。`);
      pollOfficeFinalize(jobId, lastSave.version);
    } else { renderJob(); notice('文档没有新的修改。'); }
  } catch (error) {
    $('office-status').textContent = `保存失败：${error.message}`; $('office-save').disabled = false; notice(`OnlyOffice 保存失败：${error.message}`);
  }
}
async function closeOnlyOfficeEditor() {
  const jobId = job?.id, sessionId = officeSessionId;
  officePollToken += 1; const token = officePollToken;
  destroyOnlyOfficeEditor(); showReportWorkspace('review');
  if (!jobId || !sessionId) return;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await waitMilliseconds(600);
    if (token !== officePollToken) return;
    try {
      const session = await api(`/api/jobs/${jobId}/report/office/session/${sessionId}`);
      if (session.last_error) { notice(`OnlyOffice 保存失败：${session.last_error.message || '未知错误'}`); return; }
      if (session.last_save) {
        if (session.last_save.changed) {
          job = (await api(`/api/jobs/${jobId}`)).job; renderOverview(); currentLabel();
          if (job.report) await showCurrent(job.report);
          renderJob(); notice(`OnlyOffice 已保存为 v${session.last_save.version}，真实分页预览正在后台更新。`);
          pollOfficeFinalize(jobId, session.last_save.version);
        }
        return;
      }
    } catch (error) { /* close callback may still be in flight */ }
  }
}
function renderStageResult() {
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
    jump.addEventListener('click', () => go('charts'));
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
  let seconds = job?.started_at ? Math.max(0, Math.floor(((job.finished_at ? Date.parse(job.finished_at) : Date.now()) - Date.parse(job.started_at)) / 1000)) : 0;
  $('elapsed').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
async function showCurrent(report) {
  const detail = await api(`/api/reports/${report.id}`);
  const reportChanged = !!current && current.id !== detail.id;
  current = detail;
  if (reportChanged) resetAiContext();
  currentLabel();
  $('current-pages').textContent = `${report.page_count} 页`;
  $('current-code').textContent = `${bootstrap.university} · ${report.code}`;
  $('current-name').textContent = report.name;
  $('current-meta').textContent = `${report.sources.join(' / ')} · ${report.chart_count} 张分析图`;
  $('current-tags').replaceChildren(...[...report.sources, ...(report.has_esi ? ['ESI 趋势'] : [])].map(text => element('span', '', text)));
  const cover = element('img'); cover.src = detail.pages[0]; cover.alt = `${report.name}报告首页`;
  $('current-cover').replaceChildren(cover); $('current-cover').disabled = false;
  $('preview').disabled = false; $('download').hidden = false; $('download').href = detail.docx_url;
  currentLabel(); updateEditButton(); renderOverview(); updateAiScope();
}
async function sampleReports() {
  $('sample').disabled = true;
  try {
    const result = await api('/api/sample', {count: bootstrap.sample_count, exclude: samples.map(row => row.id)});
    samples = result.reports;
    $('sample-rule').textContent = result.rule;
    $('sample-pool').textContent = `从 ${result.pool_size} 份完整报告中随机抽取 ${samples.length} 份 · 点击可查看全部页面`;
    $('samples').replaceChildren(...samples.map(report => {
      const button = element('button', 'sample-card'); button.dataset.reportId = report.id;
      button.setAttribute('aria-label', `预览${report.name}，${report.page_count}页`);
      const thumbnail = element('div', 'sample-thumb');
      const cover = element('img'); cover.src = `/api/files/${report.id}/page/0`; cover.alt = `${report.name}报告首页`; cover.loading = 'lazy';
      thumbnail.append(cover);
      button.append(thumbnail, element('h4', '', report.name), element('p', '', `${report.page_count} 页 · ${report.sources.length} 个榜单 · ${report.origin === 'current' ? '本次生成' : '历史抽查'}`));
      button.addEventListener('click', () => openViewer(report)); return button;
    }));
  } finally { $('sample').disabled = false; }
}
function schedulePoll() { clearTimeout(timer); if (busy()) timer = setTimeout(pollJob, 900); }
async function pollJob() {
  try {
    job = (await api(`/api/jobs/${job.id}`)).job; renderJob();
    if (job.status === 'success') {
      await showCurrent(job.report); await sampleReports();
      const rows = await api('/api/reports'); $('report-count').textContent = rows.reports.length;
    } else if (job.status === 'error') notice(job.error);
  } catch (error) { notice(`进度连接暂时中断：${error.message} 页面会继续尝试读取本次任务。`); }
  schedulePoll();
}
async function startJob() {
  if (busy()) return;
  notice(''); $('start').disabled = true;
  followStage = true; resultImageId = null; resultKey = '';
  aiMessages = []; aiPending = false; updateAiFormState(); renderAiMessages(); resetAiContext();
  artifacts = []; selectedArtifactId = null; artifactListKey = ''; lastArtifactCount = 0; $('artifact-explorer').hidden = true;
  try {
    job = (await api('/api/jobs', {subject_code: $('subject').value})).job;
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
    $('viewer-origin').textContent = report.origin === 'current' ? '本次生成' : '历史已验收报告';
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
$('subject').addEventListener('change', () => {updateSubject(); if (job && !busy()) {job = null; renderJob(); notice('');}});
$('follow-stage').addEventListener('click', () => {followStage = !followStage; resultKey = ''; resultImageId = null; renderStageResult();});
$('start').addEventListener('click', startJob);
$('sample').addEventListener('click', () => sampleReports().catch(error => notice(error.message)));
$('preview').addEventListener('click', () => current && openViewer(current));
$('current-cover').addEventListener('click', () => current && openViewer(current));
$('close-viewer').addEventListener('click', () => $('viewer').close());
$('artifact-select').addEventListener('change', event => {selectedArtifactId = event.target.value; renderArtifacts();});
$('artifact-prev').addEventListener('click', () => stepArtifact(-1));
$('artifact-next').addEventListener('click', () => stepArtifact(1));
$('artifact-ask-ai').addEventListener('click', askAiAboutSelectedArtifact);
$('artifact-analyze').addEventListener('click', analyzeSelectedArtifact);
$('edit-docx').addEventListener('click', openOnlyOfficeEditor);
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
$('sidebar-collapse').addEventListener('click', () => setLeftSidebarCollapsed(true));
$('sidebar-expand').addEventListener('click', () => setLeftSidebarCollapsed(false));
$('ai-sidebar-collapse').addEventListener('click', () => setAiSidebarCollapsed(true));
$('ai-sidebar-toggle').addEventListener('click', () => {$('ai-sidebar').classList.contains('open') ? closeAiSidebar() : openAiSidebar();});
$('ai-sidebar-close').addEventListener('click', closeAiSidebar);
$('ai-sidebar-backdrop').addEventListener('click', closeAiSidebar);
$('ai-grab-chart').addEventListener('click', () => {go('charts'); closeAiSidebar(); notice('选择一张图表，它会自动进入右侧 AI 助手。');});
$('ai-word-open').addEventListener('click', () => openWordEditorFromSidebar().catch(error => notice(error.message)));
window.addEventListener('message', event => {handleOfficeBridgePayload(event.data);});
window.matchMedia('(max-width: 980px)').addEventListener?.('change', event => {if (!event.matches) closeAiSidebar();});
document.addEventListener('click', event => {
  const target = event.target.closest('[data-route]');
  if (!target || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || target.target === '_blank') return;
  event.preventDefault(); go(target.dataset.route);
});
window.addEventListener('popstate', () => updateRouteUi(pageFromPath(), false));
setInterval(() => {if (busy()) renderElapsed();}, 1000);

(async function init() {
  restoreLeftSidebarState();
  restoreAiSidebarState();
  try {
    bootstrap = await api('/api/bootstrap');
    $('university').textContent = `${bootstrap.university} · 学科发展分析`;
    $('report-count').textContent = bootstrap.report_count;
    $('subject').replaceChildren(...bootstrap.subjects.map(row => {const option = element('option', '', `${row.name} (${row.code})`); option.value = row.code; return option;}));
    $('subject').value = bootstrap.default_subject_code; $('subject').disabled = false; updateSubject();
    const fresh = new URLSearchParams(location.search).get('new') === '1';
    job = fresh && !['pending', 'running'].includes(bootstrap.latest_job?.status) ? null : bootstrap.latest_job;
    if (job) {$('subject').value = job.subject.code; updateSubject();}
    renderJob(); $('sample').disabled = false;
    updateRouteUi(pageFromPath(), false, true);
    const rows = (await api('/api/reports')).reports;
    const example = job?.report || rows.find(row => row.code === bootstrap.default_subject_code) || rows[0];
    if (example) await showCurrent(example);
    await initializeAi();
    await sampleReports(); schedulePoll();
  } catch (error) {notice(`工作台未能初始化：${error.message}`);}
})();
