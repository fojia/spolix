import { describe, expect, it } from 'vitest';
import { useTestApp } from './helpers.ts';

const { app } = await useTestApp();

describe('security headers', () => {
  it('sets baseline headers and a strict CSP on API responses', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    const csp = String(response.headers['content-security-policy']);
    expect(csp).toContain(`default-src 'self'`);
    expect(csp).toContain(`script-src 'self'`);
    expect(csp).toContain(`object-src 'none'`);
    expect(csp).toContain(`frame-ancestors 'none'`);
  });

  it('sets headers on error responses too', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    expect(response.statusCode).toBe(401);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toBeTruthy();
  });

  it('exempts swagger docs from the CSP (it needs inline scripts)', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/docs/' });
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toBeUndefined();
  });
});

describe('HSTS', () => {
  it('is absent for http APP_URL', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(response.headers['strict-transport-security']).toBeUndefined();
  });

  it('is present with the default max-age for https APP_URL', async () => {
    const secure = await useTestApp({ env: { APP_URL: 'https://spolix.example.com' } });
    const response = await secure.app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(response.headers['strict-transport-security']).toBe('max-age=31536000');
  });

  it('sends max-age=0 when HSTS_MAX_AGE is 0', async () => {
    const disabled = await useTestApp({ env: { APP_URL: 'https://spolix.example.com', HSTS_MAX_AGE: '0' } });
    const response = await disabled.app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(response.headers['strict-transport-security']).toBe('max-age=0');
  });
});
