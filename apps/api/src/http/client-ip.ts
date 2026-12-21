import { CLIENT_IP_HEADER } from '@driftguard/auth';
import type { RequestHandler } from 'express';

/**
 * Better Auth's limiter reads the client address from `CLIENT_IP_HEADER` only (spec §5.3). Any client can send
 * that header, so it is deleted on the way in and set from Express's own resolution: `req.ip` (which honours
 * `trust proxy` = TRUST_PROXY_HOPS) or the socket address. It is never empty: a request with no address at all
 * has no socket left to answer on and is dropped, instead of sharing one "unknown" bucket.
 */
export function clientIp(): RequestHandler {
  return (req, res, next) => {
    Reflect.deleteProperty(req.headers, CLIENT_IP_HEADER);
    const ip = req.ip ?? req.socket.remoteAddress;
    if (ip === undefined || ip === '') {
      res.socket?.destroy();
      return;
    }
    req.headers[CLIENT_IP_HEADER] = ip;
    next();
  };
}
