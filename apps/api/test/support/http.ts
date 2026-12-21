import http from 'node:http';

/** `node:http` rather than `fetch`: the path goes out byte for byte, any header can be set, and the source address can be chosen. */
export interface HttpResult {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly setCookie: readonly string[];
  readonly text: string;
}

export interface RequestSpec {
  readonly method?: string;
  /** Sent as is: no normalisation, no encoding. */
  readonly path: string;
  /** An `undefined` value drops the header (used to remove a default). */
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly body?: string;
  /** Source address to bind (any 127.x.y.z works on Linux): a "real" second client. */
  readonly from?: string;
}

export interface TestServer {
  readonly port: number;
  request(spec: RequestSpec): Promise<HttpResult>;
  close(): Promise<void>;
}

export async function listen(handler: http.RequestListener): Promise<TestServer> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no listening address');
  const port = address.port;
  return {
    port,
    request: (spec) => send(port, spec),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => {
          if (error === undefined) resolve();
          else reject(error);
        });
      }),
  };
}

function send(port: number, spec: RequestSpec): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(spec.headers ?? {})) {
      if (value !== undefined) headers[name] = value;
    }
    if (spec.body !== undefined) headers['content-length'] = String(Buffer.byteLength(spec.body));
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: spec.method ?? 'GET',
        path: spec.path,
        headers,
        agent: false,
        ...(spec.from === undefined ? {} : { localAddress: spec.from }),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            setCookie: res.headers['set-cookie'] ?? [],
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (spec.body !== undefined) req.write(spec.body);
    req.end();
  });
}

export function parseJson(result: HttpResult): unknown {
  return JSON.parse(result.text) as unknown;
}
