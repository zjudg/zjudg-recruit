const siteStatus = document.getElementById("site-status");
const resumeSummary = document.getElementById("resume-summary");
const syncStatus = document.getElementById("sync-status");
const summary = document.getElementById("summary");
const syncBtn = document.getElementById("sync-btn");
const saveResumeBtn = document.getElementById("save-resume-btn");
const resumeFileInput = document.getElementById("resume-file");
const selectAll = document.getElementById("select-all");
const actionsGrid = document.getElementById("actions-grid");
const greetActionCard = document.getElementById("greet-action-card");
const applyActionCard = document.getElementById("apply-action-card");
const greetSelectedBtn = document.getElementById("greet-selected-btn");
const applySelectedBtn = document.getElementById("apply-selected-btn");
const jobList = document.getElementById("job-list");

const EXTENSION_READY = Boolean(
  window.chrome?.runtime?.id &&
  window.chrome?.storage?.local &&
  window.chrome?.tabs &&
  window.chrome?.scripting
);

const STORAGE_KEYS = {
  defaultResume: "recruitUtils.defaultResume",
  lastResult: "recruitUtils.lastResult",
  appliedJobs: "recruitUtils.appliedJobs"
};

const MAX_RESUME_SIZE_BYTES = 4 * 1024 * 1024;
const SALARY_FONT_STYLE_ID = "recruit-utils-salary-fonts";

let defaultResume = null;
let lastResult = null;
let currentJobs = [];
let visibleJobs = [];
let selectedJobKeys = new Set();
let jobActionStatus = {};
let resumePickerOpenedByButton = false;
let batchRunning = false;
let currentSiteState = null;

function sleep(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function setElementText(element, value) {
  if (element) {
    element.textContent = value;
  }
}

function setStatusText(value) {
  setElementText(syncStatus, value);
}

function applySiteCapabilities(state = null) {
  currentSiteState = state;

  const supportsGreet = state?.supportsGreet !== false;
  const supportsApply = state?.supportsApply !== false;
  const supportsResumeUpload = state?.supportsResumeUpload !== false;

  if (greetActionCard) {
    greetActionCard.style.display = supportsGreet ? "" : "none";
  }

  if (applyActionCard) {
    applyActionCard.style.display = supportsApply ? "" : "none";
  }

  if (saveResumeBtn) {
    saveResumeBtn.style.display = supportsResumeUpload ? "" : "none";
  }

  if (resumeSummary) {
    resumeSummary.style.display = supportsResumeUpload ? "" : "none";
  }

  const visibleActionCount = [supportsGreet, supportsApply].filter(Boolean).length;
  if (actionsGrid) {
    actionsGrid.classList.toggle("compact-grid--single", visibleActionCount <= 1);
  }
}

function storageGet(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(keys, (items) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      resolve(items);
    });
  });
}

function storageSet(items) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(items, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      resolve();
    });
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("简历文件读取失败"));
    reader.readAsDataURL(file);
  });
}

function shouldReinjectContentScript(errorMessage = "") {
  return /Receiving end does not exist|Could not establish connection/i.test(errorMessage);
}

function queryActiveTab() {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      const [tab] = tabs || [];
      if (!tab?.id) {
        reject(new Error("无法读取当前标签页"));
        return;
      }

      resolve(tab);
    });
  });
}

function executeContentScript(tabId) {
  return new Promise((resolve, reject) => {
    chrome.scripting.executeScript(
      {
        target: { tabId },
        files: ["content.js"]
      },
      () => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }

        resolve();
      }
    );
  });
}

function sendMessageToTab(tabId, type, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, { type, payload }, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      resolve(response);
    });
  });
}

async function askContentScript(type, payload = {}) {
  const tab = await queryActiveTab();

  try {
    return await sendMessageToTab(tab.id, type, payload);
  } catch (error) {
    if (!shouldReinjectContentScript(error.message)) {
      throw error;
    }

    await executeContentScript(tab.id);
    await sleep(200);
    return sendMessageToTab(tab.id, type, payload);
  }
}

