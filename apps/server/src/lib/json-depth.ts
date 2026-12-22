import type { FastifyInstance } from 'fastify';
import { AppError } from './errors.ts';

// Documents allow 100 nesting levels (~200 JSON levels) plus wrappers; anything beyond
// this cap cannot be a legitimate payload and overflows recursive validators.
export const MAX_JSON_DEPTH = 256;

/** Iterative depth measurement: arrays and objects nest, everything else is a leaf. */
export function jsonDepth(body: unknown): number {
  if (typeof body !== 'object' || body === null) return 0;
  let max = 0;
  const stack: { value: unknown; depth: number }[] = [{ value: body, depth: 1 }];
  while (stack.length) {
    const { value, depth } = stack.pop()!;
    if (depth > MAX_JSON_DEPTH) return depth;
    if (depth > max) max = depth;
    if (typeof value !== 'object' || value === null) continue;
    for (const child of Object.values(value)) {
      if (typeof child === 'object' && child !== null) stack.push({ value: child, depth: depth + 1 });
    }
  }
  return max;
}

/** Rejects bodies nested beyond MAX_JSON_DEPTH before schema validation can overflow the stack. */
export function registerJsonDepthGuard(app: FastifyInstance) {
  app.addHook('preValidation', async (request) => {
    const body = request.body;
    if (typeof body !== 'object' || body === null || Buffer.isBuffer(body)) return;
    if (jsonDepth(body) > MAX_JSON_DEPTH)
      throw new AppError('VALIDATION_ERROR', { reason: 'nested too deeply' });
  });
}
