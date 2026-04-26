// Diagnostic Logger for tracking apply flow
export const DiagnosticLogger = {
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
