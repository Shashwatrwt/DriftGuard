/**
 * Runs a synchronous body and reports its throw as a rejection, so every store method fails the same way
 * whether the problem is found before any I/O (a bad key) or during it.
 */
export function attempt<T>(body: () => T): Promise<T> {
  try {
    return Promise.resolve(body());
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error('store failure'));
  }
}
