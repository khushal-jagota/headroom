import type { HttpExposure } from '../app.ts';

const decision = '/api/tickets/:ticket_id/decision-operations/:operation_id';
const conversation = '/api/conversation/conversations/:conversation_id';
const reads = new Set([
  '/',
  '/_app/*',
  '/assets/*',
  '/static/*',
  '/service-worker.js',
  '/api/meta',
  '/api/health',
  '/api/server-link',
  '/api/navigation/view/snapshot',
  '/api/navigation/view/content',
  '/api/resource-versions',
  '/api/resource-body',
  '/api/review',
  '/api/review/queue',
  '/api/review-skips',
  '/api/attention/summary',
  '/api/projects',
  '/api/tickets',
  '/api/tickets/:ticket_id/workspace',
  '/api/tickets/:ticket_id/workspace/fields/:field',
  '/api/managers',
  '/api/managers/:item_id/workspace',
  '/api/chief/conversation',
  '/api/chief/page',
  '/api/workers/chief-of-staff/settings',
  '/api/conversation-history/:kind/:owner_id',
  '/api/artifact-catalog/:kind/:owner_id',
  '/api/machines',
  '/api/executor/health',
  '/api/drivers',
  '/api/drivers/:driver_kind/icon',
  '/api/worker-types',
  '/api/conversation/backends',
  '/api/notifications/settings',
  '/api/notifications/preferences',
  conversation,
  conversation + '/view',
  conversation + '/view/pages',
  conversation + '/view/body',
  conversation + '/view/body/content',
  conversation + '/view/receipts',
  decision,
]);
const writes = new Set([decision, '/api/review-skips', conversation + '/owner-read']);

// Use the router's matched pattern so spelling and encoding cannot widen the published surface.
export const demoExposure: HttpExposure = {
  allows(method, route) {
    if (method === 'GET' || method === 'HEAD') return reads.has(route);
    return method === 'POST' && writes.has(route);
  },
  bodyLimit: 64 * 1024,
  executorTransport: false,
};
