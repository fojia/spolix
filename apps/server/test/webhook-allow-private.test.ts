import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp({ env: { WEBHOOKS_ALLOW_PRIVATE_NETWORKS: 'true' } });

describe('webhook URL validation with private networks allowed', () => {
  it('still rejects non-http schemes and credentials in the URL', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');

    for (const url of ['ftp://x/y', 'http://user:pass@10.0.0.1/h', 'not a url']) {
      const response = await admin.call('POST', '/projects/WEB/webhooks', { url, events: ['issue.updated'] });
      expect(response.status, url).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    }

    const ok = await admin.call('POST', '/projects/WEB/webhooks', {
      url: 'http://10.0.0.1/h',
      events: ['issue.updated'],
    });
    expect(ok.status).toBe(200);
  });
});
