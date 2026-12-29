import pino from 'pino';

export function createLogger(level = 'info'): pino.Logger {
  return pino({
    level,
    base: { service: 'kairo-api' },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.password',
        '*.passwordHash',
        '*.ticket',
        '*.token',
        '*.jwtSecret',
        '*.geminiApiKey',
        '*.GEMINI_API_KEY',
        '*.JWT_SECRET',
        '*.prompt',
        '*.userText',
        '*.assistantText',
        '*.text',
        '*.delta',
        '*.email',
      ],
      censor: '[REDACTED]',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export type AppLogger = pino.Logger;
