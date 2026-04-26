// Resume handling module
import { normalizeText, getVisibleNodes, sleep, buildResumeFile, setInputFiles, clickActionButton } from './utils.js';
import { UPLOAD_TRIGGER_PATTERNS } from './constants.js';
import { findButtonByText } from './button-detector.js';

export function findVisibleFileInput(root = document) {
  const inputs = Array.from(root.querySelectorAll('input[type="file"]'));
  return inputs.find((input) => {
    const accept = (input.getAttribute("accept") || "").toLowerCase();
    return !accept || /(pdf|doc|docx|txt)/.test(accept);
  }) || null;
}

export async function uploadResumeToInput(root, resume) {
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

export async function clickUploadTrigger(root = document) {
  const trigger = findButtonByText(UPLOAD_TRIGGER_PATTERNS, root);

  if (!trigger) {
    return false;
  }

  clickActionButton(trigger);
  await sleep(300);
  return true;
}

export async function selectExistingResume(root, resumeName) {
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

export function verifyResumeSelected(root, resumeName) {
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
