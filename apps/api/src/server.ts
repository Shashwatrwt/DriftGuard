import { loadConfig } from './env.js';
import { buildServices } from './compose.js';

/**
 * Entry point. Configuration comes from the process environment only (`node --env-file=… dist/server.js` if you
 * keep a local file). It listens on loopback until M9 decides the deployment topology.
 */
function main(): void {
  const config = loadConfig();
  const services = buildServices(config);
  const server = services.app.listen(config.port, '127.0.0.1', () => {
    services.logger.info({ port: config.port }, 'api listening');
  });
  const shutdown = (): void => {
    server.close(() => {
      services.close().then(
        () => process.exit(0),
        () => process.exit(1),
      );
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

try {
  main();
} catch (error) {
  // Configuration errors name variables, never values (env.ts, production-safe.ts), so the message is safe.
  process.stderr.write(
    `startup failed: ${error instanceof Error ? error.message : 'unknown error'}\n`,
  );
  process.exit(1);
}