function ensureSalaryFonts(cssRules = []) {
  if (!cssRules.length) {
    return;
  }

  let style = document.getElementById(SALARY_FONT_STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = SALARY_FONT_STYLE_ID;
    document.head.appendChild(style);
  }

  const existing = new Set(style.textContent.split("\n").filter(Boolean));
  const nextRules = cssRules.filter((rule) => !existing.has(rule));
  if (!nextRules.length) {
    return;
  }

  style.textContent = `${style.textContent}\n${nextRules.join("\n")}`.trim();
}

function formatSummary(payload) {
  const totalVisibleJobs = payload?.totalVisibleJobs ?? 0;
  const syncedJobs = payload?.jobs?.length ?? 0;
  const applyReadyJobs = payload?.applyReadyJobs ?? 0;
  return `岗位总数：${totalVisibleJobs} | 同步岗位：${syncedJobs} | 可投递：${applyReadyJobs}`;
}

function jobKey(job) {
  return [
    job.title || "",
    job.company || "",
    job.salaryText || "",
    job.experienceText || "",
    job.jobUrl || ""
  ].join("__");
}

function getJobStatus(job) {
  return jobActionStatus[jobKey(job)] || null;
}

function isJobLocked(job) {
  const status = getJobStatus(job);
  return status?.type === "success" && status?.action === "apply";
}

function isJobSelectable(job) {
  return Boolean(job?.jobUrl && !isJobLocked(job));
}

function getSelectableJobs(jobs) {
  return jobs.filter(isJobSelectable);
}

function pruneSelectedJobKeys() {
  const selectableKeys = new Set(getSelectableJobs(currentJobs).map(jobKey));
  selectedJobKeys = new Set([...selectedJobKeys].filter((key) => selectableKeys.has(key)));
}

async function persistJobStatuses() {
  await storageSet({ [STORAGE_KEYS.appliedJobs]: jobActionStatus });
}

async function setJobStatus(job, status) {
  jobActionStatus[jobKey(job)] = status;
  await persistJobStatuses();
}

function getJobStatusMarkup(job) {
  const status = getJobStatus(job);
  if (!status) {
    return '<span class="job-item__status">待处理</span>';
  }

  if (status.type === "running") {
    return `<span class="job-item__status job-item__status--running">${escapeHtml(status.text)}</span>`;
  }

  if (status.type === "success" && status.action === "greet") {
    return `<span class="job-item__status job-item__status--success">${escapeHtml(status.text)}</span>`;
  }

  if (status.type === "success" && status.action === "apply") {
    return `<span class="job-item__status job-item__status--locked">${escapeHtml(status.text)}</span>`;
  }

  return `<span class="job-item__status job-item__status--error">${escapeHtml(status.text)}</span>`;
}

function updateSelectionState() {
  pruneSelectedJobKeys();

  const selectableVisibleJobs = getSelectableJobs(visibleJobs);
  const selectedVisibleCount = selectableVisibleJobs.filter((job) => selectedJobKeys.has(jobKey(job))).length;
  const selectedTotalCount = getSelectableJobs(currentJobs).filter((job) => selectedJobKeys.has(jobKey(job))).length;

  selectAll.checked = selectableVisibleJobs.length > 0 && selectedVisibleCount === selectableVisibleJobs.length;
  selectAll.indeterminate = selectedVisibleCount > 0 && selectedVisibleCount < selectableVisibleJobs.length;

  greetSelectedBtn.disabled = batchRunning || selectedTotalCount === 0;
  applySelectedBtn.disabled = batchRunning || selectedTotalCount === 0 || !defaultResume;
  syncBtn.disabled = batchRunning;
  saveResumeBtn.disabled = batchRunning;
}

function renderEmptyJobs(message) {
  jobList.innerHTML = `<div class="job-list__empty">${escapeHtml(message)}</div>`;
}

