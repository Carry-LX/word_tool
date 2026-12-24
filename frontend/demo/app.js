'use strict';
const $ = id => document.getElementById(id);
const PAGE_META = {
  overview: {kicker: 'AGENT 工作台', title: '总览', description: '查看 Agent 状态、最近任务和各工作模块的入口。'},
  generate: {kicker: 'AGENT / RUN', title: '任务运行', description: '选择学科，启动任务并观察六个阶段的执行过程。'},
  charts: {kicker: 'AGENT / ARTIFACTS', title: '图表解析', description: '逐图查看真实数据、图表看点，并按需触发 AI 解读。'},
  reports: {kicker: 'AGENT / REPORTS', title: '报告审阅', description: '审阅完整分页、下载 Word、在线编辑并重新导出。'},
};
let activePage = 'overview';
let bootstrap, job = null, timer = null, current = null, samples = [], viewed = null, viewMode = 'pages', pageIndex = 0;
let generation = 0;
let followStage = true, selectedStage = null, resultKey = '', resultImageId = null;
let artifacts = [], selectedArtifactId = null, artifactListKey = '', lastArtifactCount = 0, artifactAiLoading = null;
let editorDoc = null, editorOriginal = new Map(), editorDirty = false, editorPages = [], editorPageIndex = 0, editorFinalizeToken = 0;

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
function busy() { return job && ['pending', 'running'].includes(job.status); }
function pageFromPath() { const first = location.pathname.replace(/^\/+|\/+$/g, '').split('/')[0]; return PAGE_META[first] ? first : 'overview'; }
function updateRouteUi(route, push = false, replace = false) {
  if (!PAGE_META[route]) route = 'overview';
  activePage = route;
  const meta = PAGE_META[route];
  $('page-kicker').textContent = meta.kicker; $('page-title').textContent = meta.title; $('page-description').textContent = meta.description;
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
  $('topbar-status').textContent = working ? 'Agent 正在执行' : '本机运行';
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
    $('artifact-list').replaceChildren(...list.map((item, index) => {
      const button = element('button', `artifact-item ${item.status}`);
      button.type = 'button'; button.dataset.artifactId = item.id; button.dataset.status = item.status;
      button.setAttribute('aria-pressed', String(item.id === selectedArtifactId));
      button.append(element('span', 'artifact-order', String(index + 1).padStart(2, '0')));
      const thumb = element('span', 'artifact-thumb');
      if (item.preview_url && item.status === 'generated') {
        const img = element('img'); img.src = item.preview_url; img.alt = ''; img.loading = 'lazy'; thumb.append(img);
      } else { thumb.classList.add('empty'); thumb.textContent = item.status === 'skipped' ? '跳过' : item.status === 'error' ? '失败' : '…'; }
      const copy = element('span', 'artifact-item-copy');
      const aiText = item.ai?.status === 'ready' ? ' · AI 已解读' : item.ai?.status === 'error' ? ' · AI 失败' : item.ai?.status === 'unavailable' ? ' · AI 未配置' : '';
      copy.append(element('strong', '', item.label || item.id), element('small', '', `${artifactTypeText(item.artifact_type)} · ${artifactStatusText(item.status)}${aiText}`));
      button.append(thumb, copy);
      button.addEventListener('click', () => { selectedArtifactId = item.id; artifactListKey = ''; renderArtifacts(); });
      return button;
    }));
  }
  document.querySelectorAll('.artifact-item').forEach(item => { const selected = item.dataset.artifactId === selectedArtifactId; item.classList.toggle('selected', selected); item.setAttribute('aria-pressed', String(selected)); });
  renderArtifactDetail();
}
function renderArtifactDetail() {
  const item = artifacts.find(row => row.id === selectedArtifactId) || artifacts[0];
  if (!item) return;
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
  box.replaceChildren(element('p', 'quiet', '点击后，AI 将只依据这张图的真实数据和口径，解释它展示了什么、有哪些关键发现以及如何理解。'));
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
function openDocumentEditor() {
  if (!job?.id || !job?.report) return;
  editorDoc = null; editorDirty = false; editorOriginal = new Map(); editorPages = []; editorPageIndex = 0;
  editorFinalizeToken += 1;
  $('editor-preview-stage').classList.remove('updating');
  $('editor-status').textContent = '正在读取 DOCX 文档…'; $('editor-version').textContent = '';
  $('editor-blocks').replaceChildren(); $('editor-preview-stage').dataset.empty = '正在生成真实分页预览…'; $('editor-page-image').removeAttribute('src'); $('save-document').disabled = true;
  if (!$('editor-dialog').open) $('editor-dialog').showModal();
  api(`/api/jobs/${job.id}/report/editor`).then(payload => {
    editorDoc = payload; renderEditor(payload); $('editor-status').textContent = '已加载真实 Word 分页与文字内容，可在右侧修改。';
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
  while (token === editorFinalizeToken && $('editor-dialog').open) {
    await new Promise(resolve => setTimeout(resolve, 800));
    if (token !== editorFinalizeToken) return;
    try {
      const latest = (await api(`/api/jobs/${job.id}`)).job;
      if (token !== editorFinalizeToken) return;
      job = latest; renderOverview(); currentLabel();
      const finalize = job.editor_finalize || {};
      if (finalize.version === version && finalize.status === 'ready') {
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
      if (finalize.version === version && finalize.status === 'error') {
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
  $('editor-dialog').close(); editorDoc = null; editorDirty = false;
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
  current = detail;
  currentLabel();
  $('current-pages').textContent = `${report.page_count} 页`;
  $('current-code').textContent = `${bootstrap.university} · ${report.code}`;
  $('current-name').textContent = report.name;
  $('current-meta').textContent = `${report.sources.join(' / ')} · ${report.chart_count} 张分析图`;
  $('current-tags').replaceChildren(...[...report.sources, ...(report.has_esi ? ['ESI 趋势'] : [])].map(text => element('span', '', text)));
  const cover = element('img'); cover.src = detail.pages[0]; cover.alt = `${report.name}报告首页`;
  $('current-cover').replaceChildren(cover); $('current-cover').disabled = false;
  $('preview').disabled = false; $('download').hidden = false; $('download').href = detail.docx_url;
  currentLabel(); updateEditButton(); renderOverview();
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
$('artifact-analyze').addEventListener('click', analyzeSelectedArtifact);
$('edit-docx').addEventListener('click', openDocumentEditor);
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
document.addEventListener('click', event => {
  const target = event.target.closest('[data-route]');
  if (!target || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || target.target === '_blank') return;
  event.preventDefault(); go(target.dataset.route);
});
window.addEventListener('popstate', () => updateRouteUi(pageFromPath(), false));
setInterval(() => {if (busy()) renderElapsed();}, 1000);

(async function init() {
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
    await sampleReports(); schedulePoll();
  } catch (error) {notice(`工作台未能初始化：${error.message}`);}
})();
