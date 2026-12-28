import { buildRouteTable } from '../http/define-route.js';
import { me } from './me.js';
import { memberLeave, memberList, memberRemove, memberRoleChange } from './members.js';
import { orgRead } from './org.js';
import { orgCreate } from './org-create.js';
import { orgUpdate } from './org-update.js';
import { projectCreate, projectList, projectRead, projectUpdate } from './projects.js';

/**
 * Every route of ours. A route that is not listed here is not mounted (`registerRoutes` takes only this table), and a
 * live route that is not listed fails N10. Test-only probe routes are NOT listed here: they live under `test/support`
 * and are mounted through the raw test seam only (N10 proves production has none).
 */
export const ROUTES = buildRouteTable([
  me,
  orgRead,
  orgUpdate,
  orgCreate,
  projectList,
  projectCreate,
  projectRead,
  projectUpdate,
  memberList,
  memberRoleChange,
  memberRemove,
  memberLeave,
]);
