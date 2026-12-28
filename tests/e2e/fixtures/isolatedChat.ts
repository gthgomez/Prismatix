import { expect, type Page } from '@playwright/test';
import { setupAuthenticatedMock, type MockAppOptions } from './mockAuth';

/** Only the local app and intercepted fixture responses may load. */
export async function isolatedChat(page: Page, baseURL: string | undefined, routes?: MockAppOptions['routes']) {
  if (!baseURL || new URL(baseURL).hostname !== '127.0.0.1') throw Error('Requires a local app');
  const attempted: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL && !/^\/(auth|rest|functions)\/v1\//.test(url.pathname)) return route.continue();
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ json: [] });
    if (!['fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname)) attempted.push(url.hostname);
    return route.abort();
  });
  await setupAuthenticatedMock(page, { hasProviderKey: true, conversations: [], messages: [], costLogs: [], routes });
  const requests: Record<string, unknown>[] = [];
  await page.route('**/functions/v1/router*', async route => {
    requests.push(route.request().postDataJSON());
    return route.fallback();
  });
  return { requests, checkIsolation: () => expect(attempted).toEqual([]) };
}
