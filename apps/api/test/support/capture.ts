import { randomBytes } from 'node:crypto';

import type { DestinationStream } from 'pino';

import type { Config } from '../../src/env.js';

/** A Pino destination that keeps every line, so a test can read exactly what would have been written. */
export interface LogCapture extends DestinationStream {
  readonly lines: string[];
  records(): Record<string, unknown>[];
}

export function captureLogs(): LogCapture {
  const lines: string[] = [];
  return {
    lines,
    write(chunk: string) {
      for (const line of chunk.split('\n')) if (line !== '') lines.push(line);
    },
    records() {
      return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    },
  };
}

/** Configuration built in process. The secret is random per call: no test reads a secret from any file. */
export function testConfig(overrides: Partial<Config> & { databaseAuthUrl: string }): Config {
  return {
    // Closed port, no credentials: pools connect lazily, so a test that never queries needs no database (probe P-B6).
    databaseUrl: 'postgres://placeholder@127.0.0.1:9/none',
    nodeEnv: 'test',
    production: false,
    logLevel: 'info',
    secret: randomBytes(32).toString('hex'),
    baseURL: 'http://localhost:3000',
    trustedOrigins: ['http://localhost:3000'],
    emailSink: 'memory',
    port: 0,
    trustProxyHops: 0,
    ...overrides,
  };
}
