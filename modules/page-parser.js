// Page parsing module
import { findAdapter, isSearchPage } from './adapters.js';
import { extractJob } from './extractor.js';
import { HIGHLIGHT_STYLE_ID } from './constants.js';

export function getCardContainerFromLink(link) {
  return link.closest(
    ".job-card-wrapper, .job-card-wrap, .job-list-box li, .search-job-result li, .joblist-box__item, .positionlist-box__item, li, article, .card-area, .job-card-box"
  );
}

export function collectFallbackSearchCards(adapter) {
  // Try to find job links based on common patterns
  const linkPatterns = [
    'a[href*="/job"]',
    'a[href*="detail"]',
    'a[href*="position"]'
  ];

  const links = [];
  for (const pattern of linkPatterns) {
    const found = Array.from(document.querySelectorAll(pattern));
    if (found.length > 0) {
      links.push(...found);
      break;
    }
  }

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

export function resolvePageContext(adapter) {
  if (!adapter) {
    return {
      type: "unknown",
      selector: "",
      cards: []
    };
  }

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

  // Fallback: try to find cards by common patterns
  if (isSearchPage(adapter)) {
    const fallbackCards = collectFallbackSearchCards(adapter);
    if (fallbackCards.length) {
      return {
        type: "search",
        selector: "fallback:job-links",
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

export function injectHighlightStyle() {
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

export function applyHighlights(jobs) {
  injectHighlightStyle();

  jobs.forEach((job) => {
    if (job.card?.dataset) {
      job.card.dataset.recruitUtilsState = "synced";
    }
  });
}

export function getPageHint(pageContext, jobs) {
  if (pageContext.type === "home") {
    return "请先在搜索页输入条件，再点击同步职位。";
  }

  if (pageContext.type !== "search") {
    return "当前页面不是职位搜索结果页，请先进入搜索结果页。";
  }

  if (!jobs.length) {
    return "当前搜索页还没有识别到职位卡片，请等待页面加载完成后再试。";
  }

  return "已同步当前搜索结果。";
}

export function buildResponse() {
  const adapter = findAdapter();
  if (!adapter) {
    return {
      supported: false,
      reason: "unsupported-site",
      hint: "当前站点暂未接入。"
    };
  }

  const pageContext = resolvePageContext(adapter);
  const jobs = pageContext.cards.map((card, index) => extractJob(card, index, adapter));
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
