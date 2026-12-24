import { buildRouteTable } from '../http/define-route.js';
import { me } from './me.js';

/**
 * Every route of ours. A route that is not listed here is not mounted (`registerRoutes` takes only this table), and a
 * live route that is not listed fails N10. 2b-2 adds `GET /api/orgs/:orgId`, 2b-3 `POST /api/orgs`.
 */
export const ROUTES = buildRouteTable([me]);
