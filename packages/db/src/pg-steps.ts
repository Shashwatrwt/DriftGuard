/**
 * Names the step a lost connection interrupted. Internal to packages/db (not exported from the package index).
 *
 * node-postgres reports a socket that closes under a connected client as an 'error' EVENT on the client; with no
 * listener that is an unhandled error ("Connection terminated unexpectedly") that names nothing, and the code
 * that was running usually fails a moment later with a different message ("Client has encountered a connection
 * error and is not queryable") that hides the real one. A step guard listens for the event, remembers the FIRST
 * connection error, and rejects the running step with a message that names the scope and the step.
 */

const noop = (): void => undefined;

function codeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const { code } = error as { code?: unknown };
  return typeof code === 'string' ? code : undefined;
}

/** A failure of a named step. The original error is kept as `cause`. */
export class StepError extends Error {
  readonly scope: string;
  readonly step: string;
  /** SQLSTATE or Node error code of the cause, when it has one. */
  readonly code: string | undefined;

  constructor(scope: string, step: string, cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    const code = codeOf(cause);
    const suffix = code === undefined || message.includes(code) ? '' : ` [${code}]`;
    super(`${scope}: step "${step}" failed: ${message}${suffix}`, { cause });
    this.name = 'StepError';
    this.scope = scope;
    this.step = step;
    this.code = code;
  }
}

/**
 * A statement the server rejected (severity ERROR: constraint, lock, cancel...). The connection is fine, so the
 * error already says what happened and is rethrown unchanged. FATAL and PANIC (57P01, 57P02, 57P03...) end the
 * session and are not statement errors.
 */
function isStatementError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'severity' in error &&
    (error as { severity?: unknown }).severity === 'ERROR'
  );
}

export interface StepGuard {
  /** Pass to `client.on('error', ...)`. A property, so it can be handed over without binding. */
  onError: (error: Error) => void;
  /** True once any connection error has been seen. */
  isDead: () => boolean;
  /**
   * Runs one named step. Rejects with a StepError as soon as the connection dies (even if the step's own promise
   * never settles), and at once if it already died. Statement errors pass through unchanged.
   */
  step: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
}

export function createStepGuard(scope: string): StepGuard {
  let dead: Error | undefined;
  let currentStep: string | undefined;
  let rejectCurrent: ((error: StepError) => void) | undefined;
  // Read through a function: the compiler cannot see that onError() assigns `dead` while a step is awaiting.
  const deadNow = (): Error | undefined => dead;

  return {
    onError: (error) => {
      dead ??= error;
      if (currentStep !== undefined) rejectCurrent?.(new StepError(scope, currentStep, dead));
    },
    isDead: () => deadNow() !== undefined,
    step: async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
      const alreadyDead = deadNow();
      if (alreadyDead !== undefined) throw new StepError(scope, name, alreadyDead);
      currentStep = name;
      const failure = new Promise<never>((_resolve, reject) => {
        rejectCurrent = reject;
      });
      // Whichever side loses the race must never become an unhandled rejection: the connection error can win
      // while drizzle's masking ROLLBACK, or a query on the dead client, rejects later.
      failure.catch(noop);
      const work = fn();
      work.catch(noop);
      try {
        return await Promise.race([work, failure]);
      } catch (error) {
        if (error instanceof StepError) throw error;
        const connectionError = deadNow();
        if (connectionError === undefined && isStatementError(error)) throw error;
        throw new StepError(scope, name, connectionError ?? error);
      } finally {
        rejectCurrent = undefined;
      }
    },
  };
}
