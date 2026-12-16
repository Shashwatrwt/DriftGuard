import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';

/** The raw report: every line printed is also kept, then written once with local paths and credentials removed. */
export class Report {
  private readonly lines: string[] = [];

  constructor(
    private readonly repoRoot: string,
    private readonly echo = true,
  ) {}

  line(text = ''): void {
    this.lines.push(text);
    if (this.echo) process.stdout.write(`${this.sanitize(text)}\n`);
  }

  section(title: string): void {
    this.line();
    this.line(title);
    this.line('='.repeat(Math.min(title.length, 100)));
  }

  /** Replaces the repo path with <repo>, the home directory with <home>, and redacts any connection credentials. */
  sanitize(text: string): string {
    let out = text;
    if (this.repoRoot !== '') out = out.split(this.repoRoot).join('<repo>');
    const home = homedir();
    if (home !== '') out = out.split(home).join('<home>');
    return out.replace(/postgres(?:ql)?:\/\/[^@\s'"]*@/g, 'postgres://<redacted>@');
  }

  write(path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${this.sanitize(this.lines.join('\n'))}\n`);
  }
}
