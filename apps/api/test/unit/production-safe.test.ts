import { describe, expect, it } from 'vitest';

import { buildServices } from '../../src/compose.js';
import type { Config } from '../../src/env.js';
import { assertProductionSafe } from '../../src/production-safe.js';
import { testConfig } from '../support/capture.js';

/**
 * N21. There is no production-capable email sink yet (M9), so no configuration can pass in production. The
 * positive control is therefore a configuration that is safe in every respect but the sink: the thrown message
 * must name only the sink, which shows each other check passes when its input is fine.
 */
const SAFE_EXCEPT_SINK = {
  production: true,
  nodeEnv: 'production',
  baseURL: 'https://app.example.test',
  trustedOrigins: ['https://app.example.test'],
  databaseAuthUrl: 'postgres://x',
} as const;

function problem(overrides: Partial<Config>): string {
  try {
    assertProductionSafe(
      testConfig({ ...SAFE_EXCEPT_SINK, ...overrides, databaseAuthUrl: 'postgres://x' }),
    );
  } catch (error) {
    return error instanceof Error ? error.message : 'not an Error';
  }
  return 'no error';
}

describe('assertProductionSafe (N21)', () => {
  it('refuses the dev sink, and only the sink, when everything else is fine', () => {
    const message = problem({ emailSink: 'dev' });
    expect(message).toContain('email sink "dev"');
    expect(message).not.toContain('BETTER_AUTH_URL');
    expect(message).not.toContain('TRUSTED_ORIGINS');
    expect(message).not.toContain('BETTER_AUTH_SECRET');
  });

  it('refuses the memory sink too', () => {
    expect(problem({ emailSink: 'memory' })).toContain('email sink "memory"');
  });

  it.each([
    ['localhost', 'http://localhost:3000'],
    ['an IPv4 loopback', 'http://127.0.0.1:3000'],
    ['another loopback address', 'https://127.1.2.3'],
    ['IPv6 loopback', 'https://[::1]:3000'],
    ['0.0.0.0', 'https://0.0.0.0'],
    ['a *.localhost name', 'https://app.localhost'],
  ])('refuses %s in TRUSTED_ORIGINS', (_label, origin) => {
    const message = problem({
      emailSink: 'dev',
      trustedOrigins: ['https://app.example.test', origin],
    });
    expect(message).toContain('TRUSTED_ORIGINS contains a local address');
  });

  it('refuses a local or non-https BETTER_AUTH_URL', () => {
    expect(problem({ emailSink: 'dev', baseURL: 'http://localhost:3000' })).toContain(
      'BETTER_AUTH_URL is a local address',
    );
    expect(problem({ emailSink: 'dev', baseURL: 'http://app.example.test' })).toContain(
      'BETTER_AUTH_URL is not https',
    );
  });

  it('refuses a short secret and the placeholder secret', () => {
    expect(problem({ emailSink: 'dev', secret: 'x'.repeat(31) })).toContain('shorter than 32');
    expect(
      problem({ emailSink: 'dev', secret: 'change-me-generate-32-plus-random-characters-locally' }),
    ).toContain('placeholder');
  });

  it('reports every problem at once and never a value', () => {
    const message = problem({
      emailSink: 'dev',
      baseURL: 'http://localhost:3000',
      trustedOrigins: ['http://localhost:3000'],
      secret: 'short-SENTINEL',
    });
    expect(message).toContain('refusing to start in production');
    expect(message).toContain('email sink');
    expect(message).toContain('TRUSTED_ORIGINS');
    expect(message).toContain('shorter than 32');
    expect(message).not.toContain('SENTINEL');
  });

  it('the composition root refuses to start: buildServices throws before anything is created', () => {
    expect(() =>
      buildServices(
        testConfig({
          ...SAFE_EXCEPT_SINK,
          emailSink: 'dev',
          trustedOrigins: ['http://localhost:3000'],
          databaseAuthUrl: 'postgres://x',
        }),
      ),
    ).toThrow('refusing to start in production');
  });

  it('is a no-op outside production, whatever the configuration', () => {
    expect(() => {
      assertProductionSafe(
        testConfig({
          production: false,
          emailSink: 'dev',
          secret: 'short',
          trustedOrigins: ['http://localhost:3000'],
          databaseAuthUrl: 'postgres://x',
        }),
      );
    }).not.toThrow();
  });
});
