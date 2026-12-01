import type { Config } from '../config.ts';
import type { Db } from '../db/client.ts';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';

export type AppMetrics = ReturnType<typeof createMetrics>;

export function createMetrics(config: Config, db: Db) {
  const register = new Registry();
  collectDefaultMetrics({ register });

  const appInfo = new Gauge({
    name: 'spolix_app_info',
    help: 'Application version information',
    labelNames: ['version'],
    registers: [register],
  });
  appInfo.labels(config.APP_VERSION).set(1);

  const httpRequests = new Counter({
    name: 'spolix_http_requests_total',
    help: 'HTTP requests by method, route template and status code',
    labelNames: ['method', 'route', 'status_code'],
    registers: [register],
  });
  const httpDuration = new Histogram({
    name: 'spolix_http_request_duration_seconds',
    help: 'HTTP request duration by method, route template and status code',
    labelNames: ['method', 'route', 'status_code'],
    registers: [register],
  });

  const pool = db.$client as unknown as { totalCount: number; idleCount: number; waitingCount: number };
  new Gauge({
    name: 'spolix_db_pool_connections',
    help: 'PostgreSQL connection pool connections',
    labelNames: ['state'],
    registers: [register],
    collect() {
      this.labels('total').set(pool.totalCount);
      this.labels('idle').set(pool.idleCount);
      this.labels('waiting').set(pool.waitingCount);
    },
  });

  const websocketConnections = new Gauge({
    name: 'spolix_websocket_connections',
    help: 'Open websocket connections by endpoint',
    labelNames: ['endpoint'],
    registers: [register],
  });
  websocketConnections.labels('realtime').set(0);
  websocketConnections.labels('collab').set(0);

  return { register, httpRequests, httpDuration, websocketConnections };
}
