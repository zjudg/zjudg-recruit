// Main content script - modular version
import { findAdapter, isSearchPage } from './modules/adapters.js';
import { buildResponse, resolvePageContext } from './modules/page-parser.js';
import { applyCurrentJob } from './modules/apply-handler.js';
import { greetCurrentJob } from './modules/greet-handler.js';
import { storageGet, storageSet, sleep, normalizeText } from './modules/utils.js';
import { STORAGE_KEYS, DEFAULT_PAGE_LIMIT } from './modules/constants.js';

let pendingRunScheduled = false;
let pendingRetryCount = 0;

// Job key generation
function makeJobKey(job) {
  return [
    normalizeText(job.title),
    normalizeText(job.company),
    normalizeText(job.salaryText),
    normalizeText(job.experienceText),
    normalizeText(job.jobUrl)
  ].join("__");
}

// Job merging
function mergeJobs(existingJobs, incomingJobs) {
  const seen = new Set(existingJobs.map(makeJobKey));
  const merged = [...existingJobs];

  incomingJobs.forEach((job) => {
    const key = makeJobKey(job);
    if (seen.has(key)) {
      return;
    }

    seen.add(key);
    merged.push(job);
  });

  return merged;
}

// Pagination helpers
function getNextPageControl() {
  const nodes = Array.from(document.querySelectorAll("a, button"));
  return nodes.find((node) => {
    const text = normalizeText(node.textContent);
    if (!text.includes("下一页")) {
      return false;
    }

    if (node.disabled || node.getAttribute("aria-disabled") === "true") {
      return false;
    }

    const className = typeof node.className === "string" ? node.className : "";
    return !/disabled/i.test(className);
  }) || null;
}

function getSafeAnchorHref(node) {
  if (!node || node.tagName !== "A") {
    return "";
  }

  const rawHref = node.getAttribute("href") || "";
  if (!rawHref || /^javascript:/i.test(rawHref)) {
    return "";
  }

  try {
    return new URL(rawHref, window.location.href).toString();
  } catch (_error) {
    return "";
  }
}

function getSearchStartUrl() {
  const url = new URL(window.location.href);
  url.searchParams.delete("page");
  return url.toString();
}

function buildNextPageUrl(nextControl) {
  const href = getSafeAnchorHref(nextControl);
  if (href) {
    return href;
  }

  const url = new URL(window.location.href);
  const currentPage = Number(url.searchParams.get("page") || "1");
  url.searchParams.set("page", String(currentPage + 1));
  return url.toString();
}

// Session management
async function persistCrawlSnapshot(session, hint) {
  const adapter = findAdapter();
  await storageSet({
    [STORAGE_KEYS.lastResult]: {
      payload: {
        supported: true,
        site: adapter?.site || "",
        pageType: "search",
        crawledPages: session.pagesProcessed,
        pageLimit: session.pageLimit,
        totalVisibleJobs: session.totalVisibleJobs,
        matchedJobsCount: session.jobs.length,
        applyReadyJobs: session.jobs.filter((job) => job.jobUrl).length,
        fontFaceCssRules: session.fontFaceCssRules || [],
        jobs: session.jobs,
        hint
      },
      updatedAt: new Date().toISOString()
    },
    [STORAGE_KEYS.crawlSession]: session
  });
}

async function finalizeCrawlSession(session, hint) {
  const adapter = findAdapter();
  await storageSet({
    [STORAGE_KEYS.lastResult]: {
      payload: {
        supported: true,
        site: adapter?.site || "",
        pageType: "search",
        crawledPages: session.pagesProcessed,
        pageLimit: session.pageLimit,
        totalVisibleJobs: session.totalVisibleJobs,
        matchedJobsCount: session.jobs.length,
        applyReadyJobs: session.jobs.filter((job) => job.jobUrl).length,
        fontFaceCssRules: session.fontFaceCssRules || [],
        jobs: session.jobs,
        hint
      },
      updatedAt: new Date().toISOString()
    },
    [STORAGE_KEYS.pendingAction]: null,
    [STORAGE_KEYS.crawlSession]: null
  });
}

async function continueCrawlSession(session) {
  const payload = buildResponse();
  const currentUrl = window.location.href;

  if (session.processedUrls.includes(currentUrl)) {
    return;
  }

  session.processedUrls.push(currentUrl);
  session.pagesProcessed += 1;
  session.totalVisibleJobs += payload.totalVisibleJobs;
  session.fontFaceCssRules = [
    ...new Set([...(session.fontFaceCssRules || []), ...(payload.fontFaceCssRules || [])])
  ];
  session.jobs = mergeJobs(session.jobs, payload.jobs);

  const nextControl = getNextPageControl();
  const reachedLimit = session.pagesProcessed >= session.pageLimit;

  if (reachedLimit || !nextControl) {
    const hint = session.jobs.length
      ? `同步完成，已汇总 ${session.pagesProcessed} 页职位。`
      : `已检查 ${session.pagesProcessed} 页，但没有识别到可同步职位。`;
    await finalizeCrawlSession(session, hint);
    return;
  }

  await persistCrawlSnapshot(
    session,
    `正在同步第 ${session.pagesProcessed + 1} 页，当前已收集 ${session.jobs.length} 个职位。`
  );

  const nextPageUrl = buildNextPageUrl(nextControl);
  window.setTimeout(() => {
    window.location.href = nextPageUrl;
  }, 500);
}

