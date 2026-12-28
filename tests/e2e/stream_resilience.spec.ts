import { expect, test, type Page } from '@playwright/test';
import { setupAuthenticatedMock, signInAsMockUser } from './fixtures/mockAuth';

declare global {
  interface Window {
    testStream: {
      calls: number;
      push: (chunk?: string, finish?: boolean) => void;
    };
  }
}

// Resolve headers separately from body. Playwright's regular route.fulfill
// buffers the complete event stream, hiding edits between two tokens.
async function openTurn(page: Page) {
  await setupAuthenticatedMock(page, { conversations: [], messages: [] });
  await page.addInitScript(() => {
    const request = window.fetch.bind(window);
    const encode = new TextEncoder();
    window.testStream = { calls: 0, push: () => { throw Error('No active stream'); } };
    window.fetch = async (input, options) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
      if (url.pathname !== '/functions/v1/router') return request(input, options);
      window.testStream.calls++;
      return new Response(new ReadableStream({
        start(controller) {
          options?.signal?.addEventListener('abort', () => {
            controller.error(new DOMException('Stopped', 'AbortError'));
          }, { once: true });
          window.testStream.push = (text, finish) => {
            if (text) {
              const data = JSON.stringify({ type: 'content_block_delta', delta: { text } });
              controller.enqueue(encode.encode('data: ' + data + '\n\n'));
            }
            if (finish !== undefined) {
              if (finish) controller.enqueue(encode.encode('data: [DONE]\n\n'));
              controller.close();
            }
          };
        },
      }), { headers: { 'Content-Type': 'text/event-stream', 'X-Router-Model': 'gemini-3.8-flash' } });
    };
  });
  await signInAsMockUser(page);
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  await draft.fill('First question');
  await draft.press('Enter');
  await expect.poll(() => page.evaluate(() => window.testStream.calls)).toBe(1);
  await page.evaluate(() => window.testStream.push('Partial answer. '));
  await expect(page.locator('.message-assistant').last()).toContainText('Partial answer.');
  return draft;
}

test('one live status reports start and outcome without reading repeated chunks or prices', async ({ page }) => {
  const draft = await openTurn(page);
  const status = page.locator('#composer-stream-status[aria-live="polite"][aria-atomic="true"]:not([role])');
  await expect(status).toHaveText('Receiving a response. You can draft your next message.');
  await status.evaluate(region => {
    new MutationObserver(() => region.setAttribute('data-observed-change', 'yes'))
      .observe(region, { subtree: true, childList: true, characterData: true });
  });
  await draft.fill('Keep my next draft');
  for (const text of ['First fragment. ', 'Second fragment. ', 'Final fragment. ']) {
    await page.evaluate(chunk => window.testStream.push(chunk), text);
    await expect(page.locator('.message-assistant').last()).toContainText(text.trim());
    await expect(status).not.toHaveAttribute('data-observed-change', 'yes');
    await expect(page.locator('[aria-live] .cost-estimator-total, [role="status"] .cost-estimator-total')).toHaveCount(0);
  }
  await page.evaluate(() => window.testStream.push('', true));
  await expect(status).toHaveText('Response complete. Usage recording pending. Save unconfirmed. Copy the response before leaving.');
  await expect(page.locator('.transcript-unsaved-notice')).toContainText('could not be saved');
  await expect(page.locator('.cost-estimator-reconcile-note[role="status"]')).toHaveCount(0);
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue('Keep my next draft');
  expect(await page.evaluate(() => window.testStream.calls)).toBe(1);
});

test('keyboard stop returns focus to the draft and announces cancellation once', async ({ page }) => {
  const draft = await openTurn(page);
  await draft.fill('Preserve this unsent question');
  const stop = page.getByRole('button', {name:'Stop generating', exact:true});
  await stop.focus();
  await page.keyboard.press('Enter');
  await expect(stop).toHaveCount(0);
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue('Preserve this unsent question');
  await expect(page.locator('#composer-stream-status[aria-live="polite"]')).toHaveText(/^Response stopped(\.| )/);
  await expect(page.locator('.message-assistant').last()).toContainText('Partial answer.');
  expect(await page.evaluate(() => window.testStream.calls)).toBe(1);
});

