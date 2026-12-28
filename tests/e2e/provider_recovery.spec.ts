import { expect, test, type Page } from '@playwright/test';
import type { ProviderSettingsPayload, ProviderState } from '../../src/types';
import { servingRouteFixture } from '../helpers/serving-route-fixtures';
import { isolatedChat } from './fixtures/isolatedChat';
import { MOCK_CHAT_ROUTES, signInAsMockUser } from './fixtures/mockAuth';

test.use({ serviceWorkers: 'block', actionTimeout: 10_000 });

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message Prismatix' });
const settings = (page: Page) => page.getByRole('dialog', { name: 'Provider plug-ins' });
const direct = { ...servingRouteFixture('openai'), name: 'Sol online' };
const secondary = { ...MOCK_CHAT_ROUTES[0]!, tariff: { ...MOCK_CHAT_ROUTES[0]!.tariff, billing: 'prepaid_credits' as const } };

function connection(id: ProviderState['id'], label: string, ready = true): ProviderState {
  return {
    id, label, enabled: ready, userEnabled: ready, hasKey: ready, keyLast4: ready ? '0000' : null,
    offeredByDefault: id === 'openrouter', defaultProvider: false,
    status: ready ? 'enabled' : 'not_configured', inventoryStatus: ready ? 'verified' : 'not_configured',
    qualifiedModelCount: ready ? 1 : 0, lastSuccessfulRefresh: ready ? new Date().toISOString() : null,
  };
}

async function openSettings(page: Page) {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.locator('.user-dropdown').getByRole('button', { name: 'Provider plug-ins' }).click();
  await expect(settings(page)).toBeVisible();
}

