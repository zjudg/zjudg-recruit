(function () {
  const HIGHLIGHT_STYLE_ID = "recruit-utils-highlight-style";
  const DEFAULT_PAGE_LIMIT = 2;
  const MAX_PENDING_RETRIES = 12;
  const RETRY_DELAY_MS = 1200;
  const STORAGE_KEYS = {
    pendingAction: "recruitUtils.pendingAction",
    lastResult: "recruitUtils.lastResult",
    crawlSession: "recruitUtils.crawlSession"
  };
  const GREET_BUTTON_PATTERNS = ["立即沟通", "打招呼", "聊一聊", "立即联系", "立即沟通TA"];
  const APPLY_BUTTON_PATTERNS = ["立即投递", "投递简历", "申请职位", "立即申请", "投个简历"];

  let pendingRunScheduled = false;
  let pendingRetryCount = 0;

  // Diagnostic Logger for tracking apply flow
  const DiagnosticLogger = {
    logs: [],
    
    log(step, status, details = {}) {
      const entry = {
        timestamp: Date.now(),
        step,
        status, // 'start', 'success', 'error'
        details
      };
      this.logs.push(entry);
      console.log(`[Apply Diagnostic] ${step}:`, status, details);
      return entry;
    },
    
    getLogs() {
      return [...this.logs];
    },
    
    clear() {
      this.logs = [];
    },
    
    getLastError() {
      const errorLogs = this.logs.filter(log => log.status === 'error');
      return errorLogs.length > 0 ? errorLogs[errorLogs.length - 1] : null;
    }
  };

  const adapters = [
    {
      site: "BOSS直聘",
      hosts: ["zhipin.com", "bosszhipin.com"],
      supportsGreet: true,
      supportsApply: false,
      supportsResumeUpload: false,
      searchPathPatterns: ["/web/geek/job", "/web/geek/jobs"],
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
      ],
      extractors: {
        title: [
          ".job-name a",
          ".job-card-left .job-name",
          ".job-name",
          ".job-title",
          "h3",
          "h4"
        ],
        company: [
          ".company-name",
          ".company-text",
          ".boss-name",
          ".company-tag-list + div",
          ".company-info a"
        ],
        salary: [
          ".salary",
          ".job-salary",
          "[class*='salary']",
          ".red",
          ".job-card-right",
          ".job-info .red"
        ],
        jobUrl: [
          'a[href*="/job_detail/"]',
          ".job-name a",
          ".job-card-left a"
        ]
      }
    },
    {
      site: "智联招聘",
      hosts: ["zhaopin.com"],
      supportsGreet: false,
      supportsApply: true,
      supportsResumeUpload: true,
      searchPathPatterns: ["/sou/", "/search/", "/jobs/"],
      pageTypes: [
        {
          type: "search",
          selectors: [
            ".joblist-box__item",
            ".positionlist__list .joblist-box__item",
            ".positionlist-box__item",
            ".contentpile__content__wrapper",
            ".joblist__item"
          ]
        }
      ],
      extractors: {
        title: [
          "a.jobinfo__name",
          ".jobinfo__top a[href*='jobdetail']",
          ".jobinfo__name",
          "a[href*='/jobdetail/']"
        ],
        company: [
          ".companyinfo__name a",
          ".companyinfo__top a",
          ".companyinfo__name",
          ".company-name a"
        ],
        salary: [
          ".jobinfo__salary",
          ".job__salary",
          ".positionlist-box__item-salary",
          ".salary"
        ],
        jobUrl: [
          "a.jobinfo__name",
          ".jobinfo__top a[href*='jobdetail']",
          "a[href*='/jobdetail/']"
        ]
      }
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

  function isSearchPage(adapter) {
    if (!adapter?.searchPathPatterns?.length) {
      return false;
    }

    return adapter.searchPathPatterns.some((path) => window.location.pathname.startsWith(path));
  }

  function getCardContainerFromLink(link) {
    return link.closest(
      ".job-card-wrapper, .job-card-wrap, .job-list-box li, .search-job-result li, .joblist-box__item, .positionlist-box__item, li, article, .card-area, .job-card-box"
    );
  }

  function collectFallbackSearchCards(adapter) {
    const linkSelectors = adapter?.site === "智联招聘"
      ? ['a[href*="/jobdetail/"]', 'a.jobinfo__name', '.jobinfo__top a[href*="jobdetail"]']
      : ['a[href*="/job_detail/"]'];
    const links = Array.from(document.querySelectorAll(linkSelectors.join(", ")));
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

    if (isSearchPage(adapter)) {
      const fallbackCards = collectFallbackSearchCards(adapter);
      if (fallbackCards.length) {
        return {
          type: "search",
          selector: "fallback:job-link",
          cards: fallbackCards
        };
      }
    }

    return {
      type: isSearchPage(adapter) ? "search" : "unknown",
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

  function getCardLabel(card, adapter = null) {
    const candidates = adapter?.extractors?.title || [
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

  function getCompanyName(card, adapter = null) {
    const candidates = adapter?.extractors?.company || [
      ".company-name",
      ".company-text",
      ".boss-name",
      ".company-tag-list + div",
      ".company-info a",
      "[class*='company']"
    ];

    for (const selector of candidates) {
      const element = card.querySelector(selector);
      const text = normalizeText(element?.textContent || "");
      if (text) {
        return text;
      }
    }

    return "";
  }

  function getJobUrl(card, adapter = null) {
    const candidates = adapter?.extractors?.jobUrl || [
      'a[href*="/job_detail/"]',
      ".job-name a",
      ".job-card-left a"
    ];

    for (const selector of candidates) {
      const anchor = card.querySelector(selector);
      const href = anchor?.getAttribute("href") || "";
      if (!href) {
        continue;
      }

      try {
        return new URL(href, window.location.href).toString();
      } catch (_error) {
        continue;
      }
    }

    return "";
  }

  function getSalaryElement(card, adapter = null) {
    const candidates = adapter?.extractors?.salary || [
      ".salary",
      ".job-salary",
      "[class*='salary']",
      ".red",
      ".job-card-right",
      ".job-info .red"
    ];

    for (const selector of candidates) {
      const element = card.querySelector(selector);
      if (element) {
        return element;
      }
    }

    return null;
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

  function extractSalaryInfo(card, adapter = null) {
    const salaryElement = getSalaryElement(card, adapter);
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

  // Enhanced button detection utilities
  function isButtonClickable(button) {
    if (!button) {
      return false;
    }

    // Check if element is visible
    const style = window.getComputedStyle(button);
    if (style.display === "none" || style.visibility === "hidden") {
      return false;
    }

    // Check if element has dimensions
    const rect = button.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      return false;
    }

    // Check if button is disabled
    if (button.disabled || button.getAttribute("aria-disabled") === "true") {
      return false;
    }

    // Check if button has disabled class
    const className = typeof button.className === "string" ? button.className : "";
    if (/disabled|inactive/i.test(className)) {
      return false;
    }

    return true;
  }

  function findButtonByTextPatterns(container, patterns) {
    const nodes = Array.from(container.querySelectorAll("button, a"));

    return nodes.find((node) => {
      const text = normalizeText(node.textContent);
      if (!text) {
        return false;
      }

      if (!isButtonClickable(node)) {
        return false;
      }

      return patterns.some((pattern) => text.includes(pattern));
    }) || null;
  }

  function findButtonByAttributes(container, attributePatterns) {
    const nodes = Array.from(container.querySelectorAll("button, a"));

    return nodes.find((node) => {
      if (!isButtonClickable(node)) {
        return false;
      }

      // Check data attributes
      for (const attr of attributePatterns.dataAttrs || []) {
        if (node.dataset[attr]) {
          return true;
        }
      }

      // Check class names
      const className = typeof node.className === "string" ? node.className : "";
      for (const classPattern of attributePatterns.classes || []) {
        if (className.includes(classPattern)) {
          return true;
        }
      }

      // Check aria-label
      const ariaLabel = node.getAttribute("aria-label") || "";
      for (const labelPattern of attributePatterns.ariaLabels || []) {
        if (ariaLabel.includes(labelPattern)) {
          return true;
        }
      }

      return false;
    }) || null;
  }

  function getAllButtonCandidates(container) {
    const nodes = Array.from(container.querySelectorAll("button, a"));
    return nodes.map((node) => ({
      element: node,
      text: normalizeText(node.textContent).slice(0, 50),
      tag: node.tagName,
      classes: node.className,
      visible: isButtonClickable(node),
      dataAttrs: Object.keys(node.dataset),
      ariaLabel: node.getAttribute("aria-label") || ""
    }));
  }

  function findGreetButton(container = document) {
    const button = findActionButton(container, GREET_BUTTON_PATTERNS);
    if (button) {
      return button;
    }

    return findButtonByText(GREET_BUTTON_PATTERNS, container);
  }

  function findApplyButton(container = document) {
    // Try primary detection with text patterns
    let button = findButtonByTextPatterns(container, APPLY_BUTTON_PATTERNS);

    if (button) {
      button.dataset.detectionMethod = 'text-pattern';
      return button;
    }

    // Try fallback detection with attributes
    const applyAttributePatterns = {
      dataAttrs: ["action", "type", "role"],
      classes: ["apply", "submit", "delivery", "touDi", "collect-and-apply__btn", "btn-apply"],
      ariaLabels: ["投递", "申请", "apply"]
    };

    button = findButtonByAttributes(container, applyAttributePatterns);

    if (button) {
      button.dataset.detectionMethod = 'attribute-fallback';
    }

    return button;
  }

  function extractJob(card, adapter, index) {
    const jobUrl = getJobUrl(card, adapter);
    const salaryInfo = extractSalaryInfo(card, adapter);

    return {
      index: index + 1,
      title: getCardLabel(card, adapter),
      company: getCompanyName(card, adapter),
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
    const adapter = findAdapter();
    const siteName = adapter?.site || "当前站点";

    if (pageContext.type === "home") {
      return `请先在 ${siteName} 搜索页输入条件，再点击同步职位。`;
    }

    if (pageContext.type !== "search") {
      return `当前页面不是 ${siteName} 的职位搜索结果页，请先进入搜索结果页。`;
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
    const jobs = pageContext.cards.map((card, index) => extractJob(card, adapter, index));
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
      if (!text.includes("下一页") && !text.includes("下一页 >")) {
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
    const adapter = findAdapter();
    const url = new URL(window.location.href);

    if (adapter?.site === "智联招聘") {
      url.pathname = url.pathname.replace(/\/p\d+$/i, "/p1");
      return url.toString();
    }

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
          site: session.site,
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
          site: session.site,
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
      if (pendingRetryCount >= MAX_PENDING_RETRIES) {
        pendingRunScheduled = false;
        pendingRetryCount = 0;
        return;
      }

      window.setTimeout(attempt, RETRY_DELAY_MS);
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
        hint: `请先在 ${adapter?.site || "招聘站点"} 搜索页输入条件，再点击同步职位。`
      };
    }

    const startUrl = getSearchStartUrl();
    const needsResetToFirstPage = window.location.href !== startUrl;

    await storageSet({
      [STORAGE_KEYS.crawlSession]: {
        active: true,
        type: "SYNC_JOBS",
        site: adapter.site,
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
      hint: `正在同步 ${adapter.site} 搜索结果...`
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

  // Enhanced dialog detection functions
  async function waitForDialog(timeout = 3000) {
    const startTime = Date.now();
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

    while (Date.now() - startTime < timeout) {
      for (const selector of dialogSelectors) {
        const nodes = getVisibleNodes(selector);
        if (nodes.length > 0) {
          const dialog = nodes[nodes.length - 1];
          if (verifyDialogContent(dialog)) {
            return dialog;
          }
        }
      }
      await sleep(200);
    }

    return null;
  }

  function verifyDialogContent(dialog) {
    if (!dialog || dialog === document) {
      return false;
    }

    // Check for resume-related elements
    const resumeIndicators = [
      'input[type="file"]',
      '[class*="resume"]',
      '[class*="attach"]',
      '[class*="upload"]',
      'button:not([disabled])',
      'a[href]'
    ];

    for (const indicator of resumeIndicators) {
      if (dialog.querySelector(indicator)) {
        return true;
      }
    }

    // Check for dialog-like text content
    const text = normalizeText(dialog.textContent);
    const dialogKeywords = ['简历', '附件', '上传', '投递', '确认', '取消'];
    
    return dialogKeywords.some(keyword => text.includes(keyword));
  }

  function getMostRecentDialog() {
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

    const allDialogs = [];
    
    for (const selector of dialogSelectors) {
      const nodes = getVisibleNodes(selector);
      allDialogs.push(...nodes);
    }

    if (allDialogs.length === 0) {
      return document;
    }

    // Return the last (most recent) dialog
    return allDialogs[allDialogs.length - 1];
  }

  function getAllVisibleDialogs() {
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

    const allDialogs = [];
    
    for (const selector of dialogSelectors) {
      const nodes = getVisibleNodes(selector);
      nodes.forEach(node => {
        if (!allDialogs.includes(node)) {
          allDialogs.push(node);
        }
      });
    }

    return allDialogs.map(dialog => ({
      element: dialog,
      classes: dialog.className,
      hasResumeElements: verifyDialogContent(dialog),
      textPreview: normalizeText(dialog.textContent).slice(0, 100)
    }));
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
    
    // Verify upload by checking if input has files
    return input.files && input.files.length > 0;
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
    
    // Verify selection by checking if the element is now selected/active
    return verifyResumeSelected(root, resumeName);
  }

  function verifyResumeSelected(root, resumeName) {
    // Check for selected/active state indicators
    const selectedIndicators = [
      '.selected',
      '.active',
      '[aria-selected="true"]',
      '.checked'
    ];

    for (const selector of selectedIndicators) {
      const selected = root.querySelectorAll(selector);
      for (const elem of selected) {
        if (normalizeText(elem.textContent).includes(resumeName)) {
          return true;
        }
      }
    }

    // Check if resume name appears in a "current resume" or "selected resume" area
    const text = normalizeText(root.textContent);
    const currentResumePatterns = [
      `当前简历.*${resumeName}`,
      `已选择.*${resumeName}`,
      `使用简历.*${resumeName}`
    ];

    return currentResumePatterns.some(pattern => new RegExp(pattern).test(text));
  }

  function isButtonEnabled(button) {
    if (!button) {
      return false;
    }

    if (button.disabled || button.getAttribute("aria-disabled") === "true") {
      return false;
    }

    const className = typeof button.className === "string" ? button.className : "";
    if (/disabled|inactive/i.test(className)) {
      return false;
    }

    return true;
  }

  function findConfirmButtonWithFallback(root = document) {
    const confirmPatterns = [
      "确认投递",
      "立即投递",
      "投递简历",
      "发送简历",
      "确认申请",
      "立即申请"
    ];

    // Try text pattern first
    let button = findButtonByText(confirmPatterns, root);
    if (button && isButtonEnabled(button)) {
      button.dataset.detectionMethod = 'text-pattern';
      return button;
    }

    // Try fallback with attributes
    const confirmAttributePatterns = {
      dataAttrs: ["action", "submit"],
      classes: ["confirm", "submit", "primary", "ok"],
      ariaLabels: ["确认", "投递", "提交"]
    };

    button = findButtonByAttributes(root, confirmAttributePatterns);
    if (button && isButtonEnabled(button)) {
      button.dataset.detectionMethod = 'attribute-fallback';
      return button;
    }

    // Try in document if not found in root
    if (root !== document) {
      button = findButtonByText(confirmPatterns, document);
      if (button && isButtonEnabled(button)) {
        button.dataset.detectionMethod = 'text-pattern-document';
        return button;
      }
    }

    return null;
  }

  async function clickConfirmWithRetry(button, maxRetries = 3) {
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      if (!isButtonEnabled(button)) {
        await sleep(500);
        continue;
      }

      clickActionButton(button);
      await sleep(500);

      // Check if action succeeded (dialog closed or success message)
      const dialogStillOpen = getActiveDialogRoot() !== document;
      const hasSuccess = hasApplySuccessSignal(document);

      if (hasSuccess || !dialogStillOpen) {
        return true;
      }

      // Exponential backoff
      await sleep(500 * Math.pow(2, attempt));
    }

    return false;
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
      const button = findConfirmButtonWithFallback(root);
      if (button) {
        const success = await clickConfirmWithRetry(button, 2);
        return success;
      }

      await sleep(250);
    }

    return false;
  }

  function hasApplySuccessSignal(root = document) {
    const successTextPatterns = [
      "已投递", 
      "投递成功", 
      "申请成功", 
      "已申请", 
      "简历已发送",
      "发送成功",
      "提交成功"
    ];
    const nodes = getVisibleNodes("body *", root);

    return nodes.some((node) => {
      const text = normalizeText(node.textContent);
      return text && successTextPatterns.some((pattern) => text.includes(pattern));
    });
  }

  function detectValidationErrors(root = document) {
    const errorIndicators = [
      '.error',
      '.error-message',
      '.validation-error',
      '[class*="error"]',
      '[role="alert"]'
    ];

    const errors = [];

    for (const selector of errorIndicators) {
      const nodes = getVisibleNodes(selector, root);
      nodes.forEach(node => {
        const text = normalizeText(node.textContent);
        if (text) {
          errors.push(text);
        }
      });
    }

    // Check for common error keywords
    const errorKeywords = ['错误', '失败', '无效', '必填', '不能为空'];
    const allText = normalizeText(root.textContent);
    
    errorKeywords.forEach(keyword => {
      if (allText.includes(keyword)) {
        const context = allText.substring(
          Math.max(0, allText.indexOf(keyword) - 20),
          Math.min(allText.length, allText.indexOf(keyword) + 50)
        );
        errors.push(context);
      }
    });

    return errors;
  }

  function checkForErrorMessages(root = document) {
    const errorPatterns = [
      "投递失败",
      "申请失败",
      "简历格式不正确",
      "请选择简历",
      "请上传简历",
      "网络错误",
      "系统繁忙"
    ];

    const nodes = getVisibleNodes("body *", root);

    for (const node of nodes) {
      const text = normalizeText(node.textContent);
      for (const pattern of errorPatterns) {
        if (text.includes(pattern)) {
          return {
            hasError: true,
            errorMessage: text.slice(0, 100)
          };
        }
      }
    }

    return {
      hasError: false,
      errorMessage: null
    };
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
    // Clear previous logs and start fresh
    DiagnosticLogger.clear();
    DiagnosticLogger.log('apply_start', 'start', {
      pageUrl: window.location.href,
      hasResume: Boolean(payload.resume),
      resumeName: payload.resumeName || 'none'
    });

    // Step 1: Find apply button
    DiagnosticLogger.log('find_apply_button', 'start');
    const rootBeforeApply = getActiveDialogRoot();
    const applyButton = findApplyButton(document) || findApplyButton(rootBeforeApply);
    
    if (!applyButton) {
      const allCandidates = getAllButtonCandidates(document);
      const visibleCandidates = allCandidates.filter(c => c.visible);
      
      DiagnosticLogger.log('find_apply_button', 'error', {
        pageUrl: window.location.href,
        searchedContainers: ['document', 'dialogRoot'],
        totalButtons: allCandidates.length,
        visibleButtons: visibleCandidates.length,
        buttonCandidates: visibleCandidates.slice(0, 10),
        suggestions: visibleCandidates
          .filter(c => /投|递|申请|apply|submit/i.test(c.text + c.classes))
          .map(c => c.text)
          .slice(0, 5)
      });
      
      return {
        ok: false,
        reason: "未找到投递按钮",
        diagnostics: {
          steps: DiagnosticLogger.getLogs(),
          failedAt: 'find_apply_button',
          pageUrl: window.location.href
        }
      };
    }
    
    DiagnosticLogger.log('find_apply_button', 'success', {
      buttonText: normalizeText(applyButton.textContent).slice(0, 50),
      buttonTag: applyButton.tagName,
      buttonClasses: applyButton.className,
      detectionMethod: applyButton.dataset.detectionMethod || 'text-pattern'
    });

    // Step 2: Click apply button
    DiagnosticLogger.log('click_apply_button', 'start');
    clickActionButton(applyButton);
    DiagnosticLogger.log('click_apply_button', 'success');
    await sleep(600);

    // Step 3: Find dialog
    DiagnosticLogger.log('find_dialog', 'start');
    
    // Wait for dialog to appear with timeout
    const dialogRoot = await waitForDialog(3000);
    
    if (!dialogRoot) {
      const allDialogs = getAllVisibleDialogs();
      
      DiagnosticLogger.log('find_dialog', 'error', {
        message: 'Dialog not found within timeout',
        timeout: 3000,
        visibleDialogsCount: allDialogs.length,
        dialogCandidates: allDialogs,
        suggestion: allDialogs.length > 0 
          ? 'Dialogs found but failed content verification' 
          : 'No dialog elements found on page'
      });
      
      return {
        ok: false,
        reason: "投递弹窗未出现",
        diagnostics: {
          steps: DiagnosticLogger.getLogs(),
          failedAt: 'find_dialog',
          pageUrl: window.location.href
        }
      };
    }
    
    const hasResumeElements = verifyDialogContent(dialogRoot);
    DiagnosticLogger.log('find_dialog', 'success', {
      dialogClasses: dialogRoot.className,
      hasResumeElements,
      dialogText: normalizeText(dialogRoot.textContent).slice(0, 100)
    });

    // Step 4: Handle resume
    const resume = payload.resume || null;
    let usedResume = false;

    if (resume?.name) {
      DiagnosticLogger.log('select_existing_resume', 'start', { resumeName: resume.name });
      usedResume = await selectExistingResume(dialogRoot, resume.name);
      
      if (usedResume) {
        DiagnosticLogger.log('select_existing_resume', 'success', { resumeName: resume.name });
      } else {
        DiagnosticLogger.log('select_existing_resume', 'error', { 
          resumeName: resume.name,
          message: 'Resume not found in existing resumes'
        });
      }
    }

    if (!usedResume && resume?.dataUrl) {
      DiagnosticLogger.log('upload_resume', 'start');
      
      DiagnosticLogger.log('click_upload_trigger', 'start');
      const triggerClicked = await clickUploadTrigger(dialogRoot);
      
      if (triggerClicked) {
        DiagnosticLogger.log('click_upload_trigger', 'success');
      } else {
        DiagnosticLogger.log('click_upload_trigger', 'error', {
          message: 'Upload trigger button not found'
        });
      }
      
      usedResume = await uploadResumeToInput(dialogRoot, resume);
      
      if (usedResume) {
        DiagnosticLogger.log('upload_resume', 'success', {
          fileName: resume.fileName
        });
      } else {
        DiagnosticLogger.log('upload_resume', 'error', {
          message: 'File input not found or upload failed',
          fileInputs: Array.from(dialogRoot.querySelectorAll('input[type="file"]'))
            .map(input => ({
              accept: input.accept,
              visible: input.offsetParent !== null
            }))
        });
      }
    }

    // Step 5: Confirm apply
    DiagnosticLogger.log('confirm_apply', 'start', { usedResume });
    const confirmed = await confirmApply(dialogRoot);
    
    if (!confirmed) {
      DiagnosticLogger.log('confirm_apply', 'error', {
        message: 'Confirm button not found or click failed',
        availableButtons: Array.from(dialogRoot.querySelectorAll('button, a'))
          .map(btn => ({
            text: normalizeText(btn.textContent).slice(0, 50),
            visible: btn.offsetParent !== null,
            disabled: btn.disabled
          }))
          .slice(0, 10)
      });
      
      return {
        ok: false,
        reason: usedResume ? "未找到确认投递按钮" : "未找到可用简历或确认投递按钮",
        diagnostics: {
          steps: DiagnosticLogger.getLogs(),
          failedAt: 'confirm_apply',
          pageUrl: window.location.href
        }
      };
    }
    
    DiagnosticLogger.log('confirm_apply', 'success');

    // Step 6: Verify success
    await sleep(800);
    DiagnosticLogger.log('verify_success', 'start');
    
    const hasSuccess = hasApplySuccessSignal(document);
    
    if (hasSuccess) {
      DiagnosticLogger.log('verify_success', 'success', {
        message: 'Success signal detected'
      });
    } else {
      DiagnosticLogger.log('verify_success', 'error', {
        message: 'No clear success signal found',
        pageText: document.body.textContent.slice(0, 200)
      });
    }

    DiagnosticLogger.log('apply_complete', 'success', {
      hasSuccessSignal: hasSuccess
    });

    return {
      ok: true,
      reason: hasSuccess ? "投递成功" : "已完成投递操作",
      diagnostics: {
        steps: DiagnosticLogger.getLogs(),
        pageUrl: window.location.href
      }
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === "GET_SITE_STATE") {
      const adapter = findAdapter();
      const pageContext = adapter ? resolvePageContext(adapter) : null;

      sendResponse({
        supported: Boolean(adapter),
        site: adapter?.site || "",
        supportsGreet: adapter?.supportsGreet !== false,
        supportsApply: adapter?.supportsApply !== false,
        supportsResumeUpload: adapter?.supportsResumeUpload !== false,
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
