import net from 'node:net';

/**
 * A TCP proxy in front of the shared test container that breaks a connection at a BYTE COUNT, not at a time: no
 * sleeps, no race with the server. It forwards to the container global setup already started (no extra container).
 *
 * Safety rule for every test that uses it: no test forwards cluster-writing SQL through it. Drops are placed at or
 * before the handshake boundary of admin connections, readiness probes send only `SELECT 1`, and the one
 * pass-through of `runMigrations` targets a migrated clone (a no-op that writes nothing). Connections beyond the
 * rule list are dropped at byte 0, so a miscounted connection index can never run admin SQL on the shared cluster.
 */
export type Rule =
  /** Forward everything. */
  | { kind: 'pass' }
  /**
   * Forward exactly `afterClientBytes` client bytes, then drop on the NEXT client byte (which is not forwarded).
   * Triggering on the next byte, not on the count itself, keeps the drop after the server's reply to the
   * forwarded bytes: with `afterClientBytes` = a ReadyForQuery boundary the client has finished that round trip
   * and is just starting the next request. 0 drops on the first byte, i.e. at connect time.
   */
  | { kind: 'drop'; afterClientBytes: number; how: 'fin' | 'rst' }
  /** Answer the client's first bytes with a synthetic FATAL ErrorResponse carrying this SQLSTATE, then close. */
  | { kind: 'reply'; code: string; message: string };

export const pass = (): Rule => ({ kind: 'pass' });
export const dropAfter = (afterClientBytes: number, how: 'fin' | 'rst' = 'fin'): Rule => ({
  kind: 'drop',
  afterClientBytes,
  how,
});
export const replyFatal = (code: string, message = 'injected by drop-proxy'): Rule => ({
  kind: 'reply',
  code,
  message,
});

export interface ConnectionStats {
  index: number;
  rule: Rule;
  /** Client bytes forwarded to the server. */
  clientBytes: number;
  /** Server bytes forwarded to the client. */
  serverBytes: number;
  /** Client bytes forwarded at the moment each server ReadyForQuery ('Z') went by: the round-trip boundaries. */
  readyAt: number[];
  /** Resolves when the client side of this connection has closed. */
  closed: Promise<void>;
}

export interface DropProxy {
  host: string;
  port: number;
  connections: ConnectionStats[];
  close(): Promise<void>;
}

const DROP_AT_CONNECT: Rule = dropAfter(0);

function fatalResponse(code: string, message: string): Buffer {
  const field = (type: string, value: string): Buffer =>
    Buffer.concat([Buffer.from(type), Buffer.from(value), Buffer.from([0])]);
  const body = Buffer.concat([
    field('S', 'FATAL'),
    field('V', 'FATAL'),
    field('C', code),
    field('M', message),
    Buffer.from([0]),
  ]);
  const header = Buffer.alloc(5);
  header.write('E', 0);
  header.writeUInt32BE(body.length + 4, 1);
  return Buffer.concat([header, body]);
}

export async function startDropProxy(
  target: { host: string; port: number },
  rules: Rule[] | ((index: number) => Rule),
): Promise<DropProxy> {
  const connections: ConnectionStats[] = [];
  const sockets = new Set<net.Socket>();

  const server = net.createServer((client) => {
    const index = connections.length;
    const rule = typeof rules === 'function' ? rules(index) : (rules[index] ?? DROP_AT_CONNECT);
    let markClosed: () => void = () => undefined;
    const stats: ConnectionStats = {
      index,
      rule,
      clientBytes: 0,
      serverBytes: 0,
      readyAt: [],
      closed: new Promise<void>((resolve) => {
        markClosed = resolve;
      }),
    };
    connections.push(stats);
    sockets.add(client);
    client.setNoDelay(true);
    client.on('error', () => undefined);
    client.on('close', () => {
      sockets.delete(client);
      markClosed();
    });

    if (rule.kind === 'reply') {
      client.once('data', () => {
        client.end(fatalResponse(rule.code, rule.message));
      });
      return;
    }

    let dropped = false;
    const needsUpstream = rule.kind === 'pass' || rule.afterClientBytes > 0;
    const upstream = needsUpstream ? net.connect(target.port, target.host) : undefined;
    if (upstream !== undefined) {
      sockets.add(upstream);
      upstream.setNoDelay(true);
      upstream.on('error', () => {
        client.destroy();
      });
      upstream.on('close', () => {
        sockets.delete(upstream);
        if (!dropped) client.end();
      });
    }

    const dropNow = (how: 'fin' | 'rst'): void => {
      dropped = true;
      upstream?.destroy();
      if (how === 'rst') client.resetAndDestroy();
      else client.end();
    };

    // Minimal backend-message scanner: 1 type byte + int32 length (includes itself) + body.
    let pending = Buffer.alloc(0);
    upstream?.on('data', (chunk: Buffer) => {
      if (dropped) return;
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 5) {
        const length = pending.readUInt32BE(1);
        if (pending.length < 1 + length) break;
        if (pending[0] === 0x5a) stats.readyAt.push(stats.clientBytes);
        pending = pending.subarray(1 + length);
      }
      stats.serverBytes += chunk.length;
      client.write(chunk);
    });

    client.on('data', (chunk: Buffer) => {
      if (dropped) return;
      if (rule.kind === 'drop') {
        const room = rule.afterClientBytes - stats.clientBytes;
        if (chunk.length > room) {
          if (room > 0) {
            upstream?.write(chunk.subarray(0, room));
            stats.clientBytes += room;
          }
          dropNow(rule.how);
          return;
        }
      }
      stats.clientBytes += chunk.length;
      upstream?.write(chunk);
    });
    client.on('close', () => {
      upstream?.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('drop-proxy: no TCP address');

  return {
    host: '127.0.0.1',
    port: address.port,
    connections,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