test('a rejected saved OpenAI key stays blocked until a verified replacement, then sends the preserved draft once', async ({ page, baseURL }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 360, height: 740 });
  const { requests, checkIsolation } = await isolatedChat(page, baseURL);
  const rejected: ProviderState = {
    ...connection('openai', 'OpenAI'), enabled: false, status: 'invalid_revoked', inventoryStatus: 'invalid_revoked',
    qualifiedModelCount: 0, availableModelCount: 31, lastSuccessfulRefresh: '2026-01-02T00:00:00Z',
  };
  const state: ProviderSettingsPayload = {
    providers: [connection('openrouter', 'OpenRouter', false), rejected, connection('google', 'Google', false)],
    routes: [], defaultProvider: null,
  };
  const invalid = 'rejected-synthetic-marker';
  const valid = 'updated-synthetic-marker';
  let saves = 0;
  let leaked = false;
  const hasMarker = (text: string) => [invalid, valid].some(marker => text.includes(marker));
  page.on('console', event => { leaked ||= hasMarker(event.text()); });
  await page.route('**/functions/v1/provider-settings*', route => {
    const body = route.request().method() === 'POST' ? route.request().postDataJSON() : {};
    if (body.action === 'validate_key') {
      // Deliberately hostile diagnostic, never acceptable as user-facing copy.
      return route.fulfill({ json: { provider: 'openai', status: body.apiKey === invalid ? 'invalid_revoked' : 'enabled', message: body.apiKey } });
    }
    if (body.action === 'set_enabled') {
      rejected.userEnabled = Boolean(body.enabled);
      // A stale catalog row must not grant access once the credential was rejected.
      rejected.enabled = Boolean(body.enabled);
      state.routes = [direct];
    }
    if (body.action === 'set_key') {
      saves++;
      if (body.apiKey === valid) {
        state.providers[1] = connection('openai', 'OpenAI');
        state.routes = [direct];
      }
    }
    if (body.action === 'delete_key') {
      state.providers[1] = connection('openai', 'OpenAI', false);
      state.routes = [];
    }
    return route.fulfill({ json: state });
  });
  const reason = 'Selected an eligible connection using the balanced routing policy.';
  const answer = 'Synthetic reply from the repaired connection.';
  await page.route('**/functions/v1/router*', route => {
    requests.push(route.request().postDataJSON());
    const executionId = '00000000-0000-4000-8000-000000000811';
    const decision = { selection: 'auto', modelTier: direct.canonicalId, gateway: 'direct_fallback', reason, fallbackUsed: false, priceKnown: true };
    const headers = {
      'X-Router-Model': direct.canonicalId, 'X-Router-Model-Id': direct.upstreamId, 'X-Provider': direct.provider,
      'X-Route-Decision': encodeURIComponent(JSON.stringify(decision)), 'X-Prismatix-Execution-Id': executionId,
    };
    const events = [
      { type: 'meta', model: direct.canonicalId },
      { type: 'content_block_delta', delta: { text: answer } },
      { type: 'receipt', executionId, status: 'completed', transcript: { saved: true },
        settlement: { state: 'settled', committedUsd: 0, pendingCalls: 0 },
        calls: [{ stage: 'baseline', participant: direct.provider, attemptNumber: 1, servedModel: direct.upstreamId, costStatus: 'settled', totalCost: 0 }] },
    ];
    return route.fulfill({
      headers: { ...headers, 'Access-Control-Expose-Headers': Object.keys(headers).join(', '), 'Content-Type': 'text/event-stream' },
      body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n',
    });
  });

  await signInAsMockUser(page, { verifyConfiguredProviders: false });
  const cause = 'OpenAI rejected this saved key';
  for (const selector of ['.first-run-card h2', '.arctic-route-status', '.provider-setup-composer-status']) {
    await expect(page.locator(selector)).toContainText(cause);
  }
  const draft = 'Send after repairing this key.';
  await composer(page).fill(draft);
  await composer(page).press('Enter');
  await expect(composer(page)).toHaveValue(draft);
  const cta = page.locator('.first-run-card').getByRole('button', { name: 'Open Provider Settings' });
  await cta.click();
  const dialog = settings(page);
  const card = dialog.getByRole('group', { name: 'OpenAI', exact: true });
  const field = card.getByLabel('OpenAI API key');
  await expect(dialog.locator('.provider-card').first()).toHaveAttribute('aria-label', 'OpenAI');
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport();
  await expect(card).toContainText(cause);
  await expect(card).toContainText('OpenAI API billing is separate from your ChatGPT plan');
  const filter = dialog.getByLabel('Filter providers');
  await filter.selectOption('saved');
  await expect(dialog.locator('.provider-card')).toHaveCount(1);
  await expect(card).toBeVisible();
  await dialog.getByLabel('Search providers').fill('google');
  await expect(dialog.locator('.provider-card')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Clear filters' }).click();
  await expect(dialog.locator('.provider-card')).toHaveCount(3);
  const toggle = card.getByRole('switch');
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(card).toContainText(cause);
  await expect(card.locator('.provider-route-list')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(cta).toBeFocused();
  await expect(page.locator('.provider-setup-composer-status')).toContainText(cause);
  await cta.click();
  await expect(field).toBeFocused();
  await field.fill(invalid);
  await expect(field).toHaveAttribute('type', 'password');
  await card.getByRole('button', { name: 'Update' }).click();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(card).toContainText('Nothing was saved');
  expect(hasMarker(await page.locator('body').innerText())).toBe(false);
  expect(saves).toBe(0);
  await field.fill(valid);
  await card.getByRole('button', { name: 'Update' }).click();
  await expect(card).toContainText('Key saved and verified. 1 model is ready.');
  expect(saves).toBe(1);
  await expect(field).toHaveValue('');
  await expect(card.locator('.provider-route-list')).toContainText(direct.upstreamId);
  await page.keyboard.press('Escape');
  await expect(page.locator('.first-run-card,.provider-setup-composer-status')).toHaveCount(0);
  await expect(composer(page)).toHaveValue(draft);
  await expect(page.locator('.arctic-route-status')).toContainText('Provider verified');
  expect(requests).toHaveLength(0);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.getByText(answer, { exact: true })).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0]?.query).toBe(draft);
  await page.locator('.message-model-pill').click();
  const meta = page.locator('.metadata-popover');
  await expect(meta).toContainText('Auto routing');
  await expect(meta).toContainText(reason);
  await expect(meta).toContainText(direct.id);
  await expect(meta).toContainText('OpenAI');
  await expect(meta).not.toContainText('Legacy direct provider');
  await page.locator('.message-model-pill').click();
  await openSettings(page);
  await card.getByRole('button', { name: 'Remove' }).click();
  await expect(card).toContainText('Not configured');
  await page.keyboard.press('Escape');
  // Removing the provider preserves saved answers. Model the successful
  // transcript receipt, then check both returning and new-chat states.
  const id = requests[0]!.conversationId;
  expect(id).toEqual(expect.any(String));
  await page.route('**/rest/v1/conversations*', route => route.fulfill({ json: [
    { id, project_id: null, title: 'Saved reply', last_activity_at: '2026-11-17T14:00:01Z' },
  ] }));
  await page.route('**/rest/v1/messages*', route => {
    expect(new URL(route.request().url()).searchParams.get('conversation_id')).toBe('eq.' + id);
    return route.fulfill({ json: [
      { conversation_id: id, id: 'saved-answer', role: 'assistant', content: answer, created_at: '2026-11-17T14:00:01Z' },
      { conversation_id: id, id: 'saved-prompt', role: 'user', content: draft, created_at: '2026-11-17T14:00:00Z' },
    ] });
  });
  await page.reload();
  await expect(page.getByText(answer, { exact: true })).toBeVisible();
  await expect(page.locator('.provider-readiness-banner[role=alert]')).toContainText('Connect');
  await expect(page.locator('.send-button')).toBeDisabled();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(page.locator('.first-run-card')).toBeVisible();
  await composer(page).fill('New input with no connection');
  await composer(page).press('Enter');
  await expect(page.locator('.provider-setup-composer-status')).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(hasMarker(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])))).toBe(false);
  expect(leaked).toBe(false);
  checkIsolation();
});

