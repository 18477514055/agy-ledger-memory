/**
 * 统一「台账工作台」MCP App 前端脚本（v2.0.0 · 基于 @modelcontextprotocol/ext-apps）
 *
 * 完整对齐原 DSH v1.7.0 看板与设置面板体验：
 * - 六类核心记忆分页搜索、目录过滤、卡片结构化字段表单编辑（保留未知补充字段）
 * - 活跃台账支持整份编辑与按 ## 章节无损局部编辑
 * - 严格内存级草稿守卫（最多 24 份、上限 2,000,000 字符，超限不驱逐、支持下载草稿）
 * - G4 四大只读回溯视图：归档只读浏览 / 胶囊与交接只读浏览 / 活动日志五视图分页 / 被压段路标面板
 * - 原则审批（App-Only 物理防线）与 10 分钟限时授权窗口
 * - 四页设置面板（44+ 原 DSH 键名，支持 tiers 档位控件）+「推送到所有对话」广播 + 扩展记忆管理
 */
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "agy-ledger-workbench", version: "2.0.0" }, {});

const MAX_DRAFT_COUNT = 24;
const MAX_DRAFT_TOTAL_CHARS = 2_000_000;

const KNOWN_CARD_KEYS = {
  decisions: ["状态", "日期", "星级", "依据"],
  goals: ["状态", "父目标", "关键结果", "教训", "更新于"],
  lessons: ["类型", "分类", "现象", "根因", "出处", "正解", "适用范围", "时间"],
};

const state = {
  viewMode: "workbench", // workbench | checkpoint
  activeTab: "board", // board | archive | capsules | logs | shadowed | principles | settings
  settingsPage: "general", // general | injection | extensions | advanced
  bootstrap: null,
  projectRoot: null,
  kindFilter: "all",
  searchQuery: "",
  searchPage: 1,
  searchTotalPages: 1,
  searchTotal: 0,
  items: [],
  selectedItem: null,
  drafts: new Map(),
  previewText: "",
  proposals: [],
  authWindow: { active: false },
  checkpointData: null,
  // G4 四大只读视图状态
  archiveList: null,
  selectedArchiveFile: null,
  capsulesData: null,
  selectedCapsuleFile: null,
  logView: "audit",
  logQuery: "",
  logCursor: 0,
  logData: null,
  shadowedData: null,
  // Phase 3 大记忆地图与共用意见暂存状态
  mapOverview: null,
  mapOpinions: [],
  mapAudit: null,
  mapQuery: "",
  mapAsOf: "",
  mapQueryResult: null,
  mapExpand: null,
  mapSelectedThreadId: null,
  statusMsg: null,
  canSendMessage: false,
};

