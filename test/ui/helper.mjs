// The screen is served by the main server; tests start one with an in-memory database and no login.
// `xangi` is the xangi Web Chat URL the server talks to (a fake in tests that need one).
import { createApp } from '../../src/server.ts';

process.env.PROACTIVE = 'off';   // no model calls or timers in screen tests

export function createUiServer(xangi = 'http://127.0.0.1:1', options = {}) {
  const app = createApp(':memory:', xangi || 'http://127.0.0.1:1', options);
  const close = app.server.close.bind(app.server);
  // Keep-alive connections would otherwise hold the server (and the test process) open.
  app.server.close = callback => { app.server.closeAllConnections(); return close(callback); };
  app.server.on('close', () => app.registry.db.close());
  return app.server;
}
