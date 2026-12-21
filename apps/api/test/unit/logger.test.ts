import { describe, expect, it } from 'vitest';

import { createLogger, scrub } from '../../src/logging/logger.js';
import { captureLogs } from '../support/capture.js';

/**
 * T9: the logger is the last barrier. Each case logs a value in a place a careless call site might, and checks both
 * that the value is gone (the requirement) and that something was logged (the control, so an empty capture cannot
 * pass the test).
 */
function logged(write: (log: ReturnType<typeof createLogger>) => void): string {
  const capture = captureLogs();
  write(createLogger({ level: 'info', destination: capture }));
  expect(capture.lines.length).toBe(1);
  return capture.lines[0] ?? '';
}

describe('redaction (path-based)', () => {
  it.each([
    ['top-level cookie', { cookie: 'COOKIE-VALUE-1' }],
    ['top-level set-cookie', { 'set-cookie': ['SETCOOKIE-VALUE-1'] }],
    ['authorization', { authorization: 'Bearer AUTH-VALUE-1' }],
    ['password', { password: 'PASSWORD-VALUE-1' }],
    ['token', { token: 'TOKEN-VALUE-1' }],
    ['nested password', { body: { password: 'PASSWORD-VALUE-1' } }],
    ['nested token', { body: { token: 'TOKEN-VALUE-1' } }],
    [
      'request headers',
      { req: { headers: { cookie: 'COOKIE-VALUE-1', authorization: 'Bearer AUTH-VALUE-1' } } },
    ],
    ['response headers', { res: { headers: { 'set-cookie': ['SETCOOKIE-VALUE-1'] } } }],
  ])('%s is censored', (_label, fields) => {
    const line = logged((log) => {
      log.info(fields, 'event');
    });
    expect(line).not.toMatch(/-VALUE-1/);
    expect(line).toContain('[Redacted]');
  });
});

describe('scrubbing (value-based)', () => {
  it('replaces dgt_ API-token strings in a message and in any field, at any depth', () => {
    const line = logged((log) => {
      log.info(
        { note: 'key dgt_AbC123xyz here', deep: { list: ['x', 'dgt_ZZZ999'] } },
        'got dgt_Msg000token',
      );
    });
    expect(line).not.toMatch(/dgt_[A-Za-z0-9]/);
    expect(line).toContain('[redacted]');
  });

  it('replaces e-mail addresses and JWT-shaped tokens', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJlbWFpbCI6InNlbnRpbmVsIn0.c2lnbmF0dXJlc2lnbmF0dXJl';
    const line = logged((log) => {
      log.warn(
        { detail: `link ${jwt} for sentinel.user@example.test` },
        'mail to sentinel.user@example.test',
      );
    });
    expect(line).not.toContain('sentinel.user');
    expect(line).not.toContain('eyJhbGci');
  });

  it('scrub() leaves ordinary text alone', () => {
    expect(scrub('request completed in 12 ms')).toBe('request completed in 12 ms');
  });

  it('control: an unredacted sentinel in a harmless field is kept, so the tests above can fail', () => {
    const line = logged((log) => {
      log.info({ note: 'plain-note' }, 'event');
    });
    expect(line).toContain('plain-note');
  });
});
