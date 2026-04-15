const fs = require('fs');
const path = require('path');

/**
 * Central logger configuration
 * Supports both console and file logging
 */

const logsDir = path.join(__dirname, '../logs');

// Create logs directory if it doesn't exist
if (!fs.existsSync(logsDir)) {
  try {
    fs.mkdirSync(logsDir, { recursive: true });
  } catch (err) {
    console.error('Failed to create logs directory:', err);
  }
}

const logLevels = {
  ERROR: 'ERROR',
  WARN: 'WARN',
  INFO: 'INFO',
  DEBUG: 'DEBUG'
};

const logFile = path.join(logsDir, `app-${new Date().toISOString().split('T')[0]}.log`);

const logger = {
  stream: undefined,

  /**
   * Format log message with timestamp
   */
  _format(level, message) {
    const timestamp = new Date().toISOString();
    return `[${timestamp}] [${level}] ${message}\n`;
  },

  /**
   * Log to file and console
   */
  _writeLog(level, message) {
    const formattedMessage = this._format(level, message);

    // Console output
    if (level === logLevels.ERROR) {
      console.error(formattedMessage);
    } else if (level === logLevels.WARN) {
      console.warn(formattedMessage);
    } else {
      console.log(formattedMessage);
    }

    // File output (ensure logs directory exists)
    try {
      if (!fs.existsSync(logsDir)) {
        fs.mkdirSync(logsDir, { recursive: true });
      }
      fs.appendFileSync(logFile, formattedMessage, 'utf8');
    } catch (err) {
      console.error('Failed to write to log file:', err);
    }
  },

  /**
   * Log error level
   */
  error(message, error = null) {
    const log = error && error.stack ? `${message}\n${error.stack}` : message;
    this._writeLog(logLevels.ERROR, log);
  },

  /**
   * Log warning level
   */
  warn(message) {
    this._writeLog(logLevels.WARN, message);
  },

  /**
   * Log info level
   */
  info(message) {
    this._writeLog(logLevels.INFO, message);
  },

  /**
   * Log debug level (only in development)
   */
  debug(message) {
    if (process.env.NODE_ENV !== 'production') {
      this._writeLog(logLevels.DEBUG, message);
    }
  }
};

module.exports = logger;