test('disabling the default pauses Auto across reload while another paid route remains eligible', async ({ page, baseURL }) => {
  const { requests, checkIsolation } = await isolatedChat(page, baseURL);
  const primary = { ...connection('openrouter', 'OpenRouter'), defaultProvider: true };
  const state: ProviderSettingsPayload = {
    providers: [primary, connection('openai', 'OpenAI')], routes: [direct, secondary], defaultProvider: 'openrouter',
  };
  await page.route('**/functions/v1/provider-settings*', route => {
    const body = route.request().method() === 'POST' ? route.request().postDataJSON() : {};
    if (body.action === 'set_enabled' && body.provider === 'openrouter' && !body.enabled) {
      primary.enabled = primary.userEnabled = primary.defaultProvider = false;
      state.defaultProvider = null;
      state.routes = [direct];
    }
    return route.fulfill({ json: state });
  });
  await signInAsMockUser(page, { verifyConfiguredProviders: false });
  await openSettings(page);
  const defaultToggle = settings(page).getByRole('switch', { name: 'Enable OpenRouter' });
  await defaultToggle.click();
  await expect(defaultToggle).not.toBeChecked();
  await expect(settings(page)).toContainText('Auto Router is paused');
  await page.keyboard.press('Escape');
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await expect(page.locator('.provider-readiness-banner')).toContainText('Auto Router is paused');
    await composer(page).fill('Hold until approved.');
    await composer(page).press('Enter');
    await expect(composer(page)).toHaveValue('Hold until approved.');
    expect(requests).toHaveLength(0);
  }
  await page.getByRole('button', { name: 'Review providers' }).click();
  await settings(page).getByRole('button', { name: 'Resume Auto Router' }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.provider-readiness-banner')).toHaveCount(0);
  await page.locator('.composer-model-pill').click();
  await expect(page.locator('.composer-account-route')).toHaveCount(1);
  await expect(page.locator('.composer-account-route')).toContainText(direct.id);
  await page.keyboard.press('Escape');
  expect(requests).toHaveLength(0);
  checkIsolation();
});

const picker = (page: Page) => page.getByRole('dialog', { name: 'Choose model or routing' });
const details = (page: Page) => page.getByRole('complementary', { name: 'Routing details' });

