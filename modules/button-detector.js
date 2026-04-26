// Button detection module
import { normalizeText, getVisibleNodes, isButtonClickable } from './utils.js';
import { 
  GREET_BUTTON_PATTERNS, 
  APPLY_BUTTON_PATTERNS,
  CONFIRM_BUTTON_PATTERNS 
} from './constants.js';

export function findButtonByTextPatterns(container, patterns) {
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

export function findButtonByAttributes(container, attributePatterns) {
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

export function getAllButtonCandidates(container) {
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

export function findGreetButton(container = document) {
  return findButtonByTextPatterns(container, GREET_BUTTON_PATTERNS);
}

export function findApplyButton(container = document) {
  // Try primary detection with text patterns
  let button = findButtonByTextPatterns(container, APPLY_BUTTON_PATTERNS);

  if (button) {
    button.dataset.detectionMethod = 'text-pattern';
    return button;
  }

  // Try fallback detection with attributes
  const applyAttributePatterns = {
    dataAttrs: ["action", "type", "role"],
    classes: ["apply", "submit", "delivery", "touDi", "btn-apply"],
    ariaLabels: ["投递", "申请", "apply"]
  };

  button = findButtonByAttributes(container, applyAttributePatterns);

  if (button) {
    button.dataset.detectionMethod = 'attribute-fallback';
  }

  return button;
}

export function findButtonByText(patterns, root = document) {
  const nodes = getVisibleNodes("button, a, span, div", root);

  return nodes.find((node) => {
    const text = normalizeText(node.textContent);
    return text && patterns.some((pattern) => text.includes(pattern));
  }) || null;
}

export function findConfirmButtonWithFallback(root = document) {
  // Try text pattern first
  let button = findButtonByText(CONFIRM_BUTTON_PATTERNS, root);
  if (button && isButtonClickable(button)) {
    button.dataset.detectionMethod = 'text-pattern';
    return button;
  }

  // Try fallback with attributes
  const confirmAttributePatterns = {
    dataAttrs: ["action", "submit"],
    classes: ["confirm", "submit", "primary", "ok", "btn-primary"],
    ariaLabels: ["确认", "投递", "提交"]
  };

  button = findButtonByAttributes(root, confirmAttributePatterns);
  if (button && isButtonClickable(button)) {
    button.dataset.detectionMethod = 'attribute-fallback';
    return button;
  }

  // Try in document if not found in root
  if (root !== document) {
    button = findButtonByText(CONFIRM_BUTTON_PATTERNS, document);
    if (button && isButtonClickable(button)) {
      button.dataset.detectionMethod = 'text-pattern-document';
      return button;
    }
  }

  return null;
}
