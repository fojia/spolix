import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

/** Raw JSON text of a filter nested `depth` levels — JSON.stringify itself overflows at this depth. */
function nestedFilterJson(depth: number) {
  const leaf = '{"field":"priority","op":"eq","value":"high"}';
  return '{"and":['.repeat(depth) + leaf + ']}'.repeat(depth);
}

function postRaw(cookie: string, url: string, body: string) {
  return app.inject({
    method: 'POST',
    url: `/api/v1${url}`,
    headers: { cookie, 'content-type': 'application/json' },
    payload: body,
  });
}

describe('JSON depth cap', () => {
  it('rejects deeply nested filter JSON instead of crashing validation', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');

    const deep = await postRaw(
      admin.cookie,
      '/projects/WEB/views/run',
      `{"query":{"filter":${nestedFilterJson(5000)}}}`,
    );
    expect(deep.statusCode).toBe(400);
    expect(deep.json().error.code).toBe('VALIDATION_ERROR');

    // The server is still alive after the attack payload.
    const health = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(health.statusCode).toBe(200);

    const shallow = await postRaw(
      admin.cookie,
      '/projects/WEB/views/run',
      `{"query":{"filter":${nestedFilterJson(50)}}}`,
    );
    expect(shallow.statusCode).toBe(200);

    const view = await postRaw(
      admin.cookie,
      '/projects/WEB/views',
      `{"name":"Deep","query":{"filter":${nestedFilterJson(5000)}}}`,
    );
    expect(view.statusCode).toBe(400);
    expect(view.json().error.code).toBe('VALIDATION_ERROR');
  });
});
