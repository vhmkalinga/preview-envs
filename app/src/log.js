// Structured JSON logs: one line per event, easy to grep and to ship to Loki.
function emit(level, msg, fields) {
  const line = { ts: new Date().toISOString(), level, msg, ...fields };
  (level === 'error' ? process.stderr : process.stdout).write(JSON.stringify(line) + '\n');
}

export const log = {
  info: (msg, fields = {}) => emit('info', msg, fields),
  warn: (msg, fields = {}) => emit('warn', msg, fields),
  error: (msg, fields = {}) => emit('error', msg, fields),
};

export const silentLog = { info() {}, warn() {}, error() {} };