async function ensureDetails(page: Page) {
  if (!await details(page).isVisible()) await page.getByRole('button', { name: 'Routing details', exact: true }).click();
  await expect(details(page)).toBeVisible();
}

test('funding labels distinguish Go, credits and direct API access, and stale tariffs stay unavailable', async ({ page, baseURL }) => {
  const { requests, checkIsolation } = await isolatedChat(page, baseURL);
  const go = servingRouteFixture('opencode_go', 'coding');
  go.tariff.billing = 'subscription_allowance';
  const zen = servingRouteFixture('opencode', 'coding');
  zen.tariff.billing = 'prepaid_credits';
  const stale = { ...direct, tariff: { ...direct.tariff, expiresAt: '2000-01-01T00:00:00Z' } };
  const state: ProviderSettingsPayload = {
    providers: [connection('opencode_go', 'OpenCode Go'), connection('opencode', 'OpenCode'),
      connection('commandcode', 'Command Code', false), connection('openai', 'OpenAI')],
    defaultProvider: null, routes: [go, zen, stale],
  };
  await page.route('**/functions/v1/provider-settings*', route => route.fulfill({ json: state }));
  await signInAsMockUser(page, { verifyConfiguredProviders: false });
  await openSettings(page);
  const card = (provider: string) => settings(page).getByRole('group', { name: provider, exact: true });
  await expect(card('OpenAI')).toContainText('Inventory or pricing needs review');
  await expect(card('OpenAI').locator('.provider-route-list')).toHaveCount(0);
  await expect(card('OpenAI')).toContainText('OpenAI API billing is separate from your ChatGPT plan');
  await expect(card('Command Code')).toContainText('The Go allowance cannot pay for API requests');
  await expect(card('Command Code')).toContainText('Separate credits can be charged');
  await expect(card('Command Code')).toContainText('cannot verify your plan or prices');
  await expect(card('Command Code').locator('.provider-route-list')).toHaveCount(0);
  await expect(card('Command Code')).toContainText('Provider API access');
  await expect(card('OpenCode')).toContainText('Zen uses prepaid credits');
  await expect(card('OpenCode Go')).toContainText('subscription allowance for coding');
  await page.keyboard.press('Escape');
  await page.locator('.composer-model-pill').click();
  const options = picker(page).locator('.composer-account-route');
  await expect(options).toHaveCount(2);
  await expect(options.filter({ hasText: go.id })).toContainText('Go allowance · coding only');
  await expect(options.filter({ hasText: zen.id })).toContainText('Zen prepaid credits');
  await expect(options.filter({ hasText: stale.id })).toHaveCount(0);
  expect(requests).toHaveLength(0);
  checkIsolation();
});

test('hidden models stay out of discovery, explicit alias search sends the exact account route and stops on provider quota', async ({ page, baseURL }) => {
  const { requests, checkIsolation } = await isolatedChat(page, baseURL);
  const alias = { ...servingRouteFixture('openai', 'sol-account-2026'), name: 'Reasoning API', canonicalId: 'gpt-6.2-sol' };
  const state: ProviderSettingsPayload = {
    providers: [connection('openai', 'OpenAI'), connection('openrouter', 'OpenRouter')],
    defaultProvider: null, routes: [alias, secondary],
  };
  await page.route('**/functions/v1/provider-settings*', route => route.fulfill({ json: state }));
  await page.route('**/functions/v1/router*', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 402, json: { code: 'provider_quota_exhausted', error: 'budget_exhausted' } });
  });
  await signInAsMockUser(page, { verifyConfiguredProviders: false });
  await openSettings(page);
  const card = settings(page).getByRole('group', { name: 'OpenAI', exact: true });
  await card.getByRole('button', { name: /Model preferences/ }).click();
  const visibility = card.getByRole('checkbox', { name: 'Enable GPT-6.2 Sol' });
  await visibility.uncheck();
  await expect(visibility).not.toBeChecked();
  await page.keyboard.press('Escape');
  const prompt = 'Do not replace this route.';
  await composer(page).fill(prompt);
  await page.locator('.composer-model-pill').click();
  const options = picker(page).locator('.composer-account-route');
  await expect(options).toHaveCount(1);
  await expect(options).toContainText(secondary.id);
  await picker(page).getByRole('searchbox').fill('GPT-6.2 Sol');
  await expect(options).toHaveCount(1);
  await expect(options).toContainText(alias.id);
  await expect(options).toContainText('Canonical ID gpt-6.2-sol');
  await expect(options).toContainText('OpenAI API · billed separately from ChatGPT');
  await options.click();
  await expect(page.locator('.composer-model-pill')).toContainText(alias.name);
  await composer(page).press('Enter');
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]?.modelOverride).toEqual(alias.id);
  await expect(page.getByText(/Provider quota/i).first()).toBeVisible();
  const restore = page.getByRole('button', { name: 'Restore draft' });
  if (await restore.isVisible()) await restore.click();
  await expect(composer(page)).toHaveValue(prompt);
  await expect(page.locator('.composer-model-pill')).toContainText(alias.name);
  expect(requests).toHaveLength(1);
  checkIsolation();
});

