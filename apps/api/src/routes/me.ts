import { defineRoute } from '../http/define-route.js';

/**
 * Identity only: who the session says you are. It reads no tenant data and needs no org, which is why it still works
 * after a removal (N07 "identity routes keep working"). `me:read` is a self action: no org role holds it.
 */
export const me = defineRoute({
  method: 'GET',
  path: '/api/me',
  scope: 'self',
  action: 'me:read',
  run: ({ principal }) =>
    Promise.resolve({
      status: 200,
      body: { user: { id: principal.userId, emailVerified: principal.emailVerified } },
    }),
});
