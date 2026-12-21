export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  /** Plain text. For a verification mail this contains the link, so a sink must never log it. */
  readonly body: string;
}

/** Where outgoing mail goes. No provider exists yet (M9); the dev and memory sinks are the only implementations. */
export interface EmailSink {
  send(message: EmailMessage): Promise<void>;
}
