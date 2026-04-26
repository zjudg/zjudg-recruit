// Dialog detection module
import { normalizeText, getVisibleNodes, sleep } from './utils.js';
import { DIALOG_SELECTORS } from './constants.js';

export function verifyDialogContent(dialog) {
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

export async function waitForDialog(timeout = 3000) {
  const startTime = Date.now();

  while (Date.now() - startTime < timeout) {
    for (const selector of DIALOG_SELECTORS) {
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

export function getMostRecentDialog() {
  const allDialogs = [];
  
  for (const selector of DIALOG_SELECTORS) {
    const nodes = getVisibleNodes(selector);
    allDialogs.push(...nodes);
  }

  if (allDialogs.length === 0) {
    return document;
  }

  // Return the last (most recent) dialog
  return allDialogs[allDialogs.length - 1];
}

export function getAllVisibleDialogs() {
  const allDialogs = [];
  
  for (const selector of DIALOG_SELECTORS) {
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

export function getActiveDialogRoot() {
  for (const selector of DIALOG_SELECTORS) {
    const nodes = getVisibleNodes(selector);
    if (nodes.length) {
      return nodes[nodes.length - 1];
    }
  }

  return document;
}