function renderJobs(payload = null) {
  ensureSalaryFonts(payload?.fontFaceCssRules || []);
  currentJobs = payload?.jobs || [];
  visibleJobs = currentJobs;
  pruneSelectedJobKeys();

  if (!currentJobs.length) {
    setElementText(summary, formatSummary(payload));
    renderEmptyJobs("还没有同步到职位，请先在招聘网站搜索结果页点击“同步职位”。");
    updateSelectionState();
    return;
  }

  setElementText(summary, formatSummary(payload));
  jobList.innerHTML = visibleJobs.map((job) => {
    const key = jobKey(job);
    const locked = isJobLocked(job);
    const selectable = isJobSelectable(job);
    const checked = selectedJobKeys.has(key) ? "checked" : "";
    const disabled = selectable ? "" : "disabled";
    const salaryStyle = job.salaryFontFamily
      ? ` style="font-family: ${escapeHtml(job.salaryFontFamily)};"`
      : "";
    const salaryMarkup = job.salaryText
      ? `<span class="job-item__salary"${salaryStyle}>${escapeHtml(job.salaryText)}</span>`
      : '<span class="job-item__salary job-item__salary--empty">薪资未识别</span>';

    const tags = [
      job.experienceText ? `<span class="tag">${escapeHtml(job.experienceText)}</span>` : "",
      job.canApply ? '<span class="tag tag--active">可操作</span>' : '<span class="tag">仅展示</span>',
      locked ? '<span class="tag tag--locked">已投递</span>' : ""
    ].filter(Boolean).join("");

    const viewLink = job.jobUrl
      ? `<a class="job-item__link" href="${escapeHtml(job.jobUrl)}" target="_blank" rel="noreferrer">查看职位</a>`
      : '<span class="job-item__link job-item__link--disabled">无详情链接</span>';

    return [
      `<label class="job-item ${locked ? "job-item--locked" : ""}">`,
      '  <div class="job-item__header">',
      `    <input class="job-item__checkbox" type="checkbox" data-job-key="${encodeURIComponent(key)}" ${checked} ${disabled}>`,
      '    <div class="job-item__body">',
      '      <div class="job-item__heading">',
      `        <p class="job-item__title">${escapeHtml(job.title || "未命名职位")}</p>`,
      `        ${salaryMarkup}`,
      "      </div>",
      `      <p class="job-item__meta">${escapeHtml(job.company || "未知公司")}</p>`,
      `      <div class="job-item__tags">${tags}</div>`,
      '      <div class="job-item__footer">',
      `        ${getJobStatusMarkup(job)}`,
      `        ${viewLink}`,
      "      </div>",
      "    </div>",
      "  </div>",
      "</label>"
    ].join("");
  }).join("");

  updateSelectionState();
}

function renderResultCard(payload = null, statusText = "") {
  if (payload?.hint) {
    setStatusText(payload.hint);
  }

  if (statusText) {
    setStatusText(statusText);
  }

  if (!payload) {
    setElementText(summary, formatSummary(null));
    renderEmptyJobs("还没有同步到职位，请先在招聘网站搜索结果页点击“同步职位”。");
    updateSelectionState();
    return;
  }

  renderJobs(payload);
}

function renderResumeSummary() {
  const textNode = saveResumeBtn?.querySelector("span:last-child") || null;
  if (!defaultResume) {
    setElementText(resumeSummary, "默认简历：未上传");
    if (textNode) {
      textNode.textContent = "上传简历";
    }
    return;
  }

  setElementText(resumeSummary, `默认简历：${defaultResume.name}`);
  if (textNode) {
    textNode.textContent = "更换简历";
  }
}

async function saveResume() {
  if (!EXTENSION_READY) {
    setStatusText("当前是本地预览模式，请在浏览器扩展弹窗中上传简历。");
    return;
  }

  const [file] = resumeFileInput.files || [];
  if (!file) {
    resumePickerOpenedByButton = true;
    resumeFileInput.click();
    return;
  }

  if (file.size > MAX_RESUME_SIZE_BYTES) {
    setStatusText("简历文件不能超过 4MB。");
    return;
  }

  try {
    setStatusText("正在保存默认简历...");

    const dataUrl = await readFileAsDataUrl(file);
    const resumeName = file.name.replace(/\.[^.]+$/, "");
    defaultResume = {
      id: `resume-${Date.now()}`,
      name: resumeName,
      fileName: file.name,
      mimeType: file.type || "application/octet-stream",
      dataUrl,
      uploadedAt: new Date().toISOString()
    };

    await storageSet({ [STORAGE_KEYS.defaultResume]: defaultResume });
    resumeFileInput.value = "";
    renderResumeSummary();
    updateSelectionState();
    setStatusText(`已保存默认简历：${defaultResume.name}`);
  } catch (error) {
    setStatusText(`保存简历失败：${error.message}`);
  }
}

