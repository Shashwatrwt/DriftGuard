import type { EmailMessage, EmailSink } from './sink.js';

/** Tests only: keeps mail in an array. Production refuses it (`assertProductionSafe`). */
export class MemorySink implements EmailSink {
  readonly messages: EmailMessage[] = [];

  send(message: EmailMessage): Promise<void> {
    this.messages.push(message);
    return Promise.resolve();
  }

  /**
   * The newest message for `to`. Delivery is deliberately not awaited by Better Auth's request path (spec §5.1),
   * so the sink fills a moment after the response; poll instead of assuming an order.
   */
  async waitFor(to: string, timeoutMs = 3000): Promise<EmailMessage> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const message = [...this.messages].reverse().find((m) => m.to === to);
      if (message !== undefined) return message;
      if (Date.now() > deadline)
        throw new Error(`no mail for the address within ${String(timeoutMs)} ms`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}
