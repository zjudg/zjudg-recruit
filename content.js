(function () {
  const HIGHLIGHT_STYLE_ID = "recruit-utils-highlight-style";
  const DEFAULT_PAGE_LIMIT = 5;
  const MAX_PENDING_RETRIES = 12;
  const RETRY_DELAY_MS = 1200;
  const SEARCH_PATH_PATTERNS = ["/web/geek/job", "/web/geek/jobs"];
  const STORAGE_KEYS = {
    pendingAction: "recruitUtils.pendingAction",
    lastResult: "recruitUtils.lastResult",
    crawlSession: "recruitUtils.crawlSession"
  };
  const GREET_BUTTON_PATTERNS = ["立即沟通", "打招呼", "聊一聊", "立即联系", "立即沟通TA"];
  const APPLY_BUTTON_PATTERNS = ["立即投递", "投递简历", "申请职位", "立即申请", "投个简历"];

  let pendingRunScheduled = false;
  let pendingRetryCount = 0;

  const adapters = [
    {
      site: "BOSS直聘",
      hosts: ["zhipin.com", "bosszhipin.com"],
      pageTypes: [
        {
          type: "search",
          selectors: [
            ".job-card-wrapper",
            ".search-job-result .job-card-wrapper",
            ".job-list-box .job-card-wrapper",
            ".job-card-wrap",
            ".job-list-box li",
            ".search-job-result li"
          ]
        },
        {
          type: "home",
          selectors: [
            ".hot-job-list .job-card-wrap",
            ".rec-job-list .job-card-wrap",
            ".job-card-wrap",
            ".job-list li"
          ]
        }
      ]
    }
  ];

  function normalizeText(value) {
    return (value || "").replace(/\s+/g, " ").trim();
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

  function findAdapter() {
    const host = window.location.hostname;
    return adapters.find((adapter) => adapter.hosts.some((value) => host.includes(value)));
  }

  function isBossSearchPage() {
    return SEARCH_PATH_PATTERNS.some((path) => window.location.pathname.startsWith(path));
  }

  function getCardContainerFromLink(link) {
    return link.closest(
      ".job-card-wrapper, .job-card-wrap, .job-list-box li, .search-job-result li, li, article, .card-area, .job-card-box"
    );
  }

  function collectFallbackSearchCards() {
    const links = Array.from(document.querySelectorAll('a[href*="/job_detail/"]'));
    const cards = [];
    const seen = new Set();

    links.forEach((link) => {
      const card = getCardContainerFromLink(link);
      if (!card || seen.has(card)) {
        return;
      }

      seen.add(card);
      cards.push(card);
    });

    return cards.slice(0, 40);
  }

  function resolvePageContext(adapter) {
    for (const pageType of adapter.pageTypes) {
      for (const selector of pageType.selectors) {
        const cards = Array.from(document.querySelectorAll(selector));
        if (cards.length > 0) {
          return {
            type: pageType.type,
            selector,
            cards: cards.slice(0, 40)
          };
        }
      }
    }

    if (isBossSearchPage()) {
      const fallbackCards = collectFallbackSearchCards();
      if (fallbackCards.length) {
        return {
          type: "search",
          selector: "fallback:a[href*='/job_detail/']",
          cards: fallbackCards
        };
      }
    }

    return {
      type: isBossSearchPage() ? "search" : "unknown",
      selector: "",
      cards: []
    };
  }

  function injectHighlightStyle() {
    if (document.getElementById(HIGHLIGHT_STYLE_ID)) {
      return;
    }

    const style = document.createElement("style");
    style.id = HIGHLIGHT_STYLE_ID;
    style.textContent = `
      [data-recruit-utils-state="synced"] {
        outline: 2px solid #126f83 !important;
        outline-offset: 2px;
        box-shadow: 0 0 0 4px rgba(18, 111, 131, 0.12) !important;
      }
    `;
    document.head.appendChild(style);
  }

  function sanitizeJobTitle(text = "") {
    return normalizeText(text)
      .replace(/[\uE000-\uF8FF\uFFFD]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function getCardLabel(card) {
    const candidates = [
      ".job-name a",
      ".job-card-left .job-name",
      ".job-name",
      ".job-title",
      "h3",
      "h4",
      ".title",
      "[class*='job-name']",
      "[class*='job-title']"
    ];

    for (const selector of candidates) {
      const element = card.querySelector(selector);
      const text = sanitizeJobTitle(element?.textContent || "");
      if (text) {
        return text.slice(0, 100);
      }
    }

    return sanitizeJobTitle(card.textContent).slice(0, 100);
  }

  function getCompanyName(card) {
    const element = card.querySelector(
      ".company-name, .company-text, .boss-name, .company-tag-list + div, .company-info a, [class*='company']"
    );
    return normalizeText(element?.textContent || "");
  }

  function getJobUrl(card) {
    const anchor = card.querySelector('a[href*="/job_detail/"], .job-name a, .job-card-left a');
    const href = anchor?.getAttribute("href") || "";
    if (!href) {
      return "";
    }

    try {
      return new URL(href, window.location.href).toString();
    } catch (_error) {
      return "";
    }
  }

  function getSalaryElement(card) {
    return card.querySelector(
      ".salary, .job-salary, [class*='salary'], .red, .job-card-right, .job-info .red"
    );
  }

  function getFontFamilyCandidates(fontFamily = "") {
    return fontFamily
      .split(",")
      .map((item) => item.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  }

  function getFontFaceRules(fontFamily = "") {
    const familyNames = new Set(getFontFamilyCandidates(fontFamily));
    if (!familyNames.size) {
      return [];
    }

    const matchedRules = new Set();

    Array.from(document.styleSheets).forEach((sheet) => {
      let rules = null;

      try {
        rules = sheet.cssRules;
      } catch (_error) {
        return;
      }

      if (!rules) {
        return;
      }

      Array.from(rules).forEach((rule) => {
        if (!(rule instanceof CSSFontFaceRule)) {
          return;
        }

        const family = rule.style.getPropertyValue("font-family")
          .trim()
          .replace(/^["']|["']$/g, "");

        if (!familyNames.has(family)) {
          return;
        }

        const baseUrl = sheet.href || window.location.href;
        const cssText = rule.cssText.replace(/url\((['"]?)([^'")]+)\1\)/g, (_match, quote, url) => {
          if (/^(data:|https?:|chrome-extension:|blob:)/i.test(url)) {
            return `url(${quote}${url}${quote})`;
          }

          try {
            return `url(${quote}${new URL(url, baseUrl).toString()}${quote})`;
          } catch (_error) {
            return `url(${quote}${url}${quote})`;
          }
        });

        matchedRules.add(cssText);
      });
    });

    return [...matchedRules];
  }

  function extractSalaryInfo(card) {
    const salaryElement = getSalaryElement(card);
    const rawText = normalizeText(salaryElement?.innerText || salaryElement?.textContent || "");
    const fallbackText = normalizeText(card.textContent);
    const fallbackMatch = fallbackText.match(/\d+(?:\.\d+)?-\d+(?:\.\d+)?(?:K|k|元|万)/);
    const salaryText = rawText || fallbackMatch?.[0] || "";
    const salaryFontFamily = salaryElement ? window.getComputedStyle(salaryElement).fontFamily : "";

    return {
      salaryText,
      salaryFontFamily,
      salaryFontFaceRules: getFontFaceRules(salaryFontFamily)
    };
  }

  function extractExperienceText(card) {
    const text = normalizeText(card.textContent);
    const match = text.match(/经验不限|在校\/应届|应届生|\d+(?:\.\d+)?-\d+(?:\.\d+)?年|\d+(?:\.\d+)?年以上/);
    return match ? match[0] : "";
  }

  function findActionButton(container, patterns) {
    const nodes = Array.from(container.querySelectorAll("button, a"));

    return nodes.find((node) => {
      const text = normalizeText(node.textContent);
      if (!text) {
        return false;
      }

      const style = window.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") {
        return false;
      }

      return patterns.some((pattern) => text.includes(pattern));
    }) || null;
  }

  function findGreetButton(container = document) {
    return findActionButton(container, GREET_BUTTON_PATTERNS);
  }

  function findApplyButton(container = document) {
    return findActionButton(container, APPLY_BUTTON_PATTERNS);
  }

  function extractJob(card, index) {
    const jobUrl = getJobUrl(card);
    const salaryInfo = extractSalaryInfo(card);

    return {
      index: index + 1,
      title: getCardLabel(card),
      company: getCompanyName(card),
      salaryText: salaryInfo.salaryText,
      salaryFontFamily: salaryInfo.salaryFontFamily,
      salaryFontFaceRules: salaryInfo.salaryFontFaceRules,
      experienceText: extractExperienceText(card),
      canApply: Boolean(jobUrl),
      jobUrl,
      card
    };
  }

  function applyHighlights(jobs) {
    injectHighlightStyle();

    jobs.forEach((job) => {
      if (job.card?.dataset) {
        job.card.dataset.recruitUtilsState = "synced";
      }
    });
  }

  function getPageHint(pageContext, jobs) {
    if (pageContext.type === "home") {
      return "请先在 BOSS 搜索页输入条件，再点击同步职位。";
    }

    if (pageContext.type !== "search") {
      return "当前页面不是职位搜索结果页，请先进入 BOSS 搜索结果页。";
    }

    if (!jobs.length) {
      return "当前搜索页还没有识别到职位卡片，请等待页面加载完成后再试。";
    }

    return "已同步当前搜索结果。";
  }

  function buildResponse() {
    const adapter = findAdapter();
    if (!adapter) {
      return {
        supported: false,
        reason: "unsupported-site",
        hint: "当前站点暂未接入。"
      };
    }

    const pageContext = resolvePageContext(adapter);
    const jobs = pageContext.cards.map((card, index) => extractJob(card, index));
    applyHighlights(jobs);

    const fontFaceCssRules = [...new Set(jobs.flatMap((job) => job.salaryFontFaceRules || []))];

    return {
      supported: true,
      site: adapter.site,
      pageType: pageContext.type,
      selectorUsed: pageContext.selector,
      totalVisibleJobs: jobs.length,
      matchedJobsCount: jobs.length,
      applyReadyJobs: jobs.filter((job) => job.jobUrl).length,
      fontFaceCssRules,
      jobs: jobs.map((job) => ({
        index: job.index,
        title: job.title,
        company: job.company,
        salaryText: job.salaryText,
        salaryFontFamily: job.salaryFontFamily,
        experienceText: job.experienceText,
        canApply: job.canApply,
        jobUrl: job.jobUrl
      })),
      hint: getPageHint(pageContext, jobs)
    };
  }

  function makeJobKey(job) {
    return [
      normalizeText(job.title),
      normalizeText(job.company),
      normalizeText(job.salaryText),
      normalizeText(job.experienceText),
      normalizeText(job.jobUrl)
    ].join("__");
  }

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

  async function persistCrawlSnapshot(session, hint) {
    await storageSet({
      [STORAGE_KEYS.lastResult]: {
        payload: {
          supported: true,
          site: "BOSS直聘",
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
    await storageSet({
      [STORAGE_KEYS.lastResult]: {
        payload: {
          supported: true,
          site: "BOSS直聘",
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
    if (!adapter || adapter.site !== "BOSS直聘") {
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
      if (pendingRetryCount >= MAX_PENDING_RETRIES) {
        pendingRunScheduled = false;
        pendingRetryCount = 0;
        return;
      }

      window.setTimeout(attempt, RETRY_DELAY_MS);
    };

    window.setTimeout(attempt, 300);
  }

  async function startBossSearch() {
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
        hint: "请先在 BOSS 搜索页输入条件，再点击同步职位。"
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
      hint: "正在同步当前 BOSS 搜索结果..."
    };
  }

  function clickActionButton(button) {
    if (!button) {
      return false;
    }

    button.scrollIntoView({ block: "center", behavior: "auto" });
    button.click();
    return true;
  }

  function sleep(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function getVisibleNodes(selector, root = document) {
    return Array.from(root.querySelectorAll(selector)).filter((node) => {
      if (!(node instanceof HTMLElement)) {
        return false;
      }

      const style = window.getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
    });
  }

  function findButtonByText(patterns, root = document) {
    const nodes = getVisibleNodes("button, a, span, div", root);

    return nodes.find((node) => {
      const text = normalizeText(node.textContent);
      return text && patterns.some((pattern) => text.includes(pattern));
    }) || null;
  }

  function getActiveDialogRoot() {
    const dialogSelectors = [
      '[role="dialog"]',
      '.boss-popup',
      '.dialog-wrap',
      '.dialog-container',
      '.dialog-content',
      '.modal-container',
      '.modal-content',
      '.ui-dialog',
      '.zp-dialog',
      '.chat-dialog',
      '.resume-dialog'
    ];

    for (const selector of dialogSelectors) {
      const nodes = getVisibleNodes(selector);
      if (nodes.length) {
        return nodes[nodes.length - 1];
      }
    }

    return document;
  }

  function findVisibleFileInput(root = document) {
    const inputs = Array.from(root.querySelectorAll('input[type="file"]'));
    return inputs.find((input) => {
      const accept = (input.getAttribute("accept") || "").toLowerCase();
      return !accept || /(pdf|doc|docx|txt)/.test(accept);
    }) || null;
  }

  function parseDataUrl(dataUrl) {
    const matched = /^data:([^;,]+)?(?:;base64)?,(.*)$/i.exec(dataUrl || "");
    if (!matched) {
      throw new Error("简历数据格式无效");
    }

    const mimeType = matched[1] || "application/octet-stream";
    const payload = matched[2] || "";
    const binary = atob(payload);
    const length = binary.length;
    const bytes = new Uint8Array(length);

    for (let index = 0; index < length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }

    return {
      mimeType,
      bytes
    };
  }

  function buildResumeFile(resume) {
    const parsed = parseDataUrl(resume?.dataUrl || "");
    return new File([parsed.bytes], resume?.fileName || "resume.pdf", {
      type: resume?.mimeType || parsed.mimeType || "application/octet-stream",
      lastModified: Date.now()
    });
  }

  function setInputFiles(input, files) {
    const dataTransfer = new DataTransfer();
    files.forEach((file) => dataTransfer.items.add(file));
    input.files = dataTransfer.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function uploadResumeToInput(root, resume) {
    const input = findVisibleFileInput(root) || findVisibleFileInput(document);
    if (!input || !resume?.dataUrl) {
      return false;
    }

    const file = buildResumeFile(resume);
    setInputFiles(input, [file]);
    await sleep(300);
    return true;
  }

  async function clickUploadTrigger(root = document) {
    const trigger = findButtonByText([
      "上传附件简历",
      "上传简历",
      "上传附件",
      "重新上传",
      "本地上传"
    ], root);

    if (!trigger) {
      return false;
    }

    clickActionButton(trigger);
    await sleep(300);
    return true;
  }

  async function selectExistingResume(root, resumeName) {
    if (!resumeName) {
      return false;
    }

    const nodes = getVisibleNodes("button, li, label, div, span", root);
    const matched = nodes.find((node) => normalizeText(node.textContent).includes(resumeName));
    if (!matched) {
      return false;
    }

    clickActionButton(matched);
    await sleep(250);
    return true;
  }

  async function confirmApply(root = document) {
    const confirmPatterns = [
      "确认投递",
      "立即投递",
      "投递简历",
      "发送简历",
      "确认申请",
      "立即申请"
    ];

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const button = findButtonByText(confirmPatterns, root) || findButtonByText(confirmPatterns, document);
      if (button) {
        clickActionButton(button);
        await sleep(500);
        return true;
      }

      await sleep(250);
    }

    return false;
  }

  function hasApplySuccessSignal(root = document) {
    const successTextPatterns = ["已投递", "投递成功", "申请成功", "已申请", "简历已发送"];
    const nodes = getVisibleNodes("body *", root);

    return nodes.some((node) => {
      const text = normalizeText(node.textContent);
      return text && successTextPatterns.some((pattern) => text.includes(pattern));
    });
  }

  function greetCurrentJob() {
    const button = findGreetButton(document);
    if (!button) {
      return {
        ok: false,
        reason: "未找到打招呼按钮"
      };
    }

    return {
      ok: clickActionButton(button),
      reason: "已点击打招呼"
    };
  }

  async function applyCurrentJob(payload = {}) {
    const rootBeforeApply = getActiveDialogRoot();
    const applyButton = findApplyButton(document) || findApplyButton(rootBeforeApply);
    if (!applyButton) {
      return {
        ok: false,
        reason: "未找到投递按钮"
      };
    }

    clickActionButton(applyButton);
    await sleep(600);

    const dialogRoot = getActiveDialogRoot();
    const resume = payload.resume || null;
    let usedResume = false;

    if (resume?.name) {
      usedResume = await selectExistingResume(dialogRoot, resume.name);
    }

    if (!usedResume && resume?.dataUrl) {
      await clickUploadTrigger(dialogRoot);
      usedResume = await uploadResumeToInput(dialogRoot, resume);
    }

    const confirmed = await confirmApply(dialogRoot);
    if (!confirmed) {
      return {
        ok: false,
        reason: usedResume ? "未找到确认投递按钮" : "未找到可用简历或确认投递按钮"
      };
    }

    await sleep(800);
    return {
      ok: true,
      reason: hasApplySuccessSignal(document) ? "投递成功" : "已完成投递操作"
    };
  }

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
      startBossSearch().then(sendResponse);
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
})();