async function loadAppState() {
  if (!EXTENSION_READY) {
    setElementText(siteStatus, "当前为本地预览模式");
    renderResumeSummary();
    renderResultCard(null, "请在扩展弹窗中使用同步、打招呼和投递功能。");
    return;
  }

  const items = await storageGet([
    STORAGE_KEYS.defaultResume,
    STORAGE_KEYS.lastResult,
    STORAGE_KEYS.appliedJobs
  ]);

  defaultResume = items[STORAGE_KEYS.defaultResume] || null;
  lastResult = items[STORAGE_KEYS.lastResult] || null;
  jobActionStatus = items[STORAGE_KEYS.appliedJobs] || {};

  renderResumeSummary();

  if (lastResult?.payload) {
    renderResultCard(lastResult.payload);
    return;
  }

  renderResultCard(null, "等待同步...");
}

async function loadSiteState() {
  if (!EXTENSION_READY) {
    return;
  }

  try {
    const state = await askContentScript("GET_SITE_STATE");
    if (!state?.supported) {
      setElementText(siteStatus, "当前页面不是已适配的招聘站点");
      applySiteCapabilities(null);
      return;
    }

    applySiteCapabilities(state);
    setElementText(siteStatus, `已识别：${state.site}`);

    if (state.site === "BOSS直聘" && state.supportsApply === false) {
      setStatusText("BOSS 直聘当前仅支持打招呼功能");
    } else if (state.site === "智联招聘" && state.supportsGreet === false) {
      setStatusText("智联招聘当前仅支持投递功能");
    }
  } catch (error) {
    setElementText(siteStatus, `页面识别失败：${error.message}`);
  }
}

async function syncJobs() {
  if (!EXTENSION_READY) {
    setStatusText("当前是本地预览模式，请在扩展弹窗中使用同步功能。");
    return;
  }

  try {
    batchRunning = true;
    selectedJobKeys = new Set();
    updateSelectionState();
    renderResultCard(null, "正在同步当前搜索结果...");

    const payload = await askContentScript("SYNC_JOBS");
    lastResult = payload ? { payload, updatedAt: new Date().toISOString() } : null;

    if (payload) {
      renderResultCard(payload, payload.hint || "同步完成");
    } else {
      renderResultCard(null, "同步失败：页面没有返回结果。");
    }
  } catch (error) {
    renderResultCard(null, `同步失败：${error.message}`);
  } finally {
    batchRunning = false;
    updateSelectionState();
  }
}

function getSelectedJobs() {
  pruneSelectedJobKeys();
  return currentJobs.filter((job) => selectedJobKeys.has(jobKey(job)) && isJobSelectable(job));
}

function formatActionTimeLabel(prefix) {
  return `${prefix} ${new Date().toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit"
  })}`;
}

