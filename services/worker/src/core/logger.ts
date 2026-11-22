import pino from 'pino';
import type { Logger } from 'pino';

/**
 * pino JSON only (AGENTS §6). Authorization/cookies/card metadata are redacted
 * at the logger so a future handler cannot leak them by accident.
 */
export function createLogger(level: string, service = 'worker'): Logger {
  return pino({
    level,
    base: { service, pid: process.pid },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [
        'req.headers.authorization',
        'headers.authorization',
        'authorization',
        'cookie',
        'req.headers.cookie',
        '*.pan',
        '*.card_number',
        '*.cvv',
      ],
      censor: '[redacted]',
    },
    formatters: {
      level: (label) => ({ level: label }),
    },
  });
}
