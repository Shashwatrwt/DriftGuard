import { describe, expect, it } from 'vitest';

import { loadConfig } from '../../src/env.js';

const VALID = {
  NODE_ENV: 'development',
  BETTER_AUTH_SECRET: 'a'.repeat(32),
  BETTER_AUTH_URL: 'http://localhost:3000',
  TRUSTED_ORIGINS: 'http://localhost:3000, https://app.example.test',
  EMAIL_SINK: 'dev',
  API_PORT: '4000',
  DATABASE_AUTH_URL: 'postgres://u:p@127.0.0.1:5432/db',
  DATABASE_URL: 'postgres://app:p@127.0.0.1:5432/db',
};

function failure(overrides: Record<string, string | undefined>): string {
  try {
    loadConfig({ ...VALID, ...overrides });
  } catch (error) {
    return error instanceof Error ? error.message : 'not an Error';
  }
  return 'no error';
}

describe('loadConfig', () => {
  it('parses a valid environment into a frozen config with defaults', () => {
    const config = loadConfig(VALID);
    expect(config.production).toBe(false);
    expect(config.trustedOrigins).toEqual(['http://localhost:3000', 'https://app.example.test']);
    expect(config.port).toBe(4000);
    expect(config.trustProxyHops).toBe(0);
    expect(config.logLevel).toBe('info');
    expect(Object.isFrozen(config)).toBe(true);
    expect(loadConfig({ ...VALID, NODE_ENV: 'production' }).production).toBe(true);
  });

  it.each([
    ['BETTER_AUTH_SECRET', 'too-short'],
    ['BETTER_AUTH_SECRET', undefined],
    ['BETTER_AUTH_URL', 'not a url'],
    ['BETTER_AUTH_URL', 'ftp://example.test'],
    ['TRUSTED_ORIGINS', ''],
    ['TRUSTED_ORIGINS', 'http://localhost:3000/'],
    ['TRUSTED_ORIGINS', 'http://localhost:3000/path'],
    ['TRUSTED_ORIGINS', 'localhost:3000'],
    ['EMAIL_SINK', 'smtp'],
    ['EMAIL_SINK', 'memory'],
    ['API_PORT', '0'],
    ['API_PORT', '70000'],
    ['API_PORT', 'abc'],
    ['TRUST_PROXY_HOPS', '-1'],
    ['TRUST_PROXY_HOPS', '11'],
    ['DATABASE_AUTH_URL', 'mysql://x'],
    ['NODE_ENV', 'staging'],
  ])('rejects %s = %s and names the variable', (name, value) => {
    const message = failure({ [name]: value });
    expect(message).toContain('invalid configuration');
    expect(message).toContain(name);
  });

  it('never puts a value (secret, connection string) into the error message', () => {
    const message = failure({
      BETTER_AUTH_SECRET: 'short-secret-SENTINEL',
      DATABASE_AUTH_URL: 'mysql://user:password-SENTINEL@host/db',
    });
    expect(message).toContain('BETTER_AUTH_SECRET');
    expect(message).toContain('DATABASE_AUTH_URL');
    expect(message).not.toContain('SENTINEL');
  });
});