const rootEl = document.getElementById("app");

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function setStatus(msg, isErr = false) {
  state.statusMsg = msg ? { text: msg, isErr } : null;
  render();
}

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(2)} MB`;
}

function draftSizeOf(d) {
  if (!d) return 0;
  return (
    String(d.title || "").length +
    String(d.body || "").length +
    String(d.extraFieldsText || "").length +
    JSON.stringify(d.formFields || {}).length
  );
}

function totalDraftChars() {
  let sum = 0;
  for (const d of state.drafts.values()) sum += draftSizeOf(d);
  return sum;
}

async function callAppTool(name, args = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  if (res?.structuredContent) return res.structuredContent;
  const txt = res?.content?.[0]?.text;
  if (txt) {
    try {
      return JSON.parse(txt);
    } catch {
      return { ok: !res.isError, text: txt };
    }
  }
  return { ok: !res?.isError };
}

async function refreshBootstrap(projectRoot = state.projectRoot) {
  const boot = await callAppTool("app_workbench_bootstrap", projectRoot ? { projectRoot } : {});
  state.bootstrap = boot;
  state.projectRoot = boot.activeProjectRoot || projectRoot || null;
  state.authWindow = boot.principleAuthWindow || { active: false };
  if (state.projectRoot) {
    await Promise.all([refreshList(), refreshPrinciples()]);
  }
  render();
}

async function refreshList() {
  if (!state.projectRoot) return;
  if (state.searchQuery.trim()) {
    const res = await callAppTool("app_workbench_search", {
      projectRoot: state.projectRoot,
      query: state.searchQuery.trim(),
      page: state.searchPage,
      pageSize: 20,
    });
    state.searchTotal = res.total || 0;
    state.searchTotalPages = res.totalPages || 1;
    state.items = (res.items || []).map((x) => ({
      kind: x.kind,
      key: x.key,
      title: x.title,
      snippet: x.snippet,
      score: x.score,
      isDeprecated: x.isDeprecated,
    }));
  } else {
    state.searchTotal = 0;
    state.searchTotalPages = 1;
    const res = await callAppTool("app_workbench_list", {
      projectRoot: state.projectRoot,
      kind: state.kindFilter,
    });
    state.items = res.items || [];
  }
  render();
}

async function refreshPrinciples() {
  const res = await callAppTool("app_principles_list", state.projectRoot ? { projectRoot: state.projectRoot } : {});
  state.proposals = res.proposals || [];
  state.authWindow = res.authWindow || { active: false };
  render();
}

async function refreshArchiveView() {
  if (!state.projectRoot) return;
  state.archiveList = await callAppTool("app_workbench_archive_list", { projectRoot: state.projectRoot });
  render();
}

async function refreshCapsulesView() {
  if (!state.projectRoot) return;
  state.capsulesData = await callAppTool("app_workbench_capsules_list", { projectRoot: state.projectRoot });
  render();
}

async function refreshLogsView(cursor = 0) {
  if (!state.projectRoot) return;
  state.logCursor = cursor;
  state.logData = await callAppTool("app_workbench_activity_logs", {
    projectRoot: state.projectRoot,
    view: state.logView,
    cursor,
    query: state.logQuery.trim() || undefined,
  });
  render();
}

async function refreshShadowedView() {
  const cid = state.bootstrap?.activeConversationId || undefined;
  state.shadowedData = await callAppTool("app_workbench_shadowed_index", cid ? { conversationId: cid } : {});
  render();
}

async function openReadOnlyFile(relPath, targetSlot) {
  if (!state.projectRoot) return;
  const res = await callAppTool("app_workbench_read_file", {
    projectRoot: state.projectRoot,
    relPath,
  });
  if (!res.ok) {
    setStatus(res.error || "只读文件打开失败", true);
    return;
  }
  if (targetSlot === "archive") state.selectedArchiveFile = res;
  else state.selectedCapsuleFile = res;
  setStatus("");
}

function splitCardFields(kind, fields = {}) {
  const known = KNOWN_CARD_KEYS[kind] || [];
  const formFields = {};
  const extra = {};
  for (const k of known) formFields[k] = fields?.[k] ?? "";
  for (const [k, v] of Object.entries(fields || {})) {
    if (!known.includes(k)) extra[k] = v;
  }
  return {
    formFields,
    extraFieldsText: Object.keys(extra).length > 0 ? JSON.stringify(extra, null, 2) : "",
  };
}

async function openItem(kind, key, sectionKey = null) {
  if (!state.projectRoot) return;
  const detail = await callAppTool("app_workbench_get_item", {
    projectRoot: state.projectRoot,
    kind,
    key,
    ...(sectionKey ? { sectionKey } : {}),
  });
  if (!detail.ok) {
    setStatus(detail.error || "读取失败", true);
    return;
  }
  const draftKey = `${state.projectRoot}::${kind}::${key}::${sectionKey || "full"}`;
  const draft = state.drafts.get(draftKey);
  const { formFields, extraFieldsText } = splitCardFields(kind, detail.fields || {});
  state.selectedItem = {
    ...detail,
    draftKey,
    editTitle: draft?.title ?? detail.title ?? key,
    editBody: draft?.body ?? (detail.appendOnly ? "" : (detail.body ?? detail.content ?? "")),
    formFields: draft?.formFields ? { ...formFields, ...draft.formFields } : formFields,
    extraFieldsText: draft?.extraFieldsText ?? extraFieldsText,
  };
  state.previewText = "";
  setStatus("");
}

function stashCurrentDraft() {
  const it = state.selectedItem;
  if (!it || it.readOnly) return;
  const candidate = {
    title: it.editTitle,
    body: it.editBody,
    formFields: { ...(it.formFields || {}) },
    extraFieldsText: it.extraFieldsText || "",
  };
  const alreadyExists = state.drafts.has(it.draftKey);
  if (!alreadyExists && state.drafts.size >= MAX_DRAFT_COUNT) {
    setStatus(`内存草稿已达 ${MAX_DRAFT_COUNT} 份上限（不驱逐已有草稿），请先保存或下载草稿。`, true);
    return;
  }
  const prevSize = alreadyExists ? draftSizeOf(state.drafts.get(it.draftKey)) : 0;
  const nextTotal = totalDraftChars() - prevSize + draftSizeOf(candidate);
  if (nextTotal > MAX_DRAFT_TOTAL_CHARS) {
    setStatus("内存草稿总量超过 200 万字符上限（不驱逐已有草稿），请先下载草稿再切换。", true);
    return;
  }
  state.drafts.set(it.draftKey, candidate);
}

function downloadCurrentDraft() {
  const it = state.selectedItem;
  if (!it) return;
  const blob = new Blob([it.editBody || it.content || ""], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${it.key || "draft"}${it.sectionKey ? `-${it.sectionKey.replace(":", "-")}` : ""}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

async function handleSaveOrPreview(preview = false) {
  const it = state.selectedItem;
  if (!it || !state.projectRoot) return;

  let mergedFields;
  if (it.kind === "decisions" || it.kind === "goals" || it.kind === "lessons") {
    mergedFields = {};
    for (const [k, v] of Object.entries(it.formFields || {})) {
      if (String(v ?? "").trim() !== "") mergedFields[k] = String(v).trim();
    }
    if (it.extraFieldsText && it.extraFieldsText.trim()) {
      try {
        const extraObj = JSON.parse(it.extraFieldsText);
        if (!extraObj || typeof extraObj !== "object" || Array.isArray(extraObj)) {
          setStatus("补充自定义字段必须为 JSON 键值对象。", true);
          return;
        }
        Object.assign(mergedFields, extraObj);
      } catch {
        setStatus("补充自定义字段 JSON 格式无效，请检查后重试。", true);
        return;
      }
    }
  }

  const payload = {
    projectRoot: state.projectRoot,
    kind: it.kind,
    key: it.key,
    expectedKey: it.key,
    sectionKey: it.sectionKey || undefined,
    title: it.editTitle,
    fields: mergedFields,
    body: it.editBody,
    content: it.kind === "active" || it.kind === "journal" ? it.editBody : undefined,
    ifMatch: it.etag,
    preview,
  };

  const res = await callAppTool("app_workbench_save_item", payload);
  if (!res.ok) {
    setStatus(res.error || "操作失败（若为冲突可点击「下载草稿」备份后再合并）", true);
    return;
  }
  if (preview) {
    state.previewText = res.formatted || "";
    setStatus("已由服务端生成协议格式预览（尚未落盘）。");
    return;
  }
  state.drafts.delete(it.draftKey);
  state.previewText = "";
  setStatus(`保存成功（新 ETag: ${res.etag || "已更新"}）`);
  await openItem(it.kind, it.key, it.sectionKey || null);
  await refreshList();
}

function renderCheckpoint() {
  const cp = state.checkpointData || {};
  const opts = cp.options || [];
  return `
    <div class="card">
      <div class="header-row">
        <strong>📌 阶段检查点</strong>
        <span class="badge">rev ${escapeHtml(cp.status?.revision ?? "-")}</span>
      </div>
      <p class="muted">${escapeHtml(cp.summary || "请选择下一步动作：")}</p>
      <div class="btn-grid">
        ${opts.map((o) => `
          <button class="btn" data-checkpoint="${escapeHtml(o.id)}" ${!state.canSendMessage ? "disabled" : ""}>
            ${escapeHtml(o.label)}
          </button>
        `).join("")}
      </div>
      ${!state.canSendMessage ? `<p class="muted small">当前视图不支持直接发送对话消息，请在对话中直接回复选项。</p>` : ""}
    </div>
  `;
}

function renderCardFormFields(it) {
  const f = it.formFields || {};
  if (it.kind === "decisions") {
    return `
      <div class="form-grid">
        <div>
          <label class="field-lbl">状态</label>
          <select class="input" data-card-field="状态">
            <option value="生效" ${(!f["状态"] || f["状态"] === "生效") ? "selected" : ""}>生效</option>
            <option value="已作废" ${f["状态"] === "已作废" ? "selected" : ""}>已作废</option>
          </select>
        </div>
        <div>
          <label class="field-lbl">星级 (0-5)</label>
          <select class="input" data-card-field="星级">
            ${[0, 1, 2, 3, 4, 5].map((n) => `<option value="${n || ""}" ${String(f["星级"] || "") === String(n || "") ? "selected" : ""}>${n === 0 ? "无" : "★".repeat(n)}</option>`).join("")}
          </select>
        </div>
        <div>
          <label class="field-lbl">日期</label>
          <input class="input" data-card-field="日期" value="${escapeHtml(f["日期"] || "")}" placeholder="YYYY-MM-DD" />
        </div>
        <div>
          <label class="field-lbl">依据</label>
          <input class="input" data-card-field="依据" value="${escapeHtml(f["依据"] || "")}" placeholder="决策出处或实测证据" />
        </div>
      </div>
    `;
  }
  if (it.kind === "goals") {
    return `
      <div class="form-grid">
        <div>
          <label class="field-lbl">目标状态（DSH 5 态）</label>
          <select class="input" data-card-field="状态">
            ${["进行中", "已完成", "搁置", "已放弃", "根本目标"].map((s) => `<option value="${s}" ${(f["状态"] || "进行中") === s ? "selected" : ""}>${s}</option>`).join("")}
          </select>
        </div>
        <div>
          <label class="field-lbl">父目标编号 (parent)</label>
          <input class="input" data-card-field="父目标" value="${escapeHtml(f["父目标"] || "")}" placeholder="如 g1（顶层留空）" />
        </div>
        <div>
          <label class="field-lbl">关键结果</label>
          <input class="input" data-card-field="关键结果" value="${escapeHtml(f["关键结果"] || "")}" placeholder="可量化验收结果" />
        </div>
        <div>
          <label class="field-lbl">教训（完成时补记）</label>
          <input class="input" data-card-field="教训" value="${escapeHtml(f["教训"] || "")}" placeholder="阶段教训" />
        </div>
      </div>
    `;
  }
  if (it.kind === "lessons") {
    return `
      <div class="form-grid">
        <div>
          <label class="field-lbl">类型</label>
          <select class="input" data-card-field="类型">
            <option value="教训" ${(f["类型"] || "教训") === "教训" ? "selected" : ""}>教训（需注明根因）</option>
            <option value="经验" ${f["类型"] === "经验" ? "selected" : ""}>经验（需注明出处）</option>
          </select>
        </div>
        <div>
          <label class="field-lbl">分类</label>
          <input class="input" data-card-field="分类" value="${escapeHtml(f["分类"] || "")}" placeholder="如 记录错 / 机制" />
        </div>
        <div>
          <label class="field-lbl">现象</label>
          <input class="input" data-card-field="现象" value="${escapeHtml(f["现象"] || "")}" placeholder="触发时的表面现象" />
        </div>
        <div>
          <label class="field-lbl">根因（教训）</label>
          <input class="input" data-card-field="根因" value="${escapeHtml(f["根因"] || "")}" placeholder="根本原因" />
        </div>
        <div>
          <label class="field-lbl">出处（经验）</label>
          <input class="input" data-card-field="出处" value="${escapeHtml(f["出处"] || "")}" placeholder="文件:行号或实测命令" />
        </div>
        <div>
          <label class="field-lbl">正解</label>
          <input class="input" data-card-field="正解" value="${escapeHtml(f["正解"] || "")}" placeholder="正确做法" />
        </div>
      </div>
    `;
  }
  return "";
}

function renderBoardTab() {
  const kinds = [
    ["all", "全部"],
    ["active", "台账"],
    ["decisions", "决策卡"],
    ["goals", "目标树"],
    ["lessons", "经验教训"],
    ["journal", "流水"],
    ["principles", "原则(只读)"],
  ];
  const it = state.selectedItem;
  const draftCharsK = (totalDraftChars() / 1000).toFixed(1);

  return `
    <div class="toolbar">
      <input id="searchInput" class="input" placeholder="全项目搜索六类核心记忆（编号 / 标题 / 正文）..." value="${escapeHtml(state.searchQuery)}" />
      <button id="btnSearch" class="btn">搜索</button>
      <button id="btnClearSearch" class="btn secondary">重置</button>
    </div>
    <div class="header-row">
      <div class="pills" style="margin-bottom:0">
        ${kinds.map(([k, lbl]) => `
          <button class="pill ${state.kindFilter === k ? "active" : ""}" data-kind="${k}">${lbl}</button>
        `).join("")}
      </div>
      <span class="small muted">内存草稿 ${state.drafts.size}/${MAX_DRAFT_COUNT} · ${draftCharsK}K/2000K字</span>
    </div>
    <div class="split">
      <div class="list-pane">
        ${state.items.length === 0 ? `<div class="empty">暂无匹配条目</div>` : state.items.map((x) => `
          <div class="list-item ${it && it.kind === x.kind && it.key === x.key ? "selected" : ""}" data-open-kind="${escapeHtml(x.kind)}" data-open-key="${escapeHtml(x.key)}">
            <div class="item-top">
              <span class="tag">${escapeHtml(x.kind)}</span>
              <strong>${escapeHtml(x.key)}</strong>
              ${x.isDeprecated ? `<span class="tag warn">作废</span>` : ""}
              ${x.score ? `<span class="small muted" style="margin-left:auto">${x.score}分</span>` : ""}
            </div>
            <div class="item-title">${escapeHtml(x.title)}</div>
            ${x.snippet ? `<div class="item-snippet">${escapeHtml(x.snippet)}</div>` : ""}
          </div>
        `).join("")}
        ${state.searchQuery.trim() && state.searchTotalPages > 1 ? `
          <div class="pager">
            <button id="btnPrevPage" class="btn secondary small" ${state.searchPage <= 1 ? "disabled" : ""}>上一页</button>
            <span class="small muted">第 ${state.searchPage}/${state.searchTotalPages} 页（共 ${state.searchTotal} 条）</span>
            <button id="btnNextPage" class="btn secondary small" ${state.searchPage >= state.searchTotalPages ? "disabled" : ""}>下一页</button>
          </div>
        ` : ""}
      </div>
      <div class="editor-pane">
        ${!it ? `<div class="empty">请在左侧选择一条记忆查看或编辑<br/><span class="small muted">草稿仅暂存于当前页面内存（最多 24 份 / 200 万字符），刷新会丢失，可随时下载草稿。</span></div>` : `
          <div class="editor-header">
            <div>
              <strong>${escapeHtml(it.kind)} / ${escapeHtml(it.key)}</strong>
              <span class="badge">${escapeHtml(it.etag || "")}</span>
            </div>
            <div class="actions">
              <button id="btnDownloadDraft" class="btn secondary small">下载草稿</button>
              ${!it.readOnly ? `<button id="btnPreview" class="btn secondary small">格式预览</button>` : ""}
              ${!it.readOnly ? `<button id="btnSave" class="btn primary small">${it.appendOnly ? "追加流水" : "保存(CAS)"}</button>` : `<span class="tag warn">只读边界</span>`}
            </div>
          </div>
          ${it.warning ? `<div class="notice">⚠️ ${escapeHtml(it.warning)}</div>` : ""}
          ${it.readOnly ? `<div class="notice">原则在看板中只读，修改请前往「原则审批」标签页由本人批准提案或开启授权窗口。</div>` : ""}
          ${it.appendOnly ? `<div class="notice">流水历史只读；下方输入区仅用于追加新条目。</div><pre class="readonly-pre">${escapeHtml(it.content)}</pre>` : ""}
          ${it.kind === "active" && Array.isArray(it.sections) && it.sections.length > 0 ? `
            <div class="section-bar">
              <label class="small muted">编辑范围：</label>
              <select id="sectionSelect" class="input compact">
                <option value="" ${!it.sectionKey ? "selected" : ""}>整份活跃台账（LEDGER.md）</option>
                ${it.sections.map((s) => `<option value="${escapeHtml(s.key)}" ${it.sectionKey === s.key ? "selected" : ""}>${"#".repeat(s.level)} ${escapeHtml(s.title)}</option>`).join("")}
              </select>
            </div>
          ` : ""}
          ${it.kind === "decisions" || it.kind === "goals" || it.kind === "lessons" ? `
            <label class="field-lbl">标题（条目编号 ${escapeHtml(it.key)} 不可篡改）</label>
            <input id="editTitle" class="input" value="${escapeHtml(it.editTitle)}" />
            ${renderCardFormFields(it)}
            <details class="extra-details">
              <summary class="small muted">未知/自定义补充元字段（JSON，自动保留不丢失）</summary>
              <textarea id="editExtraFields" class="textarea short" placeholder='{"自定义字段":"值"}'>${escapeHtml(it.extraFieldsText)}</textarea>
            </details>
          ` : ""}
          ${!it.readOnly ? `
            <label class="field-lbl">${it.appendOnly ? "新增流水条目" : it.sectionKey ? `章节正文（${escapeHtml(it.selectedSection?.title || it.sectionKey)}）` : "正文内容"}</label>
            <textarea id="editBody" class="textarea tall">${escapeHtml(it.editBody)}</textarea>
          ` : `<pre class="readonly-pre">${escapeHtml(it.content)}</pre>`}
          ${state.previewText ? `<div class="preview-box"><div class="small muted">服务端协议格式预览：</div><pre>${escapeHtml(state.previewText)}</pre></div>` : ""}
        `}
      </div>
    </div>
  `;
}

/** G4 视图 1：归档只读浏览 */
function renderArchiveTab() {
  const data = state.archiveList;
  const items = data?.items || [];
  const doc = state.selectedArchiveFile;
  return `
    <div class="header-row">
      <strong>📦 归档只读浏览（_ledger-archive/）</strong>
      <span class="small muted">共扫描 ${data?.totalScanned ?? 0} 份 · 展示 ${items.length} 份（上限 ${data?.maxArchiveList ?? 80} · 8 MiB / 2000 项安全硬顶）</span>
    </div>
    ${data?.truncated ? `<div class="notice">归档数量超出当前展示上限（可在设置 maxArchiveList 调整）。</div>` : ""}
    <div class="split">
      <div class="list-pane">
        ${items.length === 0 ? `<div class="empty">当前项目暂无归档文件</div>` : items.map((x) => `
          <div class="list-item ${doc?.relPath === x.relPath ? "selected" : ""}" data-read-archive="${escapeHtml(x.relPath)}">
            <div class="item-top">
              <span class="tag">归档</span>
              <strong>${escapeHtml(x.name)}</strong>
              ${x.tooLarge ? `<span class="tag warn">>8MiB</span>` : ""}
            </div>
            <div class="item-snippet">${escapeHtml(x.relPath)} · ${formatBytes(x.bytes)} · ${escapeHtml(x.updatedAt)}</div>
          </div>
        `).join("")}
      </div>
      <div class="editor-pane">
        ${!doc ? `<div class="empty">点击左侧归档文件以只读方式查看原件</div>` : `
          <div class="editor-header">
            <strong>${escapeHtml(doc.relPath)}</strong>
            <span class="tag">只读 · ${formatBytes(doc.bytes)}</span>
          </div>
          <pre class="readonly-pre" style="max-height:460px">${escapeHtml(doc.content)}</pre>
        `}
      </div>
    </div>
  `;
}

/** G4 视图 2：胶囊与交接单只读浏览 */
function renderCapsulesTab() {
  const caps = state.capsulesData?.capsules || [];
  const handoffs = state.capsulesData?.handoffs || [];
  const all = [
    ...caps.map((x) => ({ ...x, badge: "逐字胶囊" })),
    ...handoffs.map((x) => ({ ...x, badge: "交接单" })),
  ].sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
  const doc = state.selectedCapsuleFile;

  return `
    <div class="header-row">
      <strong>💊 逐字胶囊与交接单只读浏览</strong>
      <span class="small muted">逐字胶囊 ${caps.length} 份 · 交接单 ${handoffs.length} 份（8 MiB 安全硬顶）</span>
    </div>
    <div class="split">
      <div class="list-pane">
        ${all.length === 0 ? `<div class="empty">暂无胶囊成品或交接单</div>` : all.map((x) => `
          <div class="list-item ${doc?.relPath === x.relPath ? "selected" : ""}" data-read-capsule="${escapeHtml(x.relPath)}">
            <div class="item-top">
              <span class="tag">${escapeHtml(x.badge)}</span>
              <strong>${escapeHtml(x.name)}</strong>
            </div>
            <div class="item-snippet">${formatBytes(x.bytes)} · ${escapeHtml(x.updatedAt)}</div>
          </div>
        `).join("")}
      </div>
      <div class="editor-pane">
        ${!doc ? `<div class="empty">点击左侧逐字胶囊或交接单查看原件</div>` : `
          <div class="editor-header">
            <strong>${escapeHtml(doc.relPath)}</strong>
            <span class="tag">只读 · ${formatBytes(doc.bytes)}</span>
          </div>
          <pre class="readonly-pre" style="max-height:460px">${escapeHtml(doc.content)}</pre>
        `}
      </div>
    </div>
  `;
}

/** G4 视图 3：活动日志五语义视图与游标分页 */
function renderLogsTab() {
  const views = [
    ["audit", "L0 台账审计"],
    ["milestones", "L0 里程碑"],
    ["turns", "L1 回合小结"],
    ["files", "L2 文件流向"],
    ["tools", "L3 工具流水"],
    ["users", "L4 用户原话"],
  ];
  const d = state.logData;
  const items = d?.items || [];
  return `
    <div class="header-row">
      <div class="pills" style="margin-bottom:0">
        ${views.map(([id, lbl]) => `
          <button class="pill ${state.logView === id ? "active" : ""}" data-log-view="${id}">${lbl}</button>
        `).join("")}
      </div>
      <span class="small muted">匹配 ${d?.totalMatched ?? 0} 条 · 当前第 ${(d?.cursor ?? 0) + 1}–${(d?.cursor ?? 0) + items.length} 条</span>
    </div>
    <div class="toolbar">
      <input id="logSearchInput" class="input" placeholder="按关键词过滤当前日志视图..." value="${escapeHtml(state.logQuery)}" />
      <button id="btnLogSearch" class="btn">过滤</button>
    </div>
    <div class="card">
      ${items.length === 0 ? `<div class="empty">当前视图暂无日志记录</div>` : items.map((x) => `
        <div class="proposal-item" style="padding:5px 0">
          <div class="item-top">
            <span class="tag">${escapeHtml(x.level || "")}</span>
            <strong class="small">${escapeHtml(x.time || "")}</strong>
            <span class="small muted">${escapeHtml(x.kind || "")}</span>
          </div>
          <div style="font-size:12px;word-break:break-word">${escapeHtml(x.text || x.summary || "")}</div>
        </div>
      `).join("")}
      <div class="pager">
        <button id="btnLogPrev" class="btn secondary small" ${(d?.cursor ?? 0) <= 0 ? "disabled" : ""}>上一页</button>
        <span class="small muted">游标 cursor=${d?.cursor ?? 0}</span>
        <button id="btnLogNext" class="btn secondary small" ${!d?.hasMore ? "disabled" : ""}>下一页</button>
      </div>
    </div>
  `;
}

/** G4 视图 4：被压段永久路标状态面板（shadowed.json） */
function renderShadowedTab() {
  const d = state.shadowedData;
  const activeSegs = d?.activeSegments || [];
  const allSessions = d?.sessions || [];
  return `
    <div class="card">
      <div class="header-row">
        <strong>🧭 当前会话被压段路标（shadowed.json 永久只追加）</strong>
        <span class="badge">${activeSegs.length} 段</span>
      </div>
      ${activeSegs.length === 0 ? `<div class="empty">当前会话尚无压缩换下记录</div>` : activeSegs.map((s) => `
        <div class="proposal-item">
          <div class="item-top">
            <span class="tag">seq ${s.start}–${s.end}</span>
            <strong>${s.nodes} 步</strong>
            ${s.shadowedTokens ? `<span class="badge">${Number(s.shadowedTokens).toLocaleString()} tok</span>` : ""}
            <span class="small muted">${escapeHtml(s.source || "")}</span>
          </div>
          ${s.capRel ? `<div class="small muted">胶囊原件：<code>${escapeHtml(s.capRel)}</code></div>` : ""}
        </div>
      `).join("")}
    </div>
    <div class="card">
      <strong>📚 全机历史会话被压段总览（${allSessions.length} 个会话）</strong>
      ${allSessions.length === 0 ? `<div class="empty">暂无历史被压段记录</div>` : allSessions.map((sess) => `
        <div class="proposal-item">
          <div class="header-row" style="margin-bottom:2px">
            <code>${escapeHtml(sess.conversationId)}</code>
            <span class="badge">${sess.segmentCount} 段</span>
          </div>
          <div class="small muted">${sess.segments.slice(-3).map((x) => `seq ${x.start}–${x.end}`).join(" · ")}</div>
        </div>
      `).join("")}
    </div>
  `;
}

function renderPrinciplesTab() {
  const aw = state.authWindow || { active: false };
  return `
    <div class="card">
      <div class="header-row">
        <strong>🔐 根本原则限时授权窗口（App-Only 物理防线）</strong>
        <button id="btnGrantWindow" class="btn primary small">开启 10 分钟单次授权窗口</button>
      </div>
      <p class="muted small">
        ${aw.active
          ? `✅ 当前授权窗口有效至 ${escapeHtml(aw.expiresAt)}（剩余 ${aw.remainingUses} 次修改额度，模型写入仍会触发弹窗确认）。`
          : "当前无有效授权窗口。模型只能提交提案，无法修改 PRINCIPLES.md。"}
      </p>
    </div>
    <div class="card">
      <strong>📋 待审批与历史提案（${state.proposals.length}）</strong>
      ${state.proposals.length === 0 ? `<div class="empty">暂无原则提案</div>` : state.proposals.map((p) => `
        <div class="proposal-item">
          <div class="header-row">
            <span><strong>${escapeHtml(p.title)}</strong> <span class="tag">${escapeHtml(p.id)}</span></span>
            <span class="tag ${p.status === "pending" ? "warn" : ""}">${escapeHtml(p.status)}</span>
          </div>
          <p>${escapeHtml(p.content)}</p>
          ${p.rationale ? `<p class="muted small">理由：${escapeHtml(p.rationale)}</p>` : ""}
          ${p.status === "pending" ? `
            <div class="actions">
              <button class="btn primary small" data-approve="${escapeHtml(p.id)}">亲自批准并写入 PRINCIPLES.md</button>
              <button class="btn secondary small" data-reject="${escapeHtml(p.id)}">拒绝提案</button>
            </div>
          ` : `<div class="muted small">处理时间：${escapeHtml(p.decidedAt || "")}</div>`}
        </div>
      `).join("")}
    </div>
  `;
}

function renderExtensionsManager() {
  const exts = state.bootstrap?.extensions || [];
  return `
    <div class="card" style="margin-top:12px">
      <strong>🧩 当前项目已挂载扩展记忆（${exts.length}）</strong>
      ${exts.length === 0 ? `<div class="muted small" style="margin:6px 0">当前项目尚未注册扩展记忆。</div>` : exts.map((e) => `
        <div class="setting-row" style="margin-top:6px">
          <div class="setting-meta">
            <strong>${escapeHtml(e.name)}</strong> <code class="small">${escapeHtml(e.id)}</code>
            <span class="tag">${escapeHtml(e.mode)}</span>
            ${e.injectSummary || e.inject ? `<span class="tag">注入摘要</span>` : ""}
            <div class="muted small">${escapeHtml(e.description || "无说明")}</div>
          </div>
          <button class="btn secondary small" data-remove-ext="${escapeHtml(e.id)}">移除注册</button>
        </div>
      `).join("")}
      <div class="form-grid" style="margin-top:10px; padding-top:8px; border-top:1px solid var(--color-border-secondary, #eaeef2)">
        <input id="newExtId" class="input" placeholder="扩展 ID（如 glossary）" />
        <input id="newExtName" class="input" placeholder="显示名（如 术语库）" />
        <select id="newExtMode" class="input">
          <option value="decisions">decisions（决策卡片型）</option>
          <option value="active">active（活跃台账单文件）</option>
          <option value="journal">journal（只追加流水）</option>
          <option value="goals">goals（目标树卡片型）</option>
          <option value="lessons">lessons（经验教训卡片型）</option>
          <option value="plain">plain（普通独立记忆）</option>
        </select>
        <button id="btnAddExt" class="btn primary small">注册扩展记忆</button>
      </div>
    </div>
  `;
}

function renderSettingsTab() {
  const specs = state.bootstrap?.settingSpecs || [];
  const current = state.bootstrap?.panelSettings || {};
  const broadcastSeq = state.bootstrap?.settingsBroadcast?.seq || 0;
  const pages = [
    ["general", "常规"],
    ["injection", "注入"],
    ["extensions", "扩展记忆"],
    ["advanced", "高级"],
  ];
  const pageSpecs = specs.filter((s) => s.page === state.settingsPage);

  return `
    <div class="header-row">
      <div class="pills" style="margin-bottom:0">
        ${pages.map(([id, label]) => `
          <button class="pill ${state.settingsPage === id ? "active" : ""}" data-settings-page="${id}">${label}</button>
        `).join("")}
      </div>
      <div class="actions">
        <button id="btnBroadcastSettings" class="btn secondary small" title="向所有活跃会话推送当前设置（下回合同步）">📢 推送到所有对话 (#${broadcastSeq})</button>
        <button id="btnSaveSettings" class="btn primary small">保存当前设置（共 ${specs.length} 项）</button>
      </div>
    </div>
    <div class="settings-list">
      ${pageSpecs.map((s) => {
        const val = current[s.key];
        let control = "";
        if (s.kind === "boolean") {
          control = `<input type="checkbox" data-setting-key="${s.key}" data-setting-kind="boolean" ${val ? "checked" : ""} />`;
        } else if (s.kind === "number") {
          control = `<input type="number" class="input num" data-setting-key="${s.key}" data-setting-kind="number" value="${escapeHtml(val)}" min="${s.min ?? ""}" max="${s.max ?? ""}" step="${s.step ?? 1}" /> <span class="muted small">${escapeHtml(s.unit || "")}</span>`;
        } else if (s.kind === "choice") {
          control = `<select class="input" data-setting-key="${s.key}" data-setting-kind="choice">
            ${(s.options || []).map((o) => `<option value="${escapeHtml(o.value)}" ${val === o.value ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("")}
          </select>`;
        } else if (s.kind === "tiers") {
          const textVal = Array.isArray(val) ? val.join(", ") : String(val || "0.3, 0.5, 0.9");
          control = `<input type="text" class="input compact" data-setting-key="${s.key}" data-setting-kind="tiers" value="${escapeHtml(textVal)}" placeholder="0.3, 0.5, 0.9" />`;
        } else if (s.kind === "logLevels") {
          const lv = val || {};
          control = ["L0", "L1", "L2", "L3", "L4"].map((k) => `
            <label class="inline-chk"><input type="checkbox" data-log-level="${k}" ${lv[k] ? "checked" : ""} /> ${k}</label>
          `).join(" ");
        }
        return `
          <div class="setting-row">
            <div class="setting-meta">
              <div>
                <strong>${escapeHtml(s.label)}</strong>
                <code class="muted small">${escapeHtml(s.key)}</code>
                ${s.compatOnly ? `<span class="tag">兼容保留</span>` : ""}
              </div>
              <div class="muted small">${escapeHtml(s.hint || "")}</div>
            </div>
            <div class="setting-ctrl">${control}</div>
          </div>
        `;
      }).join("")}
    </div>
    ${state.settingsPage === "extensions" && state.projectRoot ? renderExtensionsManager() : ""}
  `;
}

function renderHubTab() {
  const releasesUrl = "https://github.com/18477514055/ledger-memory/releases";
  const cnCmd = "npm install -g agy-ledger-memory --registry=https://registry.npmmirror.com";
  const officialCmd = "npm install -g agy-ledger-memory";
  const repoUrl = "https://github.com/18477514055/ledger-memory";
  return `
    <div class="card">
      <div class="header-row">
        <div>
          <strong>记忆枢纽（Ledger Core）· 跨平台独立桌面端</strong>
          <div class="muted small">统一管理本机所有 Coding Agent 的台账项目、各平台独立配置、工具流水审计与启停开关。</div>
        </div>
        <span class="badge">纯独立控制台 · 关窗不影响插件</span>
      </div>
      <div class="notice">
        管理器本身通过 GitHub Releases 发布与更新，各平台插件通过 npm（支持国内 npmmirror 镜像）发布与更新；即使先装插件后装管理器，打开即自动发现本机既有插件。
      </div>
      <div class="field-lbl">桌面端「记忆枢纽」GitHub Releases 下载与更新</div>
      <div class="toolbar">
        <input class="input" readonly value="${escapeHtml(releasesUrl)}" />
        <button class="btn primary small" data-copy-text="${escapeHtml(releasesUrl)}">复制下载链接</button>
      </div>
      <div class="field-lbl">本插件 npm 国内镜像更新（npmmirror 淘宝源）</div>
      <div class="toolbar">
        <input class="input" readonly value="${escapeHtml(cnCmd)}" />
        <button class="btn small" data-copy-text="${escapeHtml(cnCmd)}">复制命令</button>
      </div>
      <div class="field-lbl">本插件 npm 官方源更新</div>
      <div class="toolbar">
        <input class="input" readonly value="${escapeHtml(officialCmd)}" />
        <button class="btn small" data-copy-text="${escapeHtml(officialCmd)}">复制命令</button>
      </div>
      <div class="field-lbl">跨平台统一主仓库（含管理器与全部平台适配器）</div>
      <div class="toolbar">
        <input class="input" readonly value="${escapeHtml(repoUrl)}" />
        <button class="btn small" data-copy-text="${escapeHtml(repoUrl)}">复制链接</button>
      </div>
    </div>
    <div class="card">
      <strong>同系列跨平台生态（共用同一套 V4/V3 磁盘协议，无缝切换 Agent 零交接成本）</strong>
      <div class="settings-list">
        <div class="setting-row"><div class="setting-meta"><strong>DSH 台账记忆插件</strong> <code class="muted small">dsh-ledger-memory v1.10.0</code><div class="muted small">DeepSeek Harness 原生 Cordis 深度集成、Phase 1–3 长程连续性与大记忆地图</div></div></div>
        <div class="setting-row"><div class="setting-meta"><strong>Antigravity 台账记忆插件（当前）</strong> <code class="muted small">agy-ledger-memory v3.3.0</code><div class="muted small">5 大 Hooks、25 工具 MCP、大记忆地图与共用意见暂存、稳定事项与侧边栏工作台</div></div></div>
        <div class="setting-row"><div class="setting-meta"><strong>Codex CLI 适配器</strong> <code class="muted small">codex-ledger-memory v3.2.0</code><div class="muted small">config.toml MCP（25 工具）+ hooks.json 原则物理阻断与压缩钩子</div></div></div>
        <div class="setting-row"><div class="setting-meta"><strong>Pi Coding Agent 扩展</strong> <code class="muted small">pi-ledger-memory v3.2.0</code><div class="muted small">原生 TypeScript Extension（25 工具）、/ledger 命令与 tool_call 原则拦截</div></div></div>
        <div class="setting-row"><div class="setting-meta"><strong>OpenCode 适配器</strong> <code class="muted small">opencode-ledger-memory v3.2.0</code><div class="muted small">opencode.json MCP（25 工具）+ 进程内插件钩子（原则拦截与压前固化）</div></div></div>
      </div>
    </div>
  `;
}

async function refreshMapView() {
  if (!state.projectRoot) return;
  const [ov, ops, aud] = await Promise.all([
    callAppTool("app_map_overview", { projectRoot: state.projectRoot }),
    callAppTool("app_map_opinions", { projectRoot: state.projectRoot, op: "list", status: "all" }),
    callAppTool("app_map_audit", { projectRoot: state.projectRoot, limit: 20 }),
  ]);
  state.mapOverview = ov;
  state.mapOpinions = ops?.opinions || [];
  state.mapAudit = aud;
  if (!state.mapSelectedThreadId && ov?.threads?.length) {
    state.mapSelectedThreadId = ov.threads[0].id;
  }
  render();
}

async function runMapSearch() {
  if (!state.projectRoot) return;
  const res = await callAppTool("app_map_query", {
    projectRoot: state.projectRoot,
    query: state.mapQuery,
    asOf: state.mapAsOf || undefined,
    limit: 20,
  });
  state.mapQueryResult = res;
  render();
}

async function openMapExpand(ref, startLine = 1, endLine = undefined) {
  if (!state.projectRoot || !ref) return;
  const res = await callAppTool("app_map_expand", {
    projectRoot: state.projectRoot,
    ref,
    startLine,
    endLine,
  });
  state.mapExpand = res;
  render();
}

function renderMapTab() {
  if (!state.projectRoot) return `<div class="empty">请先在顶部选择一个已建台账的项目。</div>`;
  const ov = state.mapOverview;
  if (!ov) return `<div class="empty">正在加载大记忆地图…</div>`;
  if (ov.ok === false) {
    return `<div class="card"><div class="banner err">地图存储不可用（已拒绝写入、保全原件）：${escapeHtml(ov.reason || "未知原因")}</div></div>`;
  }
  const counts = ov.counts || {};
  const threads = ov.threads || [];
  const activeWork = ov.activeWork || [];
  const endedWork = ov.activeWorkEnded || [];
  const opinions = state.mapOpinions || [];
  const qItems = state.mapQueryResult?.items || [];
  const exp = state.mapExpand;
  const auditItems = state.mapAudit?.records || state.mapAudit?.items || [];

  return `
    <div class="card">
      <div class="toolbar">
        <strong>🗺️ 大记忆地图 · 共用意见暂存（与 DSH 看板和记忆枢纽读写同一份项目文件）</strong>
        <button id="btnMapCuratePlan" class="btn secondary small">评估整理</button>
        <button id="btnMapRenderOffline" class="btn secondary small">刷新离线总图</button>
        <button id="btnMapReload" class="btn secondary small">↻ 刷新</button>
      </div>
      <div class="muted small">
        卡片 <strong>${counts.cards || 0}</strong> · 问题主线 <strong>${counts.threads || 0}</strong> ·
        已证实关系 <strong>${counts.confirmedRelations ?? counts.relations ?? 0}</strong> / ${counts.relations || 0} ·
        待处理意见 <strong>${counts.openOpinions || 0}</strong> / ${counts.totalOpinions || 0}
      </div>
    </div>

    <div class="card">
      <div class="toolbar">
        <input id="mapQueryInput" class="input" placeholder="按问题、卡号、对象或关键词检索大记忆地图…" value="${escapeHtml(state.mapQuery)}" />
        <input id="mapAsOfInput" class="input compact" placeholder="YYYY-MM-DD" value="${escapeHtml(state.mapAsOf)}" title="历史日期视角（可选）" />
        <button id="btnMapSearch" class="btn primary small">查地图</button>
      </div>
      ${state.mapQueryResult ? `
        <div class="settings-list" style="margin-top:8px;">
          ${qItems.length === 0 ? `<div class="muted small">无命中项</div>` : qItems.map((it) => `
            <div class="setting-row">
              <div class="setting-meta">
                <strong>${escapeHtml(it.cardKey || it.ref || "")}</strong> ${escapeHtml(it.title || "")}
                ${it.hasRevision ? `<span class="badge warn">已修订</span>` : it.hasCandidateRevision ? `<span class="badge">有候选修订·未确认</span>` : ""}
                <div class="muted small">${escapeHtml(it.excerpt || it.snippet || it.ref || "")}</div>
              </div>
              <button class="btn secondary small" data-map-expand="${escapeHtml(it.ref || "")}" data-map-line="${Number(it.startLine || 1)}">展开原件</button>
            </div>
          `).join("")}
        </div>
      ` : ""}
      ${exp ? `
        <div class="card" style="margin-top:8px;">
          <div class="toolbar">
            <strong>📄 原件：${escapeHtml(exp.ref || "")}（L${exp.startLine || 1}-L${exp.endLine || 1} / ${exp.totalLines || 0}）</strong>
            ${exp.prevPage ? `<button class="btn secondary small" data-map-expand="${escapeHtml(exp.prevPage.ref)}" data-map-line="${exp.prevPage.startLine}" data-map-end="${exp.prevPage.endLine}">上一页</button>` : ""}
            ${exp.nextPage ? `<button class="btn secondary small" data-map-expand="${escapeHtml(exp.nextPage.ref)}" data-map-line="${exp.nextPage.startLine}" data-map-end="${exp.nextPage.endLine}">下一页</button>` : ""}
            <button id="btnMapExpandClose" class="btn secondary small">关闭</button>
          </div>
          ${exp.versionWarning ? `<div class="banner err">${escapeHtml(exp.versionWarning)}</div>` : ""}
          <pre class="code-view" style="max-height:260px;overflow:auto;">${escapeHtml(exp.text || exp.reason || "")}</pre>
        </div>
      ` : ""}
    </div>

    <div class="card">
      <strong>正在做什么（推进中事项 ${activeWork.length} · 已结束单列 ${endedWork.length}）</strong>
      <div class="settings-list">
        ${activeWork.length === 0 ? `<div class="muted small">暂无推进中事项</div>` : activeWork.map((w) => `
          <div class="setting-row"><div class="setting-meta"><strong>[${escapeHtml(w.status)}]</strong> ${escapeHtml(w.cardKey ? w.cardKey + " " : "")}${escapeHtml(w.title || "")}</div></div>
        `).join("")}
      </div>
      <strong style="display:block;margin-top:8px;">问题演变主线（${threads.length}）</strong>
      <div class="settings-list">
        ${threads.length === 0 ? `<div class="muted small">暂无主线</div>` : threads.slice(0, 15).map((t) => `
          <div class="setting-row">
            <div class="setting-meta">
              <strong>${escapeHtml(t.title || t.id)}</strong> <span class="badge">${escapeHtml(t.status || "open")}</span>
              <div class="muted small">条目 ${t.itemCount ?? t.items?.length ?? 0} · 关系 ${t.relationCount ?? 0}</div>
            </div>
          </div>
        `).join("")}
      </div>
    </div>

    <div class="card">
      <strong>💬 项目共用意见暂存（M63/M66：用户未问前模型不主动发问）</strong>
      <div class="toolbar" style="margin-top:6px;">
        <input id="newOpinionCard" class="input compact" placeholder="目标卡号(可选,如D1)" />
        <input id="newOpinionText" class="input" placeholder="输入暂存意见（与 DSH 看板、记忆枢纽桌面控制台实时共用）…" />
        <button id="btnAddOpinion" class="btn primary small">暂存意见</button>
      </div>
      <div class="settings-list" style="margin-top:6px;">
        ${opinions.length === 0 ? `<div class="muted small">暂无暂存意见</div>` : opinions.map((op) => `
          <div class="setting-row">
            <div class="setting-meta">
              <span class="badge">${escapeHtml(op.status || "open")}</span>
              ${op.targetCard ? `<code>${escapeHtml(op.targetCard)}</code>` : ""}
              ${escapeHtml(op.text || "")}
              <div class="muted small">${escapeHtml(op.createdAt || "")} · 来源 ${escapeHtml(op.sourceSurface || "")}</div>
            </div>
            ${op.status === "open" ? `
              <div class="toolbar">
                <button class="btn secondary small" data-opinion-op="resolve" data-opinion-id="${escapeHtml(op.id)}">已解决</button>
                <button class="btn secondary small" data-opinion-op="dismiss" data-opinion-id="${escapeHtml(op.id)}">忽略</button>
                <button class="btn secondary small" data-opinion-op="delete" data-opinion-id="${escapeHtml(op.id)}">删除</button>
              </div>
            ` : `<button class="btn secondary small" data-opinion-op="delete" data-opinion-id="${escapeHtml(op.id)}">删除</button>`}
          </div>
        `).join("")}
      </div>
    </div>

    <div class="card">
      <strong>🔍 地图检索与送达审计（只读回查，绝不递归，最近 ${auditItems.length} 条）</strong>
      <div class="settings-list">
        ${auditItems.length === 0 ? `<div class="muted small">暂无审计记录</div>` : auditItems.slice(0, 10).map((a) => `
          <div class="setting-row"><div class="setting-meta">
            <code>${escapeHtml(a.kind || a.stage || "audit")}</code> ${escapeHtml(a.query || a.note || "")}
            <div class="muted small">${escapeHtml(a.at || a.timestamp || "")} · 送达 ${a.deliveryOk === false ? "否" : "是"} · 命中 ${(a.hits || []).length}</div>
          </div></div>
        `).join("")}
      </div>
    </div>
  `;
}

function renderActiveTabContent() {
  if (state.activeTab === "map") return renderMapTab();
  if (state.activeTab === "archive") return renderArchiveTab();
  if (state.activeTab === "capsules") return renderCapsulesTab();
  if (state.activeTab === "logs") return renderLogsTab();
  if (state.activeTab === "shadowed") return renderShadowedTab();
  if (state.activeTab === "principles") return renderPrinciplesTab();
  if (state.activeTab === "settings") return renderSettingsTab();
  if (state.activeTab === "hub") return renderHubTab();
  return renderBoardTab();
}

function render() {
  if (state.viewMode === "checkpoint") {
    rootEl.innerHTML = renderCheckpoint();
    bindEvents();
    return;
  }

  const projects = state.bootstrap?.projects || [];
  const status = state.bootstrap?.status;
  const cp = state.bootstrap?.contextPressure || status?.contextPressure;
  const pendingCount = (state.proposals || []).filter((p) => p.status === "pending").length;
  const shadowedCount = state.bootstrap?.shadowedCount || 0;
  const activeCid = state.bootstrap?.activeConversationId;
  const isLockedToThis = Boolean(state.bootstrap?.lock?.projectRoot && state.bootstrap.lock.projectRoot === state.projectRoot);

  let pressureBadge = "";
  if (cp?.available) {
    if (cp.mode === "tokens") {
      const kUsed = (cp.activeContextTokens / 1000).toFixed(1);
      const kLim = Math.round(cp.compactionLimitTokens / 1000);
      const srcMap = {
        configured: "面板配置",
        "patch-manifest": "补丁清单",
        "measured-checkpoint": "实测压缩线",
      };
      const srcLabel = srcMap[cp.compactionLimitSource] || "模型窗口上限";
      const tip = [
        `模型: ${cp.model || "unknown"}`,
        `当前上下文: ${cp.activeContextTokens.toLocaleString()} tokens (${srcLabel} ${cp.percent}% · 1M窗口 ${cp.modelWindowPercent}%)`,
        `距当前上限(${cp.compactionLimitTokens.toLocaleString()})剩余: ${cp.remainingToCompactionTokens.toLocaleString()} tokens`,
        `缓存命中: ${cp.cacheReadTokens.toLocaleString()} (${cp.cacheHitPercent}%) | 本轮新增输入: ${cp.inputTokens.toLocaleString()} | 输出: ${cp.outputTokens.toLocaleString()}`,
      ].join("\n");
      pressureBadge = `<span class="badge ${cp.percent >= 90 ? "warn" : ""}" title="${escapeHtml(tip)}">🌊 ${kUsed}K/${kLim}K [${srcLabel}] (${cp.percent}%) · 缓存${cp.cacheHitPercent}%</span>`;
    } else {
      pressureBadge = `<span class="badge" title="基于 transcript.jsonl 字节数估算">🌊 约${cp.percent}%</span>`;
    }
  }

  rootEl.innerHTML = `
    <div class="topbar">
      <div class="brand">
        <strong>📒 项目台账工作台 v3.3</strong>
        <select id="projectSelect" class="input compact">
          ${projects.length === 0 ? `<option value="">（未发现已建台账项目）</option>` : projects.map((p) => `
            <option value="${escapeHtml(p.projectRoot)}" ${p.projectRoot === state.projectRoot ? "selected" : ""}>
              ${escapeHtml(p.name)} (V${p.protocolVersion})
            </option>
          `).join("")}
        </select>
        ${status?.initialized ? `<span class="badge">rev ${status.revision} · ${status.activeLines}/${status.maxActiveLines}行</span>` : ""}
        ${pressureBadge}
        ${activeCid && state.projectRoot ? `<button id="btnLockProject" class="btn secondary small" title="将最近活跃会话 (${escapeHtml(activeCid.slice(0, 8))}) 锁定到此项目">${isLockedToThis ? "🔒 已锁定" : "🔓 锁定会话"}</button>` : ""}
        <button id="btnRefreshAll" class="btn secondary small" title="刷新台账与上下文水位">↻</button>
      </div>
      <div class="tabs" style="flex-wrap:wrap">
        <button class="tab ${state.activeTab === "board" ? "active" : ""}" data-tab="board">核心看板</button>
        <button class="tab ${state.activeTab === "map" ? "active" : ""}" data-tab="map">大记忆地图</button>
        <button class="tab ${state.activeTab === "archive" ? "active" : ""}" data-tab="archive">归档</button>
        <button class="tab ${state.activeTab === "capsules" ? "active" : ""}" data-tab="capsules">胶囊与交接</button>
        <button class="tab ${state.activeTab === "logs" ? "active" : ""}" data-tab="logs">活动日志</button>
        <button class="tab ${state.activeTab === "shadowed" ? "active" : ""}" data-tab="shadowed">被压段 ${shadowedCount > 0 ? `<span class="badge">${shadowedCount}</span>` : ""}</button>
        <button class="tab ${state.activeTab === "principles" ? "active" : ""}" data-tab="principles">原则审批 ${pendingCount > 0 ? `<span class="dot">${pendingCount}</span>` : ""}</button>
        <button class="tab ${state.activeTab === "settings" ? "active" : ""}" data-tab="settings">设置</button>
        <button class="tab ${state.activeTab === "hub" ? "active" : ""}" data-tab="hub">记忆枢纽 · 生态</button>
      </div>
    </div>
    ${state.statusMsg ? `<div class="banner ${state.statusMsg.isErr ? "err" : "ok"}">${escapeHtml(state.statusMsg.text)}</div>` : ""}
    <div class="main">
      ${renderActiveTabContent()}
    </div>
  `;
  bindEvents();
}

function bindEvents() {
  document.querySelectorAll("[data-checkpoint]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-checkpoint");
      const map = {
        record: "请执行 ledger_write 与 ledger_log_write 记录当前阶段台账。",
        compact: "请先记录台账并调用 ledger_compact 固化逐字胶囊。",
        handoff: "请记录台账并调用 ledger_handoff 生成交接单。",
        skip: "跳过本阶段检查点，继续下一步工作。",
      };
      if (state.canSendMessage) {
        await app.sendMessage({ role: "user", content: [{ type: "text", text: map[id] || id }] });
      }
    });
  });

  const projSel = document.getElementById("projectSelect");
  if (projSel) {
    projSel.addEventListener("change", () => {
      state.selectedItem = null;
      state.selectedArchiveFile = null;
      state.selectedCapsuleFile = null;
      refreshBootstrap(projSel.value);
    });
  }
  document.getElementById("btnRefreshAll")?.addEventListener("click", () => refreshBootstrap(state.projectRoot));
  document.getElementById("btnLockProject")?.addEventListener("click", async () => {
    const cid = state.bootstrap?.activeConversationId;
    if (!cid || !state.projectRoot) return;
    const res = await callAppTool("app_workbench_lock_project", { conversationId: cid, target: state.projectRoot });
    setStatus(res.ok ? `已将会话 ${cid.slice(0, 8)} 锁定到当前项目。` : (res.error || "锁定失败"), !res.ok);
    await refreshBootstrap(state.projectRoot);
  });
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.getAttribute("data-tab");
      if (state.activeTab === "map") refreshMapView();
      else if (state.activeTab === "principles") refreshPrinciples();
      else if (state.activeTab === "archive") refreshArchiveView();
      else if (state.activeTab === "capsules") refreshCapsulesView();
      else if (state.activeTab === "logs") refreshLogsView(0);
      else if (state.activeTab === "shadowed") refreshShadowedView();
      else render();
    });
  });

  // Phase 3 大记忆地图与意见暂存事件
  document.getElementById("btnMapReload")?.addEventListener("click", () => refreshMapView());
  document.getElementById("btnMapCuratePlan")?.addEventListener("click", async () => {
    if (!state.projectRoot) return;
    const res = await callAppTool("app_map_curate", { projectRoot: state.projectRoot, curateAction: "plan" });
    setStatus(res?.ok === false ? (res.reason || "评估失败") : `整理评估：待核实 ${res.pendingCount ?? res.pending?.length ?? 0} 项 · 已整理 ${res.curatedCount ?? 0} 项`, res?.ok === false);
  });
  document.getElementById("btnMapRenderOffline")?.addEventListener("click", async () => {
    if (!state.projectRoot) return;
    const res = await callAppTool("app_map_curate", { projectRoot: state.projectRoot, curateAction: "render_offline" });
    setStatus(res?.ok ? `离线总图已刷新：${res.mapRel || "_memory-map/MAP.md"}` : (res?.reason || "刷新失败"), !res?.ok);
    await refreshMapView();
  });
  document.getElementById("mapQueryInput")?.addEventListener("input", (e) => { state.mapQuery = e.target.value; });
  document.getElementById("mapQueryInput")?.addEventListener("keydown", (e) => { if (e.key === "Enter") runMapSearch(); });
  document.getElementById("mapAsOfInput")?.addEventListener("input", (e) => { state.mapAsOf = e.target.value; });
  document.getElementById("btnMapSearch")?.addEventListener("click", () => runMapSearch());
  document.getElementById("btnMapExpandClose")?.addEventListener("click", () => { state.mapExpand = null; render(); });
  document.querySelectorAll("[data-map-expand]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ref = btn.getAttribute("data-map-expand");
      const line = Number(btn.getAttribute("data-map-line") || 1);
      const end = btn.getAttribute("data-map-end") ? Number(btn.getAttribute("data-map-end")) : undefined;
      openMapExpand(ref, line, end);
    });
  });
  document.getElementById("btnAddOpinion")?.addEventListener("click", async () => {
    if (!state.projectRoot) return;
    const text = document.getElementById("newOpinionText")?.value?.trim();
    const targetCard = document.getElementById("newOpinionCard")?.value?.trim() || undefined;
    if (!text) { setStatus("请输入意见正文。", true); return; }
    const res = await callAppTool("app_map_opinions", { projectRoot: state.projectRoot, op: "add", text, targetCard });
    setStatus(res?.ok ? "意见已暂存（与 DSH 看板和记忆枢纽共用）。" : (res?.reason || "暂存失败"), !res?.ok);
    await refreshMapView();
  });
  document.querySelectorAll("[data-opinion-op]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!state.projectRoot) return;
      const op = btn.getAttribute("data-opinion-op");
      const id = btn.getAttribute("data-opinion-id");
      const res = await callAppTool("app_map_opinions", { projectRoot: state.projectRoot, op, id });
      setStatus(res?.ok ? `意见状态已更新（${op}）` : (res?.reason || "操作失败"), !res?.ok);
      await refreshMapView();
    });
  });

  // G4 只读视图交互
  document.querySelectorAll("[data-read-archive]").forEach((el) => {
    el.addEventListener("click", () => openReadOnlyFile(el.getAttribute("data-read-archive"), "archive"));
  });
  document.querySelectorAll("[data-read-capsule]").forEach((el) => {
    el.addEventListener("click", () => openReadOnlyFile(el.getAttribute("data-read-capsule"), "capsule"));
  });
  document.querySelectorAll("[data-log-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.logView = btn.getAttribute("data-log-view");
      refreshLogsView(0);
    });
  });
  const logInput = document.getElementById("logSearchInput");
  if (logInput) {
    logInput.addEventListener("input", (e) => { state.logQuery = e.target.value; });
    logInput.addEventListener("keydown", (e) => { if (e.key === "Enter") refreshLogsView(0); });
  }
  document.getElementById("btnLogSearch")?.addEventListener("click", () => refreshLogsView(0));
  document.getElementById("btnLogPrev")?.addEventListener("click", () => {
    const step = state.bootstrap?.effectiveSettings?.logDefaultLimit || 30;
    refreshLogsView(Math.max(0, (state.logData?.cursor || 0) - step));
  });
  document.getElementById("btnLogNext")?.addEventListener("click", () => {
    if (state.logData?.nextCursor != null) refreshLogsView(state.logData.nextCursor);
  });

  // 核心看板搜索、分页与筛选
  const searchInput = document.getElementById("searchInput");
  if (searchInput) {
    searchInput.addEventListener("input", (e) => { state.searchQuery = e.target.value; });
    searchInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { state.searchPage = 1; refreshList(); } });
  }
  document.getElementById("btnSearch")?.addEventListener("click", () => { state.searchPage = 1; refreshList(); });
  document.getElementById("btnClearSearch")?.addEventListener("click", () => {
    state.searchQuery = "";
    state.kindFilter = "all";
    state.searchPage = 1;
    refreshList();
  });
  document.getElementById("btnPrevPage")?.addEventListener("click", () => {
    if (state.searchPage > 1) { state.searchPage -= 1; refreshList(); }
  });
  document.getElementById("btnNextPage")?.addEventListener("click", () => {
    if (state.searchPage < state.searchTotalPages) { state.searchPage += 1; refreshList(); }
  });
  document.querySelectorAll("[data-kind]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.kindFilter = btn.getAttribute("data-kind");
      state.searchQuery = "";
      refreshList();
    });
  });
  document.querySelectorAll("[data-open-kind]").forEach((el) => {
    el.addEventListener("click", () => {
      stashCurrentDraft();
      openItem(el.getAttribute("data-open-kind"), el.getAttribute("data-open-key"));
    });
  });

  document.getElementById("sectionSelect")?.addEventListener("change", (e) => {
    if (!state.selectedItem) return;
    stashCurrentDraft();
    openItem(state.selectedItem.kind, state.selectedItem.key, e.target.value || null);
  });

  document.getElementById("editTitle")?.addEventListener("input", (e) => {
    if (state.selectedItem) state.selectedItem.editTitle = e.target.value;
  });
  document.querySelectorAll("[data-card-field]").forEach((el) => {
    const handler = (e) => {
      if (!state.selectedItem) return;
      state.selectedItem.formFields = state.selectedItem.formFields || {};
      state.selectedItem.formFields[el.getAttribute("data-card-field")] = e.target.value;
    };
    el.addEventListener("input", handler);
    el.addEventListener("change", handler);
  });
  document.getElementById("editExtraFields")?.addEventListener("input", (e) => {
    if (state.selectedItem) state.selectedItem.extraFieldsText = e.target.value;
  });
  document.getElementById("editBody")?.addEventListener("input", (e) => {
    if (state.selectedItem) state.selectedItem.editBody = e.target.value;
  });
  document.getElementById("btnPreview")?.addEventListener("click", () => handleSaveOrPreview(true));
  document.getElementById("btnSave")?.addEventListener("click", () => handleSaveOrPreview(false));
  document.getElementById("btnDownloadDraft")?.addEventListener("click", () => downloadCurrentDraft());

  // 原则审批按钮
  document.getElementById("btnGrantWindow")?.addEventListener("click", async () => {
    if (!state.projectRoot) return;
    const res = await callAppTool("app_principles_grant_window", { projectRoot: state.projectRoot, minutes: 10 });
    setStatus(res.ok ? `已开启 10 分钟单次授权窗口（至 ${res.expiresAt}）` : res.error, !res.ok);
    await refreshPrinciples();
  });
  document.querySelectorAll("[data-approve]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const res = await callAppTool("app_principles_decide", { proposalId: btn.getAttribute("data-approve"), approve: true });
      setStatus(res.ok ? "已批准提案并写入 PRINCIPLES.md" : res.error, !res.ok);
      await refreshPrinciples();
    });
  });
  document.querySelectorAll("[data-reject]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const res = await callAppTool("app_principles_decide", { proposalId: btn.getAttribute("data-reject"), approve: false });
      setStatus(res.ok ? "已拒绝该提案" : res.error, !res.ok);
      await refreshPrinciples();
    });
  });

  // 设置面板分页、保存、广播与扩展管理
  document.querySelectorAll("[data-settings-page]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.settingsPage = btn.getAttribute("data-settings-page");
      render();
    });
  });
  document.getElementById("btnBroadcastSettings")?.addEventListener("click", async () => {
    const res = await callAppTool("app_workbench_broadcast_settings", {});
    setStatus(res.ok ? `已推送最新设置到所有活跃对话（广播 #${res.broadcast?.seq}）。` : "推送失败", !res.ok);
    await refreshBootstrap(state.projectRoot);
  });
  document.getElementById("btnSaveSettings")?.addEventListener("click", async () => {
    const patch = {};
    document.querySelectorAll("[data-setting-key]").forEach((el) => {
      const k = el.getAttribute("data-setting-key");
      const kind = el.getAttribute("data-setting-kind");
      if (kind === "boolean") patch[k] = el.checked;
      else if (kind === "number") patch[k] = Number(el.value);
      else if (kind === "tiers") patch[k] = el.value;
      else patch[k] = el.value;
    });
    const logInputs = document.querySelectorAll("[data-log-level]");
    if (logInputs.length > 0) {
      patch.logLevels = {};
      logInputs.forEach((el) => { patch.logLevels[el.getAttribute("data-log-level")] = el.checked; });
    }
    const res = await callAppTool("app_workbench_save_settings", { patch });
    setStatus(res.ok ? "设置已保存并自动广播至所有活跃对话。" : (res.error || "保存失败"), !res.ok);
    await refreshBootstrap(state.projectRoot);
  });
  document.getElementById("btnAddExt")?.addEventListener("click", async () => {
    if (!state.projectRoot) return;
    const id = document.getElementById("newExtId")?.value?.trim();
    const name = document.getElementById("newExtName")?.value?.trim();
    const mode = document.getElementById("newExtMode")?.value || "plain";
    if (!id) { setStatus("请先填写扩展记忆 ID。", true); return; }
    const res = await callAppTool("app_workbench_extension_op", { projectRoot: state.projectRoot, op: "register", id, name: name || id, mode, injectSummary: true });
    setStatus(res.ok ? `已注册扩展记忆 ${id} (${mode})` : (res.error || "注册失败"), !res.ok);
    await refreshBootstrap(state.projectRoot);
  });
  document.querySelectorAll("[data-copy-text]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const txt = btn.getAttribute("data-copy-text") || "";
      try {
        await navigator.clipboard.writeText(txt);
        setStatus("已复制到剪贴板：" + txt);
      } catch {
        setStatus("请手动选中输入框复制：" + txt);
      }
    });
  });
  document.querySelectorAll("[data-remove-ext]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!state.projectRoot) return;
      const id = btn.getAttribute("data-remove-ext");
      const res = await callAppTool("app_workbench_extension_op", { projectRoot: state.projectRoot, op: "remove", id });
      setStatus(res.ok ? `已移除扩展记忆注册：${id}` : (res.error || "移除失败"), !res.ok);
      await refreshBootstrap(state.projectRoot);
    });
  });
}

app.ontoolinput = () => {
  rootEl.innerHTML = `<div class="empty">正在加载项目台账工作台...</div>`;
};

app.ontoolresult = async (result) => {
  const sc = result?.structuredContent;
  if (sc?.viewMode === "checkpoint") {
    state.viewMode = "checkpoint";
    state.checkpointData = sc;
    render();
    return;
  }
  state.viewMode = "workbench";
  if (sc?.initialTab) state.activeTab = sc.initialTab;
  if (sc?.ok && sc.projects) {
    state.bootstrap = sc;
    state.projectRoot = sc.activeProjectRoot || null;
    state.authWindow = sc.principleAuthWindow || { active: false };
    if (state.projectRoot) {
      await Promise.all([refreshList(), refreshPrinciples()]);
    }
    render();
  } else {
    await refreshBootstrap();
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init() {
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  const caps = app.getHostCapabilities();
  state.canSendMessage = Boolean(caps?.message);
  if (!state.bootstrap && state.viewMode === "workbench") {
    await refreshBootstrap();
  }
}

init().catch((err) => {
  rootEl.innerHTML = `<div class="banner err">工作台初始化失败：${escapeHtml(err?.message || err)}</div>`;
});