async function runJobAction(action) {
  if (!EXTENSION_READY) {
    setStatusText("当前是本地预览模式，请在扩展弹窗中执行批量操作。");
    return;
  }

  if (action === "apply" && !defaultResume) {
    setStatusText("请先上传默认简历。");
    return;
  }

  const selectedJobs = getSelectedJobs();
  if (!selectedJobs.length) {
    setStatusText("请先勾选职位。");
    return;
  }

  const messageType = action === "greet" ? "GREET_CURRENT_JOB" : "APPLY_CURRENT_JOB";
  const runningPrefix = action === "greet" ? "打招呼中" : "投递中";
  const successPrefix = action === "greet" ? "已打招呼" : "已投递";

  try {
    batchRunning = true;
    updateSelectionState();

    const tab = await queryActiveTab();
    let successCount = 0;

    for (const [index, job] of selectedJobs.entries()) {
      await setJobStatus(job, {
        type: "running",
        action,
        text: `${runningPrefix} ${index + 1}/${selectedJobs.length}`
      });
      renderJobs(lastResult?.payload || null);
      setStatusText(`正在处理 ${index + 1}/${selectedJobs.length}：${job.title}`);

      await new Promise((resolve, reject) => {
        chrome.tabs.update(tab.id, { url: job.jobUrl }, () => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }

          resolve();
        });
      });

      await sleep(1800);

      const response = await askContentScript(messageType, {
        resume: action === "apply" ? defaultResume : null,
        resumeName: defaultResume?.name || "",
        jobTitle: job.title
      });

      if (response?.ok) {
        successCount += 1;
        if (action === "apply") {
          selectedJobKeys.delete(jobKey(job));
        }

        await setJobStatus(job, {
          type: "success",
          action,
          text: formatActionTimeLabel(successPrefix)
        });
      } else {
        // Log diagnostic information if available
        if (response?.diagnostics) {
          console.group(`[投递失败诊断] ${job.title}`);
          console.log('失败原因:', response.reason);
          console.log('失败步骤:', response.diagnostics.failedAt);
          console.log('页面URL:', response.diagnostics.pageUrl);
          console.log('详细日志:', response.diagnostics.steps);
          console.groupEnd();
        }
        
        await setJobStatus(job, {
          type: "error",
          action,
          text: response?.reason || `${action === "greet" ? "打招呼" : "投递"}失败`
        });
      }

      renderJobs(lastResult?.payload || null);
    }

    const actionLabel = action === "greet" ? "打招呼" : "投递";
    setStatusText(`${actionLabel}完成：成功 ${successCount}/${selectedJobs.length}`);
  } catch (error) {
    const selectedJobsNow = getSelectedJobs();
    for (const job of selectedJobsNow) {
      const currentStatus = getJobStatus(job);
      if (currentStatus?.type === "running" && currentStatus?.action === action) {
        await setJobStatus(job, {
          type: "error",
          action,
          text: `${action === "greet" ? "打招呼" : "投递"}中断`
        });
      }
    }

    renderJobs(lastResult?.payload || null);
    setStatusText(`${action === "greet" ? "一键打招呼" : "一键投递"}失败：${error.message}`);
  } finally {
    batchRunning = false;
    updateSelectionState();
  }
}

jobList.addEventListener("change", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || target.type !== "checkbox") {
    return;
  }

  const key = decodeURIComponent(target.dataset.jobKey || "");
  if (!key) {
    return;
  }

  if (target.checked) {
    selectedJobKeys.add(key);
  } else {
    selectedJobKeys.delete(key);
  }

  updateSelectionState();
});

selectAll.addEventListener("change", () => {
  const selectableJobs = getSelectableJobs(visibleJobs);

  if (selectAll.checked) {
    selectableJobs.forEach((job) => selectedJobKeys.add(jobKey(job)));
  } else {
    selectableJobs.forEach((job) => selectedJobKeys.delete(jobKey(job)));
  }

  renderJobs(lastResult?.payload || null);
});

syncBtn.addEventListener("click", syncJobs);
saveResumeBtn.addEventListener("click", saveResume);
resumeFileInput.addEventListener("change", () => {
  if (!resumePickerOpenedByButton || !resumeFileInput.files?.length) {
    resumePickerOpenedByButton = false;
    return;
  }

  resumePickerOpenedByButton = false;
  saveResume();
});
greetSelectedBtn.addEventListener("click", () => runJobAction("greet"));
applySelectedBtn.addEventListener("click", () => runJobAction("apply"));

if (EXTENSION_READY) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") {
      return;
    }

    if (changes[STORAGE_KEYS.lastResult]) {
      lastResult = changes[STORAGE_KEYS.lastResult].newValue || null;
      renderResultCard(lastResult?.payload || null);
    }

    if (changes[STORAGE_KEYS.appliedJobs]) {
      jobActionStatus = changes[STORAGE_KEYS.appliedJobs].newValue || {};
      renderJobs(lastResult?.payload || null);
    }

    if (changes[STORAGE_KEYS.defaultResume]) {
      defaultResume = changes[STORAGE_KEYS.defaultResume].newValue || null;
      renderResumeSummary();
      updateSelectionState();
    }
  });
}

Promise.all([loadAppState(), loadSiteState()]).catch((error) => {
  console.error("popup init failed", error);
});
