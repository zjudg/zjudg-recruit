// Greet handler module
import { clickActionButton } from './utils.js';
import { findGreetButton } from './button-detector.js';

export function greetCurrentJob() {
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
