// Constants module
export const HIGHLIGHT_STYLE_ID = "recruit-utils-highlight-style";
export const DEFAULT_PAGE_LIMIT = 2;
export const MAX_PENDING_RETRIES = 12;
export const RETRY_DELAY_MS = 1200;

export const STORAGE_KEYS = {
  pendingAction: "recruitUtils.pendingAction",
  lastResult: "recruitUtils.lastResult",
  crawlSession: "recruitUtils.crawlSession"
};

export const GREET_BUTTON_PATTERNS = [
  "立即沟通", 
  "打招呼", 
  "聊一聊", 
  "立即联系", 
  "立即沟通TA"
];

export const APPLY_BUTTON_PATTERNS = [
  "立即投递", 
  "投递简历", 
  "申请职位", 
  "立即申请", 
  "投个简历",
  "投递",
  "申请"
];

export const CONFIRM_BUTTON_PATTERNS = [
  "确认投递",
  "立即投递",
  "投递简历",
  "发送简历",
  "确认申请",
  "立即申请",
  "确定",
  "确认"
];

export const SUCCESS_TEXT_PATTERNS = [
  "已投递", 
  "投递成功", 
  "申请成功", 
  "已申请", 
  "简历已发送",
  "发送成功",
  "提交成功"
];

export const UPLOAD_TRIGGER_PATTERNS = [
  "上传附件简历",
  "上传简历",
  "上传附件",
  "重新上传",
  "本地上传"
];

export const DIALOG_SELECTORS = [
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
  '.resume-dialog',
  '.popup-wrap',
  '.modal-wrap'
];
