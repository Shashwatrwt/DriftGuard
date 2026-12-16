import { MAX_JSONB_TEXT_BYTES as CORE_LIMIT } from '@driftguard/core';
import { describe, expect, it } from 'vitest';

import { MAX_JSONB_TEXT_BYTES as SCHEMA_LIMIT } from '../../src/schema/common.js';

describe('jsonb size backstop', () => {
  it('the schema copy of the limit equals core (drizzle-kit loads the schema without workspace imports)', () => {
    expect(SCHEMA_LIMIT).toBe(CORE_LIMIT);
    expect(SCHEMA_LIMIT).toBe(1.5 * 1024 * 1024);
  });
});