async function runPendingActionIfNeeded() {
  const adapter = findAdapter();
  if (!adapter) {
    return false;
  }

  const items = await storageGet([STORAGE_KEYS.pendingAction, STORAGE_KEYS.crawlSession]);
  const pendingAction = items[STORAGE_KEYS.pendingAction];
  const crawlSession = items[STORAGE_KEYS.crawlSession];

  if (pendingAction?.type !== "SYNC_JOBS" || !crawlSession?.active) {
    return false;
  }

  const pageContext = resolvePageContext(adapter);
  if (pageContext.type !== "search" || !pageContext.cards.length) {
    return false;
  }

  await continueCrawlSession(crawlSession);
  return true;
}

function schedulePendingActionRunner() {
  if (pendingRunScheduled) {
    return;
  }

  pendingRunScheduled = true;

  const attempt = async () => {
    try {
      const processed = await runPendingActionIfNeeded();
      if (processed) {
        pendingRunScheduled = false;
        pendingRetryCount = 0;
        return;
      }
    } catch (_error) {
      pendingRunScheduled = false;
      pendingRetryCount = 0;
      return;
    }

    pendingRetryCount += 1;
    if (pendingRetryCount >= 12) {
      pendingRunScheduled = false;
      pendingRetryCount = 0;
      return;
    }

    window.setTimeout(attempt, 1200);
  };

  window.setTimeout(attempt, 300);
}

async function startJobSearch() {
  const adapter = findAdapter();
  const pageContext = adapter ? resolvePageContext(adapter) : null;

  if (!adapter || pageContext?.type !== "search") {
    return {
      supported: Boolean(adapter),
      site: adapter?.site || "",
      pageType: pageContext?.type || "unknown",
      crawledPages: 0,
      pageLimit: DEFAULT_PAGE_LIMIT,
      totalVisibleJobs: 0,
      matchedJobsCount: 0,
      applyReadyJobs: 0,
      jobs: [],
      hint: "请先在搜索页输入条件，再点击同步职位。"
    };
  }

  const startUrl = getSearchStartUrl();
  const needsResetToFirstPage = window.location.href !== startUrl;

  await storageSet({
    [STORAGE_KEYS.crawlSession]: {
      active: true,
      type: "SYNC_JOBS",
      startUrl,
      pageLimit: DEFAULT_PAGE_LIMIT,
      pagesProcessed: 0,
      totalVisibleJobs: 0,
      fontFaceCssRules: [],
      jobs: [],
      processedUrls: [],
      startedAt: new Date().toISOString()
    },
    [STORAGE_KEYS.pendingAction]: {
      type: "SYNC_JOBS",
      createdAt: Date.now()
    }
  });

  if (needsResetToFirstPage) {
    window.location.href = startUrl;
  } else {
    window.setTimeout(() => {
      runPendingActionIfNeeded().catch(() => {});
    }, 100);
  }

  return {
    supported: true,
    site: adapter.site,
    pageType: "search",
    navigating: true,
    crawledPages: 0,
    pageLimit: DEFAULT_PAGE_LIMIT,
    totalVisibleJobs: 0,
    matchedJobsCount: 0,
    applyReadyJobs: 0,
    jobs: [],
    hint: "正在同步当前搜索结果..."
  };
}

// Message handler
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "GET_SITE_STATE") {
    const adapter = findAdapter();
    const pageContext = adapter ? resolvePageContext(adapter) : null;

    sendResponse({
      supported: Boolean(adapter),
      site: adapter?.site || "",
      title: document.title,
      url: window.location.href,
      pageType: pageContext?.type || "unknown",
      selectorUsed: pageContext?.selector || "",
      visibleCards: pageContext?.cards?.length || 0
    });
    return false;
  }

  if (message.type === "SYNC_JOBS") {
    startJobSearch().then(sendResponse);
    return true;
  }

  if (message.type === "GREET_CURRENT_JOB") {
    sendResponse(greetCurrentJob());
    return false;
  }

  if (message.type === "APPLY_CURRENT_JOB") {
    applyCurrentJob(message.payload).then(sendResponse);
    return true;
  }

  return false;
});

// Initialize
if (document.readyState === "complete" || document.readyState === "interactive") {
  schedulePendingActionRunner();
} else {
  document.addEventListener("readystatechange", () => {
    if (document.readyState === "complete" || document.readyState === "interactive") {
      schedulePendingActionRunner();
    }
  });
}

window.addEventListener("load", () => {
  schedulePendingActionRunner();
});
