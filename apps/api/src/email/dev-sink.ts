import { chmod, mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';

import type { EmailMessage, EmailSink } from './sink.js';

/**
 * Appends one JSON line per mail to `<dir>/outbox.jsonl` (default `<cwd>/.dev-mail`, gitignored). The directory is
 * 0700 and the file 0600 because the lines contain live verification links. Nothing is written to the logger.
 */
export class DevFileSink implements EmailSink {
  private readonly dir: string;

  constructor(dir: string = join(process.cwd(), '.dev-mail')) {
    this.dir = dir;
  }

  async send(message: EmailMessage): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await chmod(this.dir, 0o700); // mkdir's mode is masked by umask and ignored for an existing directory
    const handle = await open(join(this.dir, 'outbox.jsonl'), 'a', 0o600);
    try {
      await handle.chmod(0o600);
      await handle.appendFile(`${JSON.stringify({ at: new Date().toISOString(), ...message })}\n`);
    } finally {
      await handle.close();
    }
  }
}
