// Apply handler module
import { sleep, clickActionButton, isButtonEnabled } from './utils.js';
import { DiagnosticLogger } from './diagnostic.js';
import { findApplyButton, findConfirmButtonWithFallback, getAllButtonCandidates } from './button-detector.js';
import { getActiveDialogRoot, waitForDialog, getAllVisibleDialogs, verifyDialogContent } from './dialog-detector.js';
import { selectExistingResume, uploadResumeToInput, clickUploadTrigger } from './resume-handler.js';
import { SUCCESS_TEXT_PATTERNS } from './constants.js';
import { normalizeText, getVisibleNodes } from './utils.js';

export function hasApplySuccessSignal(root = document) {
  const nodes = getVisibleNodes("body *", root);

  return nodes.some((node) => {
    const text = normalizeText(node.textContent);
    return text && SUCCESS_TEXT_PATTERNS.some((pattern) => text.includes(pattern));
  });
}

export async function clickConfirmWithRetry(button, maxRetries = 3) {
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

export async function confirmApply(root = document) {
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

export async function applyCurrentJob(payload = {}) {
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