test('a provider change reprices a draft and a catalog timeout keeps the dated inventory and selection for retry', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { requests, checkIsolation } = await isolatedChat(page, baseURL);
  const state: ProviderSettingsPayload = {
    providers: [connection('openai', 'OpenAI'), connection('openrouter', 'OpenRouter')],
    defaultProvider: null, routes: [direct, { ...secondary, tariff: { ...secondary.tariff, requestUsd: 0.08 } }],
  };
  let refreshes = 0;
  await page.route('**/functions/v1/provider-settings*', route => {
    const body = route.request().method() === 'POST' ? route.request().postDataJSON() : {};
    if (body.action === 'refresh_inventory' && ++refreshes === 1) return route.abort('timedout');
    return route.fulfill({ json: state });
  });
  await signInAsMockUser(page, { verifyConfiguredProviders: false });
  const prompt = 'Keep this estimate with my selected route.';
  await composer(page).fill(prompt);
  const choose = async (id: string) => {
    await page.locator('.composer-model-pill').click();
    await picker(page).getByRole('option').filter({ hasText: id }).click();
    await ensureDetails(page);
  };
  const cost = details(page).locator('.arctic-route-field').filter({ hasText: 'Estimated cost' });
  await choose(direct.id);
  await expect(cost).toContainText('OpenAI API');
  await expect(cost).toContainText(/About \$0\.00/);
  await details(page).getByRole('button', { name: 'Close routing details' }).click();
  await choose(secondary.id);
  await expect(cost).toContainText('Prepaid credits');
  await expect(cost).toContainText(/About \$0\.08/);
  await details(page).getByRole('button', { name: 'Close routing details' }).click();
  await openSettings(page);
  const card = settings(page).getByRole('group', { name: 'OpenRouter', exact: true });
  await card.getByRole('button', { name: 'Refresh models' }).click();
  await expect(card).toContainText('Could not refresh models');
  await expect(card.locator('time')).toHaveAttribute('datetime', state.providers[1]!.lastSuccessfulRefresh!);
  await expect(card.locator('time')).toContainText('Last successful refresh');
  await card.getByRole('button', { name: 'Refresh models' }).click();
  await expect(card).not.toContainText('Could not refresh models');
  await expect(settings(page).getByRole('alert')).toHaveCount(0);
  expect(refreshes).toBe(2);
  await page.keyboard.press('Escape');
  await expect(composer(page)).toHaveValue(prompt);
  await expect(page.locator('.composer-model-pill')).toContainText(secondary.name);
  await ensureDetails(page);
  await expect(cost).toContainText(/About \$0\.08/);
  expect(requests).toHaveLength(0);
  checkIsolation();
});

