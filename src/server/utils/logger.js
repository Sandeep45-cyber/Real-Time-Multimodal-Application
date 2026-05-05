const LEVELS = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 };
const COLORS = {
  DEBUG: '\x1b[36m',
  INFO: '\x1b[32m',
  WARN: '\x1b[33m',
  ERROR: '\x1b[31m',
  RESET: '\x1b[0m',
  DIM: '\x1b[2m',
};

class Logger {
  constructor(context = 'app') {
    this.context = context;
    this.level = LEVELS[process.env.LOG_LEVEL?.toUpperCase()] ?? LEVELS.INFO;
  }

  _format(level, message, data) {
    const ts = new Date().toISOString();
    const color = COLORS[level];
    const prefix = `${COLORS.DIM}${ts}${COLORS.RESET} ${color}[${level}]${COLORS.RESET} ${COLORS.DIM}(${this.context})${COLORS.RESET}`;
    const dataStr = data ? ` ${JSON.stringify(data)}` : '';
    return `${prefix} ${message}${dataStr}`;
  }

  debug(msg, data) {
    if (this.level <= LEVELS.DEBUG) console.log(this._format('DEBUG', msg, data));
  }

  info(msg, data) {
    if (this.level <= LEVELS.INFO) console.log(this._format('INFO', msg, data));
  }

  warn(msg, data) {
    if (this.level <= LEVELS.WARN) console.warn(this._format('WARN', msg, data));
  }

  error(msg, data) {
    if (this.level <= LEVELS.ERROR) console.error(this._format('ERROR', msg, data));
  }

  child(context) {
    return new Logger(`${this.context}:${context}`);
  }
}

module.exports = Logger;
