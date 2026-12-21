import { chmod, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DevFileSink } from '../../src/email/dev-sink.js';
import { MemorySink } from '../../src/email/memory-sink.js';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'dg-sink-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const mail = (to: string) => ({
  to,
  subject: 'Verify',
  body: `link https://x.test/verify?token=SECRET-${to}`,
});

describe('DevFileSink', () => {
  it('appends one JSON line per mail; the directory is 0700 and the file 0600', async () => {
    const dir = join(root, 'fresh', '.dev-mail');
    const sink = new DevFileSink(dir);
    await sink.send(mail('a@example.test'));
    await sink.send(mail('b@example.test'));
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect((await stat(join(dir, 'outbox.jsonl'))).mode & 0o777).toBe(0o600);
    const lines = (await readFile(join(dir, 'outbox.jsonl'), 'utf8')).trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ to: 'a@example.test', subject: 'Verify' });
    expect(JSON.parse(lines[1] ?? '')).toMatchObject({ to: 'b@example.test' });
  });

  it('tightens a directory and file that already exist with loose permissions', async () => {
    const dir = join(root, 'loose');
    await mkdir(dir, { mode: 0o755 });
    await chmod(dir, 0o755);
    const sink = new DevFileSink(dir);
    await sink.send(mail('c@example.test'));
    await chmod(join(dir, 'outbox.jsonl'), 0o644);
    await sink.send(mail('d@example.test'));
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect((await stat(join(dir, 'outbox.jsonl'))).mode & 0o777).toBe(0o600);
  });
});

describe('MemorySink', () => {
  it('keeps messages and waitFor returns the newest one for an address', async () => {
    const sink = new MemorySink();
    await sink.send(mail('a@example.test'));
    await sink.send({ ...mail('a@example.test'), subject: 'second' });
    expect((await sink.waitFor('a@example.test')).subject).toBe('second');
  });

  it('waitFor sees a message that arrives later and times out otherwise', async () => {
    const sink = new MemorySink();
    setTimeout(() => {
      void sink.send(mail('late@example.test'));
    }, 50);
    expect((await sink.waitFor('late@example.test')).to).toBe('late@example.test');
    await expect(sink.waitFor('never@example.test', 100)).rejects.toThrow('no mail');
  });
});
