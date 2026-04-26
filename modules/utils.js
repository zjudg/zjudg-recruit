// Utility functions
export function normalizeText(value) {
  return (value || "").replace(/\s+/g, " ").trim();
}

export function sanitizeJobTitle(text = "") {
  return normalizeText(text)
    .replace(/[\uE000-\uF8FF\uFFFD]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function sleep(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function storageGet(keys) {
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

export function storageSet(items) {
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

export function getVisibleNodes(selector, root = document) {
  return Array.from(root.querySelectorAll(selector)).filter((node) => {
    if (!(node instanceof HTMLElement)) {
      return false;
    }

    const style = window.getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return (
      style.display !== "none" && 
      style.visibility !== "hidden" && 
      rect.width > 0 && 
      rect.height > 0
    );
  });
}

export function isButtonClickable(button) {
  if (!button) {
    return false;
  }

  const style = window.getComputedStyle(button);
  if (style.display === "none" || style.visibility === "hidden") {
    return false;
  }

  const rect = button.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) {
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

export function isButtonEnabled(button) {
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

export function clickActionButton(button) {
  if (!button) {
    return false;
  }

  button.scrollIntoView({ block: "center", behavior: "auto" });
  button.click();
  return true;
}

export function parseDataUrl(dataUrl) {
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

export function buildResumeFile(resume) {
  const parsed = parseDataUrl(resume?.dataUrl || "");
  return new File([parsed.bytes], resume?.fileName || "resume.pdf", {
    type: resume?.mimeType || parsed.mimeType || "application/octet-stream",
    lastModified: Date.now()
  });
}

export function setInputFiles(input, files) {
  const dataTransfer = new DataTransfer();
  files.forEach((file) => dataTransfer.items.add(file));
  input.files = dataTransfer.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}