test('a second draft survives streaming, rotation and promotion to a saved thread', async ({ page }) => {
  const draft = await openTurn(page);
  await expect(draft).toBeEditable();
  await draft.fill('Next question');
  await draft.press('Enter');
  expect(await page.evaluate(() => window.testStream.calls)).toBe(1);
  await page.setViewportSize({ width: 740, height: 360 });
  await page.evaluate(() => window.testStream.push('Final answer.', true));
  await expect(page.locator('.message-assistant').last()).toContainText('Partial answer. Final answer.');
  await expect(draft).toHaveValue('Next question');
  await expect(page.locator('.send-button')).toBeEnabled();
  await page.locator('.px-new').click();
  await expect(draft).toHaveValue('');
  expect(await page.evaluate(() => window.testStream.calls)).toBe(1);
});

test('an interrupted response does not replace a newer draft', async ({ page }) => {
  const draft = await openTurn(page);
  await expect(draft).toBeEditable();
  await draft.fill('Keep this new text');
  await page.evaluate(() => window.testStream.push('', false));
  await expect(page.locator('.message-assistant').last()).toContainText(/interrupted before completion/);
  await expect(draft).toHaveValue('Keep this new text');
  expect(await page.evaluate(() => window.testStream.calls)).toBe(1);
});

test('Retry sends only the failed turn and leaves a later draft alone', async ({ page }) => {
  await setupAuthenticatedMock(page, { conversations: [], messages: [] });
  const queries: unknown[] = [];
  await page.route('**/functions/v1/router*', async route => {
    queries.push(route.request().postDataJSON().query);
    if (queries.length === 1) return route.fulfill({ status: 503, json: { code: 'admission_unavailable' } });
    return route.fallback();
  });
  await signInAsMockUser(page);
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  await draft.fill('Send only this');
  await draft.press('Enter');
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  expect(queries).toHaveLength(1);
  await draft.fill('Unsent next question');
  await retry.click();
  await expect(page.locator('.message-assistant').last()).toContainText('Hello from verified');
  expect(queries).toEqual(['Send only this', 'Send only this']);
  await expect(draft).toHaveValue('Unsent next question');
});

test('malformed events ending with DONE cannot create a successful empty turn', async ({ page }) => {
  await setupAuthenticatedMock(page);
  let calls = 0;
  await page.route('**/functions/v1/router*', async route => {
    calls++;
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {bad-frame\n\ndata: [DONE]\n\n' });
  });
  await signInAsMockUser(page);
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  await draft.fill('Keep this prompt');
  await draft.press('Enter');
  await expect(page.locator('.stream-outcome')).toContainText(/interrupted|closed prematurely|invalid response/i);
  await expect(draft).toHaveValue('Keep this prompt');
  expect(calls).toBe(1);
});

test('network loss pauses sending without suggesting a missing credential', async ({ page }) => {
  await setupAuthenticatedMock(page);
  let calls = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/functions/v1/router') calls++;
  });
  await signInAsMockUser(page);
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  await draft.fill('Retry deliberately');
  await page.context().setOffline(true);
  await expect(page.locator('.offline-status-banner')).toBeVisible();
  await expect(page.locator('.provider-setup-composer-status')).toBeHidden();
  await draft.press('Enter');
  await expect(page.locator('.send-validation-error')).toContainText(/offline.*retry/i);
  await page.context().setOffline(false);
  await expect(draft).toHaveValue('Retry deliberately');
  await expect(page.locator('.send-button')).toBeEnabled();
  expect(calls).toBe(0);
  await page.locator('.send-button').click();
  await expect(page.locator('.message-assistant').last()).toContainText('Hello from verified');
  expect(calls).toBe(1);
});

for (const [status, code, reason] of [
  [429, 'provider_rate_limited', /23 seconds/],
  [503, 'admission_unavailable', /temporarily unavailable/],
] as const) {
  test(`${code} retains the prompt and does not replay automatically`, async ({ page }) => {
    await setupAuthenticatedMock(page);
    let calls = 0;
    await page.route('**/functions/v1/router*', async route => {
      calls++;
      await route.fulfill({ status, headers: { 'Retry-After': '23', 'Access-Control-Expose-Headers': 'Retry-After' }, json: { code } });
    });
    await signInAsMockUser(page);
    await page.clock.install();
    const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
    await draft.fill('Pause here');
    await draft.press('Enter');
    await expect(page.locator('.draft-recovery-bar')).toContainText(reason);
    await expect(draft).toHaveValue('Pause here');
    await page.clock.fastForward(30_000);
    expect(calls).toBe(1);
  });
}
