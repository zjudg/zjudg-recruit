// Job information extraction module
import { normalizeText, sanitizeJobTitle } from './utils.js';

export function getCardLabel(card, adapter) {
  const selectors = adapter?.extractors?.title || [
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

  for (const selector of selectors) {
    const element = card.querySelector(selector);
    const text = sanitizeJobTitle(element?.textContent || "");
    if (text) {
      return text.slice(0, 100);
    }
  }

  return sanitizeJobTitle(card.textContent).slice(0, 100);
}

export function getCompanyName(card, adapter) {
  const selectors = adapter?.extractors?.company || [
    ".company-name",
    ".company-text",
    ".boss-name",
    ".company-tag-list + div",
    ".company-info a",
    "[class*='company']"
  ];

  for (const selector of selectors) {
    const element = card.querySelector(selector);
    const text = normalizeText(element?.textContent || "");
    if (text) {
      return text;
    }
  }

  return "";
}

export function getJobUrl(card, adapter) {
  const selectors = adapter?.extractors?.jobUrl || [
    'a[href*="/job"]',
    ".job-name a",
    ".job-card-left a"
  ];

  for (const selector of selectors) {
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

export function getSalaryElement(card, adapter) {
  const selectors = adapter?.extractors?.salary || [
    ".salary",
    ".job-salary",
    "[class*='salary']",
    ".red",
    ".job-card-right",
    ".job-info .red"
  ];

  for (const selector of selectors) {
    const element = card.querySelector(selector);
    if (element) {
      return element;
    }
  }

  return null;
}

export function getFontFamilyCandidates(fontFamily = "") {
  return fontFamily
    .split(",")
    .map((item) => item.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

export function getFontFaceRules(fontFamily = "") {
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

export function extractSalaryInfo(card, adapter) {
  const salaryElement = getSalaryElement(card, adapter);
  const rawText = normalizeText(salaryElement?.innerText || salaryElement?.textContent || "");
  const fallbackText = normalizeText(card.textContent);
  const fallbackMatch = fallbackText.match(/\d+(?:\.\d+)?-\d+(?:\.\d+)?(?:K|k|元|万|千)/);
  const salaryText = rawText || fallbackMatch?.[0] || "";
  const salaryFontFamily = salaryElement ? window.getComputedStyle(salaryElement).fontFamily : "";

  return {
    salaryText,
    salaryFontFamily,
    salaryFontFaceRules: getFontFaceRules(salaryFontFamily)
  };
}

export function extractExperienceText(card) {
  const text = normalizeText(card.textContent);
  const match = text.match(/经验不限|在校\/应届|应届生|\d+(?:\.\d+)?-\d+(?:\.\d+)?年|\d+(?:\.\d+)?年以上/);
  return match ? match[0] : "";
}

export function extractJob(card, index, adapter) {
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