test('attaching an image excludes text-only routes in Chat and Compare without silently replacing a manual model', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { requests, checkIsolation } = await isolatedChat(page, baseURL);
  const state: ProviderSettingsPayload = {
    providers: [connection('openai', 'OpenAI'), connection('openrouter', 'OpenRouter')],
    defaultProvider: null, routes: [{ ...direct, supportsImages: false }, secondary],
  };
  await page.route('**/functions/v1/provider-settings*', route => route.fulfill({ json: state }));
  await signInAsMockUser(page, { verifyConfiguredProviders: false });
  await composer(page).fill('Describe the image.');
  await page.locator('.composer-model-pill').click();
  await picker(page).getByRole('option').filter({ hasText: direct.id }).click();
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 20;
    canvas.getContext('2d')!.fillRect(0, 0, 20, 20);
    return canvas.toDataURL().split(',')[1]!;
  });
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'square.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
  });
  await expect(page.locator('.draft-thumbnail')).toBeVisible();
  await composer(page).press('Enter');
  await expect(composer(page)).toHaveValue('Describe the image.');
  await page.locator('.composer-model-pill').click();
  await expect(picker(page)).toContainText('No replacement was selected');
  await expect(picker(page).locator('.composer-account-route')).toHaveCount(1);
  await expect(picker(page).locator('.composer-account-route')).toContainText(secondary.id);
  await page.keyboard.press('Escape');
  await ensureDetails(page);
  await details(page).getByLabel('Workflow').selectOption('compare');
  const options = details(page).getByText('Model options', { exact: true });
  if (!await options.evaluate(el => el.closest('details')!.open)) await options.click();
  for (const name of ['Model A', 'Model B']) {
    const candidates = details(page).getByLabel(name).locator('option:enabled');
    await expect(candidates).toHaveCount(1);
    await expect(candidates.first()).toHaveAttribute('value', secondary.id);
  }
  expect(requests).toHaveLength(0);
  checkIsolation();
});

test('blocked browser storage requires consent, permits a single send and forgets consent on reload', async ({ page, baseURL }) => {
  const { requests, checkIsolation } = await isolatedChat(page, baseURL);
  const failures: string[] = [];
  page.on('pageerror', error => failures.push(error.name));
  // Run after the harness seeds its synthetic session, before the first module.
  // A throwing property getter (e.g. in a restricted WebView) differs from
  // having an available Storage object that rejects writes.
  await page.route(baseURL + '/', async route => {
    const response = await route.fetch();
    const denial = `<script>
      for (const name of ['localStorage', 'sessionStorage']) {
        Object.defineProperty(window, name, {
          configurable: true,
          get() { throw new DOMException('Storage unavailable', 'SecurityError') }
        });
      }
    </script>`;
    await route.fulfill({ response, body: (await response.text()).replace('<head>', '<head>' + denial) });
  });
  const notice = page.locator('.provider-readiness-banner').filter({ hasText: 'Auto Router is paused' });
  await signInAsMockUser(page);
  await expect(notice).toContainText(/browser storage is unavailable/i);
  // Keep the explicit model choice offered by the pause notice available.
  const picker = page.locator('.composer-model-pill');
  await expect(picker).toBeVisible();
  await picker.click();
  await expect(page.locator('.composer-account-route').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(notice).toBeVisible();
  await composer(page).fill('Do not dispatch before consent');
  await composer(page).press('Enter');
  await expect(composer(page)).toHaveValue('Do not dispatch before consent');
  await page.getByRole('button', { name: 'Review providers' }).click();
  await expect(settings(page)).toContainText(/bill for usage/);
  await expect(settings(page)).toContainText(/after reloading/);
  expect(requests).toHaveLength(0);
  await settings(page).getByRole('button', { name: 'Resume Auto Router' }).click();
  await page.keyboard.press('Escape');
  await expect(notice).toHaveCount(0);
  await expect(composer(page)).toHaveValue('Do not dispatch before consent');
  expect(requests).toHaveLength(0);
  await composer(page).press('Enter');
  await expect(page.getByText(/Hello from verified Prismatix/)).toBeVisible();
  expect(requests).toHaveLength(1);
  await signInAsMockUser(page);
  await expect(notice).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(failures).toEqual([]);
  checkIsolation();
});
