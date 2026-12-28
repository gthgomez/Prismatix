import { test, expect, type Locator } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { PROVIDER_PLUGIN_ORDER, PROVIDER_PLUGINS } from '../../supabase/functions/_shared/provider_registry';
import { MOCK_USER, MOCK_CHAT_ROUTES, selectMockCompareRoutes, setupAuthenticatedMock, signInAsMockUser } from './fixtures/mockAuth';
import { servingRouteFixture } from '../helpers/serving-route-fixtures';

type RequestRecord = {
  query: string;
  mode?: string;
  debateProfile?: string;
  modelOverride?: string;
  routingProfile?: string;
};

async function openRoutingTools(panel: Locator) {
  const modelOptions = panel.locator('.arctic-routing-card > details').filter({ hasText: 'Model options' });
  await modelOptions.locator(':scope > summary').click();
  const routingTools = modelOptions.locator('details.arctic-route-nested');
  await routingTools.locator(':scope > summary').click();
}

async function expectModelOptionReceivesPointer(page: import('@playwright/test').Page, option: Locator) {
  await expect(option).toBeVisible();
  const modelName = (await option.locator('.composer-model-name').textContent())?.trim() ?? 'unknown model';
  const geometry = await option.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      viewport: { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight },
      receivesPointer: hit === element || element.contains(hit),
      hit: hit instanceof HTMLElement ? `${hit.tagName.toLowerCase()}.${hit.className}` : hit?.nodeName,
    };
  });
  console.log(`Model option pointer geometry ${modelName}: ${JSON.stringify(geometry)}`);
  expect(geometry.rect.left).toBeGreaterThanOrEqual(0);
  expect(geometry.rect.top).toBeGreaterThanOrEqual(0);
  expect(geometry.rect.right).toBeLessThanOrEqual(geometry.viewport.width);
  expect(geometry.rect.bottom).toBeLessThanOrEqual(geometry.viewport.height);
  expect(geometry.receivesPointer, `model option center must hit the real option before scrolling: ${JSON.stringify(geometry)}`).toBe(true);
  return { x: (geometry.rect.left + geometry.rect.right) / 2, y: (geometry.rect.top + geometry.rect.bottom) / 2 };
}

test('New Chat reference composition at 1672x941', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1672, height: 941 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setupAuthenticatedMock(page, {
    hasProviderKey: true,
    conversations: [
      { id: 'visual-app-architecture', title: 'App architecture', last_activity_at: '2026-11-15T10:00:00.000Z', project_id: null },
      { id: 'visual-research-summary', title: 'Research summary', last_activity_at: '2026-11-14T10:00:00.000Z', project_id: null },
      { id: 'visual-code-review', title: 'Code review', last_activity_at: '2026-11-13T10:00:00.000Z', project_id: null },
    ],
    messages: [],
  });
  await signInAsMockUser(page);
  await expect(page.getByRole('group', { name: 'Chat workflow' }).getByRole('button', { name: 'Chat', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.arctic-routing-panel')).toBeHidden();
  await page.getByRole('button', { name: 'Routing details', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Routing details' })).toBeVisible();
  await page.locator('.arctic-routing-panel').getByRole('button', { name: 'Close routing details' }).click();
  await expect(page.locator('.conversation-sidebar')).toBeHidden();
  await page.getByRole('button', { name: 'Toggle conversations sidebar' }).click();
  await expect(page.getByRole('button', { name: '+ New Chat' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^App architecture/ })).toBeVisible();
  await page.getByRole('button', { name: 'Close sidebar' }).click();
  const unnamedIconActions = await page.locator('button').evaluateAll((buttons) => buttons.filter((button) => {
    const style = window.getComputedStyle(button);
    const visible = style.display !== 'none' && style.visibility !== 'hidden' && button.getClientRects().length > 0;
    return visible && !button.getAttribute('aria-label') && !button.getAttribute('title') && !button.textContent?.trim();
  }).map((button) => button.outerHTML.slice(0, 180)));
  expect(unnamedIconActions, 'visible icon-only actions need an accessible name').toEqual([]);
  const evidenceDir = process.env.UI_BENCHMARK_EVIDENCE_DIR ?? testInfo.outputPath();
  await mkdir(evidenceDir, { recursive: true });
  await page.screenshot({ path: `${evidenceDir}/arctic-new-chat-1672x941.png`, fullPage: true });
  const fileChooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Analyze a file/ }).click();
  const fileChooser = await fileChooserPromise;
  expect(fileChooser.isMultiple()).toBe(true);
  await fileChooser.setFiles([]);
  await expect(page.getByRole('button', { name: /Analyze a file/ })).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'Message Prismatix' })).toHaveValue('Analyze the attached file and summarize its key points.');
  await expect(page.locator('.messages-list .message')).toHaveCount(0);
});

test('New Chat keeps Chat, Compare and Debate dispatches isolated', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1672, height: 941 });
  await page.addInitScript(() => localStorage.setItem('prismatix_comparison_mode', 'true'));
  await setupAuthenticatedMock(page, { hasProviderKey: true, conversations: [], messages: [] });
  let validationRequests = 0;
  await page.route('**/functions/v1/provider-settings*', async (route) => {
    const body = route.request().method() === 'POST' ? route.request().postDataJSON() as Record<string, unknown> : {};
    if (body.action === 'validate_key') validationRequests++;
    await route.fallback();
  });

  const routerRequests: RequestRecord[] = [];
  let execution = 0;
  await page.route('**/functions/v1/router*', async (route) => {
    const body = route.request().postDataJSON() as RequestRecord;
    routerRequests.push(body);
    execution += 1;
    const events = [
      { type: 'meta', model: body.modelOverride || 'gemini-3.8-flash', cost: { finalUsd: 0.00032 } },
      { type: 'content_block_delta', delta: { text: `Mock reply ${execution}` } },
      { type: 'receipt', executionId: `mock-arctic-${execution}`, status: 'completed', settlement: { state: 'settled', committedUsd: 0.00032, pendingCalls: 0 }, calls: [{ stage: 'baseline', participant: 'openrouter', attemptNumber: 1, servedModel: body.modelOverride || 'gemini-3.8-flash', costStatus: 'settled', totalCost: 0.00032 }] },
    ];
    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'X-Router-Model': body.modelOverride || 'gemini-3.8-flash',
        'X-Provider': 'openrouter',
        'X-Prismatix-Execution-Id': `mock-arctic-${execution}`,
        'X-Cost-Estimate-USD': '0.00032',
      },
      body: events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n',
    });
  });

  await signInAsMockUser(page);
  expect(validationRequests).toBe(0); // saved metadata is not validation; router authorizes sends
  const validationRequestsBeforeReload = validationRequests;
  const modeControls = page.getByRole('group', { name: 'Chat workflow' });
  await expect(modeControls.getByRole('button', { name: 'Chat', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await modeControls.getByRole('button', { name: 'Compare', exact: true }).click();
  await page.reload();
  // Saved-key metadata after reload is unknown, so let the router authorize each send.
  await expect(page.locator('.arctic-route-status')).toContainText('Key saved · not checked this session');
  await expect(page.getByRole('button', { name: 'Verify provider keys', exact: true })).toHaveCount(0);
  await expect(page.locator('.provider-setup-state')).toHaveCount(0);
  expect(validationRequests).toBe(validationRequestsBeforeReload);
  await expect(page.getByRole('heading', { name: 'What can I help you with?' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Chat workflow' }).getByRole('button', { name: 'Compare' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.arctic-routing-panel')).toBeHidden();
  await page.getByRole('button', { name: 'Routing details', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Routing details' })).toBeVisible();
  await expect(page.getByText('Two selected models')).toBeVisible();

  const evidenceDir = process.env.UI_BENCHMARK_EVIDENCE_DIR ?? testInfo.outputPath();
  await mkdir(evidenceDir, { recursive: true });
  await page.screenshot({ path: `${evidenceDir}/restored-compare-state-1672x941.png`, fullPage: true });

  await page.locator('.arctic-routing-panel').getByRole('button', { name: 'Close routing details' }).click();
  const workflow = page.getByRole('group', { name: 'Chat workflow' });
  const composer = page.getByRole('textbox', { name: 'Message Prismatix' });
  const sendPrompt = async (prompt: string, isCompare = false) => {
    await composer.fill(prompt);
    const routingDetails = page.locator('.arctic-routing-panel');
    await page.getByRole('button', { name: 'Routing details', exact: true }).click();
    await expect(routingDetails).toBeVisible();
    await expect(routingDetails).toContainText(isCompare ? 'combined for both models' : 'before sending');
    await routingDetails.getByRole('button', { name: 'Close routing details' }).click();
    await composer.press('Enter');
  };

  // Debate deliberately replaces the legacy Compare preference.
  await workflow.getByRole('button', { name: 'Debate' }).click();
  await expect(workflow.getByRole('button', { name: 'Debate' })).toHaveAttribute('aria-pressed', 'true');
  await sendPrompt('Debate fixture prompt');
  await expect(page.getByText('Mock reply 1')).toBeVisible();
  await expect(page.locator('.arctic-route-status')).toContainText('Key saved · not checked this session');
  expect(validationRequests).toBe(validationRequestsBeforeReload);
  expect(routerRequests).toHaveLength(1);
  expect(routerRequests[0]).toMatchObject({ query: 'Debate fixture prompt', mode: 'debate', debateProfile: 'general' });

  await page.getByRole('button', { name: /New Chat/i }).click();
  await workflow.getByRole('button', { name: 'Compare' }).click();
  await expect(workflow.getByRole('button', { name: 'Compare' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Debate profile')).toHaveValue('off');
  await selectMockCompareRoutes(page);
  await sendPrompt('Compare fixture prompt', true);
  await expect(page.getByText('Mock reply 2')).toBeVisible();
  await expect(page.getByText('Mock reply 3')).toBeVisible();
  expect(routerRequests).toHaveLength(3);
  expect(routerRequests.slice(1).map((request) => request.query)).toEqual(['Compare fixture prompt', 'Compare fixture prompt']);
  expect(routerRequests.slice(1).map((request) => request.modelOverride)).toEqual(MOCK_CHAT_ROUTES.map((route) => route.id));
  expect(routerRequests.slice(1).every((request) => !request.mode || request.mode === 'off')).toBe(true);
  expect(routerRequests.slice(1).every((request) => request.routingProfile === 'balanced')).toBe(true);

  await page.getByRole('button', { name: /New Chat/i }).click();
  await workflow.getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(workflow.getByRole('button', { name: 'Chat', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Debate profile')).toHaveValue('off');
  await sendPrompt('Chat fixture prompt');
  await expect(page.getByText('Mock reply 4')).toBeVisible();
  expect(routerRequests).toHaveLength(4);
  expect(routerRequests[3]).toMatchObject({ query: 'Chat fixture prompt', mode: 'off', debateProfile: 'off' });
  expect(routerRequests[3]?.modelOverride).toBeUndefined();
  expect(routerRequests[3]?.routingProfile).toBe('balanced');
});

test('New Chat Stop cancels one mocked stream without a second dispatch', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupAuthenticatedMock(page, { hasProviderKey: true, conversations: [], messages: [] });
  const requests: RequestRecord[] = [];
  await page.route('**/functions/v1/router*', async (route) => {
    requests.push(route.request().postDataJSON() as RequestRecord);
    await new Promise((resolve) => setTimeout(resolve, 10000));
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: [DONE]\n\n' });
  });
  await signInAsMockUser(page);
  const composer = page.getByRole('textbox', { name: 'Message Prismatix' });
  await composer.fill('Cancel this synthetic stream');
  await composer.press('Enter');
  await expect.poll(() => requests.length).toBe(1);
  await page.getByRole('button', { name: 'Stop generating' }).click();
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await expect(page.getByText('Generation cancelled')).toBeVisible();
  expect(requests).toHaveLength(1);
});

test('compact header measurements follow New Chat, first send, saved history and model picker remounts', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setupAuthenticatedMock(page, { hasProviderKey: true, conversations: [], messages: [] });
  let execution = 0;
  await page.route('**/functions/v1/router*', async (route) => {
    execution += 1;
    const body = route.request().postDataJSON() as RequestRecord;
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'text/event-stream', 'X-Router-Model': 'gemini-3.8-flash', 'X-Provider': 'mock', 'X-Prismatix-Execution-Id': `header-remount-${execution}` },
      body: [
        { type: 'meta', model: 'gemini-3.8-flash', cost: { finalUsd: 0.0001 } },
        { type: 'content_block_delta', delta: { text: `Reply to ${body.query}` } },
        { type: 'receipt', executionId: `header-remount-${execution}`, status: 'completed' },
      ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n',
    });
  });
  await signInAsMockUser(page);

  const expectHeaderMeasurement = async () => {
    await expect.poll(async () => page.locator('.chat-header').evaluate((header) => {
      const box = header.getBoundingClientRect();
      const root = getComputedStyle(document.documentElement);
      return root.getPropertyValue('--prismatix-chat-header-h').trim() === `${Math.ceil(box.height)}px`
        && root.getPropertyValue('--prismatix-model-dropdown-top').trim() === `${Math.ceil(box.bottom) + 6}px`;
    })).toBe(true);
  };

  await expectHeaderMeasurement();
  const newChatPicker = page.locator('.composer-model-pill');
  await newChatPicker.click();
  await expect(page.locator('.composer-model-popover')).toBeVisible();
  await expectHeaderMeasurement();
  await page.keyboard.press('Escape');

  await page.getByRole('textbox', { name: 'Message Prismatix' }).fill('Header measurement fixture');
  await page.getByRole('textbox', { name: 'Message Prismatix' }).press('Enter');
  await expect(page.getByText('Reply to Header measurement fixture')).toBeVisible();
  await expect(page.locator('.arctic-workbench')).toHaveClass(/arctic-new-chat/);
  await expectHeaderMeasurement();
  await page.locator('.composer-model-pill').click();
  await expect(page.locator('.composer-model-popover')).toBeVisible();
  await expectHeaderMeasurement();
  const savedPickerTop = await page.locator('.composer-model-popover').evaluate((menu) => menu.getBoundingClientRect().top);
  const savedHeaderBottom = await page.locator('.chat-header').evaluate((header) => header.getBoundingClientRect().bottom);
  expect(savedPickerTop).toBeGreaterThan(savedHeaderBottom);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Toggle conversations sidebar' }).click();
  await page.getByRole('button', { name: '+ New Chat' }).click();
  await expect(page.locator('.arctic-workbench')).toHaveClass(/arctic-new-chat/);
  await expectHeaderMeasurement();
  await page.locator('.composer-model-pill').click();
  await expect(page.locator('.composer-model-popover')).toBeVisible();
  await expectHeaderMeasurement();
  expect(execution).toBe(1);
});

test('saved-chat model picker stays hittable outside the compact scrolling header rail', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1160, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setupAuthenticatedMock(page, { hasProviderKey: true });
  await signInAsMockUser(page);
  await page.getByRole('button', { name: 'Toggle conversations sidebar' }).click();
  await page.getByRole('button', { name: /^Architectural Discussion/ }).click();
  await expect(page.locator('.arctic-workbench')).toHaveClass(/arctic-has-history/);
  await expect(page.locator('.conversation-sidebar')).toBeHidden();

  const compactChatWidth = await page.locator('.chat-container').evaluate((element) => element.getBoundingClientRect().width);
  console.log(`Saved-chat width with past chats collapsed at 1160px: ${compactChatWidth}px`);
  const evidenceDir = process.env.UI_BENCHMARK_EVIDENCE_DIR ?? testInfo.outputPath();
  await mkdir(evidenceDir, { recursive: true });
  const compactPicker = page.locator('.composer-model-pill');
  await compactPicker.click();
  await page.screenshot({ path: `${evidenceDir}/model-picker-1160x800-before-pointer.png`, animations: 'disabled' });
  const compactMenuAnchor = await page.locator('.composer-model-popover').evaluate((menu) => {
    const trigger = document.querySelector('.composer-model-pill')!.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    return { position: getComputedStyle(menu).position, bottomDelta: Math.abs(menuRect.bottom - (trigger.top - 8)) };
  });
  expect(compactMenuAnchor.position).toBe('fixed');
  expect(compactMenuAnchor.bottomDelta).toBeLessThanOrEqual(1);
  const compactOption = page.locator('.composer-account-route').first();
  const compactModelName = (await compactOption.locator('.composer-model-name').textContent())?.trim() ?? 'unknown model';
  const compactHit = await expectModelOptionReceivesPointer(page, compactOption);
  // Use the previously measured center directly. Locator.click would auto-scroll
  // the hidden part of this clipped option and mask the regression.
  await page.mouse.click(compactHit.x, compactHit.y);
  const compactModelPicker = page.locator('.composer-model-pill');
  await expect(compactModelPicker).toContainText(compactModelName);
  await expect(page.locator('.composer-model-popover')).toBeHidden();
  await page.screenshot({ path: `${evidenceDir}/model-picker-1160x800-selected.png`, animations: 'disabled' });

  // The normal wide popover keeps both pointer geometry and keyboard selection.
  await page.setViewportSize({ width: 1440, height: 900 });
  const widePicker = page.locator('.composer-model-pill');
  await widePicker.click();
  await page.screenshot({ path: `${evidenceDir}/model-picker-1440x900-open.png`, animations: 'disabled' });
  const wideOption = page.locator('.composer-account-route[aria-selected=false]').first();
  const wideModelName = (await wideOption.locator('.composer-model-name').textContent())?.trim() ?? 'unknown model';
  await expectModelOptionReceivesPointer(page, wideOption);
  await wideOption.focus();
  await page.keyboard.press('Enter');
  const selectedWidePicker = page.locator('.composer-model-pill');
  await expect(selectedWidePicker).toContainText(wideModelName);
  await expect(page.locator('.composer-model-popover')).toBeHidden();

  // Mobile retains its fixed sheet and Escape returns focus to the opener.
  await page.setViewportSize({ width: 390, height: 844 });
  await selectedWidePicker.click();
  const mobileMenu = page.locator('.composer-model-popover');
  await expect(mobileMenu).toBeVisible();
  const mobileMenuGeometry = await mobileMenu.evaluate((menu) => ({
    position: getComputedStyle(menu).position,
    top: menu.getBoundingClientRect().top,
    headerBottom: document.querySelector('.chat-header')!.getBoundingClientRect().bottom,
  }));
  expect(mobileMenuGeometry.position).toBe('fixed');
  expect(mobileMenuGeometry.top).toBeGreaterThan(mobileMenuGeometry.headerBottom);
  await page.screenshot({ path: `${evidenceDir}/model-picker-390x844-open.png`, animations: 'disabled' });
  const mobileOption = page.locator('.composer-account-route[aria-selected=false]').first();
  const mobileModelName = (await mobileOption.locator('.composer-model-name').textContent())?.trim() ?? 'unknown model';
  await mobileOption.focus();
  await page.keyboard.press('Enter');
  const mobilePicker = page.locator('.composer-model-pill');
  await expect(mobilePicker).toContainText(mobileModelName);
  await mobilePicker.click();
  await expect(mobileMenu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(mobileMenu).toBeHidden();
  await expect(mobilePicker).toBeFocused();
  await page.screenshot({ path: `${evidenceDir}/model-picker-390x844-dismissed.png`, animations: 'disabled' });
});

test('New Chat keeps shortcuts and composer tools reachable as the workspace narrows', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setupAuthenticatedMock(page, { hasProviderKey: true, conversations: [], messages: [] });
  await signInAsMockUser(page);
  const cards = page.locator('.empty-state-capabilities');
  await expect(cards).toBeVisible();
  for (const [width, height] of [[1440, 900], [1280, 800], [667, 375], [375, 812], [320, 844]] as const) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const bottom = Math.min(rect('.chat-messages').bottom, rect('.chat-input-container').top);
      return rect('.empty-state-capabilities').bottom <= bottom + 1;
    }), `starter cards at ${width}px`).toBe(true);
    // The shell measures the new viewport height in its resize handler.
    const covered = () => page.locator('.capability-card, .composer-tool-btn:visible, .composer-model-pill').evaluateAll((buttons) =>
      buttons.filter((button) => {
        const box = button.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return !button.contains(hit);
      }).map((button) => button.getAttribute('aria-label') ?? button.textContent),
    );
    await expect.poll(covered, `unreachable controls at ${width}px`).toEqual([]);
    if (width <= 375) {
      const header = await page.locator('.chat-header').boundingBox();
      expect(header!.height).toBeLessThan(80);
    }
  }
  const composer = page.getByRole('textbox', { name: 'Message Prismatix' });
  const starter = cards.getByRole('button', { name: /Build an app/ });
  await composer.fill('Keep my notes');
  await starter.click();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(/^Keep my notes\n\nHelp me plan an app/);
  const draft = await composer.inputValue();
  await starter.click();
  await expect(composer).toHaveValue(draft);
  await expect(page.locator('.messages-list .message')).toHaveCount(0);
});

test.describe('landscape touch controls', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('keeps shortcuts clear of the search toolbar after rotation', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setupAuthenticatedMock(page, { hasProviderKey: true, conversations: [], messages: [] });
    await signInAsMockUser(page);
    const cards = page.locator('.empty-state-capabilities');
    const tools = page.getByRole('button', { name: 'Add files and tools' });
    await expect(cards).toBeVisible();
    for (const [width, height] of [[667, 375], [640, 360]] as const) {
      await page.setViewportSize({ width, height });
      await expect(cards).toBeInViewport({ ratio: 1 });
      await expect(tools).toBeInViewport({ ratio: 1 });
      expect((await tools.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await tools.tap();
      const search = page.getByRole('group', { name: 'Composer tools' }).getByRole('button', { name: 'Search web' });
      await search.tap({ trial: true });
      expect((await search.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await page.getByRole('button', { name: 'Close tools' }).tap();
      for (const shortcut of await cards.getByRole('button').all()) {
        await shortcut.tap({ trial: true });
      }
    }

    // At 320px high, scrolling should expose a full row of tappable shortcuts.
    await page.setViewportSize({ width: 568, height: 320 });
    await expect(page.getByRole('group', { name: 'Chat workflow' })).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.composer-model-pill')).toBeInViewport({ ratio: 1 });
    await cards.scrollIntoViewIfNeeded();
    await expect(cards).toBeInViewport({ ratio: 1 });
    await cards.getByRole('button', { name: /Build an app/ }).tap();
    await expect(page.getByRole('textbox', { name: 'Message Prismatix' })).toHaveValue(/^Help me plan an app/);
  });
});

test('phone model picker keeps search, provider filters and keyboard selection reachable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await setupAuthenticatedMock(page, { hasProviderKey: true, conversations: [], messages: [] });
  await signInAsMockUser(page);
  await expect(page.locator('.arctic-provider-unknown-status')).toBeVisible();
  await expect(page.locator('.capability-card')).toHaveCount(4);
  const trigger = page.locator('.composer-model-pill');
  const dialog = page.getByRole('dialog', { name: 'Choose model or routing' });
  await trigger.click();
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((el) => el.matches(':modal') && el.scrollWidth <= el.clientWidth)).toBe(true);
  const filter = dialog.getByRole('button', { name: 'All', exact: true });
  await expect(filter).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => (await filter.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await dialog.getByRole('searchbox').fill('missing route');
  await expect(dialog.getByRole('status')).toBeVisible();
  await dialog.getByRole('button', { name: 'Clear search' }).click();
  await expect(dialog.getByRole('searchbox')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByRole('option').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await dialog.getByRole('button', { name: 'Close model picker' }).click();
  await expect(trigger).toBeFocused();
});

test('provider controls keep readable labels on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await setupAuthenticatedMock(page, { hasProviderKey: true });
  await signInAsMockUser(page);
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.locator('.user-dropdown').getByRole('button', { name: 'Provider plug-ins', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Provider plug-ins' });
  const actions = dialog.locator('.provider-key-row').first().getByRole('button');
  await expect(actions).toHaveCount(4);
  for (const width of [375, 320, 540, 768, 1024]) {
    await page.setViewportSize({ width, height: 812 });
    await expect.poll(() => actions.evaluateAll((buttons) => buttons.every((button) => {
      const text = document.createRange();
      text.selectNodeContents(button);
      return text.getClientRects().length === 1 && button.scrollWidth <= button.clientWidth + 1 &&
        button.getBoundingClientRect().height >= 44;
    })), `provider action layout at ${width}px`).toBe(true);
  }
  await expect(dialog.getByRole('list', { name: 'OpenRouter account models' })).toBeVisible();
  const close = dialog.getByRole('button', { name: 'Close provider plug-ins' });
  const preferences = dialog.getByRole('button', { name: /Model preferences/ }).first();
  await close.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(preferences).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await preferences.click();
  await expect(dialog.getByRole('region', { name: 'OpenRouter catalog preferences' })).toBeVisible();
  await close.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.locator('.provider-models-list :focus')).toHaveCount(1);
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
});

test('a long account model fits at 320px and preserves the draft through a manual choice and reset', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const route = servingRouteFixture('openrouter', 'developer/research-reasoning-0123456789-abcdefghijklmnopqrstuvwxyz');
  route.name = 'Research and reasoning with a very long model name';
  await setupAuthenticatedMock(page, { hasProviderKey: true, routes: [route] });
  await signInAsMockUser(page);
  const composer = page.getByRole('textbox', { name: 'Message Prismatix' });
  await composer.fill('Keep this draft');
  const trigger = page.locator('.composer-model-pill');
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Choose model or routing' });
  await dialog.getByRole('searchbox').fill('vision');
  const option = dialog.getByRole('option', { name: /Research and reasoning/ });
  await expect(option).toContainText(route.id);
  await expect(option).toContainText('$2 input · $10 output per 1M tokens');
  const details = option.locator('.composer-model-name, .composer-model-desc, .composer-model-rate');
  await expect(details).toHaveCount(3);
  expect(await details.evaluateAll((parts) => parts.every((part) =>
    part.scrollWidth <= part.clientWidth + 1 && part.scrollHeight <= part.clientHeight + 1))).toBe(true);
  await option.click();
  await expect(trigger).toContainText(route.name);
  await trigger.click();
  await expect(dialog.getByRole('option', { name: /Research and reasoning/ })).toHaveAttribute('aria-selected', 'true');
  await dialog.getByRole('option', { name: /Prismatix Smart Router/ }).click();
  await expect(trigger).toContainText('Auto Router');
  await expect(composer).toHaveValue('Keep this draft');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('model picker scrolls long provider filters without triggering shortcuts in a saved chat', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await setupAuthenticatedMock(page, { hasProviderKey: true });
  await page.route('**/functions/v1/provider-settings*', async (route) => {
    const ids = PROVIDER_PLUGIN_ORDER.filter((id) => id !== 'brave' && PROVIDER_PLUGINS[id].keyKind === 'byok').slice(-6);
    await route.fulfill({ json: {
      routes: MOCK_CHAT_ROUTES,
      providers: ids.map((id) => ({
        id, label: id, enabled: true, hasKey: true, status: 'enabled', inventoryStatus: 'verified', lastSuccessfulRefresh: new Date().toISOString(),
        keyLast4: '1234', offeredByDefault: false, defaultProvider: id === 'openrouter',
      })),
      defaultProvider: 'openrouter',
    } });
  });
  await signInAsMockUser(page);
  await page.getByRole('button', { name: 'Toggle conversations sidebar' }).click();
  await page.getByRole('button', { name: /^Architectural Discussion/ }).click();
  const transcript = page.locator('.messages-list .message').first();
  await expect(transcript).toBeVisible();
  await page.setViewportSize({ width: 320, height: 844 });
  await page.locator('.composer-model-pill').click();
  const dialog = page.getByRole('dialog', { name: 'Choose model or routing' });
  const filters = dialog.getByRole('group', { name: 'Filter by provider' });
  await expect(filters.getByRole('button')).toHaveCount(7);
  expect(await filters.evaluate((bar) => bar.scrollWidth > bar.clientWidth &&
    Array.from(bar.children).every((tab) => tab.scrollWidth <= tab.clientWidth))).toBe(true);
  await filters.getByRole('button').last().click();
  await page.keyboard.press('Control+Shift+f');
  await page.keyboard.press('Control+Shift+o');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Search conversation history' })).toHaveCount(0);
  await expect(transcript).toBeVisible();
});

test('compact-height New Chat keeps the welcome heading intact and starter cards scroll-reachable', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await setupAuthenticatedMock(page, { hasProviderKey: true, conversations: [], messages: [] });
  await signInAsMockUser(page);
  const heading = page.getByRole('heading', { name: 'What can I help you with?' });
  const cards = page.locator('.empty-state-capabilities');
  const viewport = page.locator('.chat-messages');
  await expect(heading).toBeVisible();
  const initial = await page.evaluate(() => {
    const heading = document.querySelector('.empty-state h2')!.getBoundingClientRect();
    const messages = document.querySelector('.chat-messages')!.getBoundingClientRect();
    const composer = document.querySelector('.chat-input-container')!.getBoundingClientRect();
    return { headingTop: heading.top, headingBottom: heading.bottom, messagesBottom: messages.bottom, composerTop: composer.top };
  });
  expect(initial.headingBottom).toBeLessThanOrEqual(initial.messagesBottom + 1);
  expect(initial.headingBottom).toBeLessThanOrEqual(initial.composerTop + 1);
  await cards.scrollIntoViewIfNeeded();
  await expect(cards).toBeInViewport();
  await expect(cards.getByText('Analyze a file', { exact: true })).toBeVisible();
  await expect(cards).toBeInViewport({ ratio: 1 });
  const evidenceDir = process.env.UI_BENCHMARK_EVIDENCE_DIR ?? testInfo.outputPath();
  await mkdir(evidenceDir, { recursive: true });
  await page.screenshot({ path: `${evidenceDir}/${testInfo.project.name}-compact-1024x600-cards-reachable.png` });
  await viewport.evaluate((node) => { node.scrollTop = 0; });
  await expect(heading).toBeInViewport();

  await page.setViewportSize({ width: 320, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await cards.scrollIntoViewIfNeeded();
  await expect(cards).toBeInViewport();
  await page.screenshot({ path: `${evidenceDir}/${testInfo.project.name}-mobile-320x844-cards-reachable.png` });
  const buildApp = cards.getByRole('button', { name: /Build an app/ });
  await expect(buildApp).toBeVisible();
  await buildApp.click();
  await expect(page.getByRole('textbox', { name: 'Message Prismatix' })).toHaveValue('Help me plan an app. Ask about the idea, users, and platform before suggesting an implementation.');
  await expect(page.locator('.messages-list .message')).toHaveCount(0);
});

test('New Chat keeps local profile, web search and spend cap edits over late server preferences', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupAuthenticatedMock(page, { hasProviderKey: true, conversations: [], messages: [] });
  let releasePreferences!: () => void;
  const preferenceGate = new Promise<void>((resolve) => { releasePreferences = resolve; });
  let preferenceReadStarted = false;
  let preferenceReadReturned = false;
  await page.route('**/rest/v1/user_preferences*', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    preferenceReadStarted = true;
    await preferenceGate;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        user_id: '11111111-1111-4111-8111-111111111111',
        preferences: { routingProfile: 'economy', webSearchEnabled: false, maxSpendCap: 0.01 },
        updated_at: new Date().toISOString(),
      }),
    });
    preferenceReadReturned = true;
  });
  await signInAsMockUser(page);
  await expect.poll(() => preferenceReadStarted).toBe(true);

  const routingPanel = page.locator('.arctic-routing-panel');
  await page.getByRole('button', { name: 'Routing details', exact: true }).click();
  await openRoutingTools(routingPanel);
  const profile = routingPanel.locator('#arctic-routing-profile');
  const cap = routingPanel.locator('#arctic-spend-cap');
  const webSearch = routingPanel.getByLabel('Search web (BYOK)');
  await profile.selectOption('capability');
  await cap.selectOption('0.05');
  await webSearch.check();

  releasePreferences();
  await expect.poll(() => preferenceReadReturned).toBe(true);
  await page.waitForTimeout(100);
  await expect(profile).toHaveValue('capability');
  await expect(cap).toHaveValue('0.05');
  await expect(webSearch).toBeChecked();
});

for (const viewport of [
  { name: 'compact', width: 1024, height: 600 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  test(`${viewport.name} Routing details stays reachable in a saved conversation and returns focus on close`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await setupAuthenticatedMock(page, { hasProviderKey: true });
    await signInAsMockUser(page);
    await page.getByRole('button', { name: 'Toggle conversations sidebar' }).click();
    await page.getByRole('button', { name: /^Architectural Discussion/ }).click();
    await expect(page.locator('.arctic-workbench')).toHaveClass(/arctic-new-chat/);

    const toggle = page.getByRole('button', { name: 'Routing details' });
    await expect(toggle).toBeVisible();
    await toggle.click();
    const panel = page.locator('.arctic-routing-panel');
    await expect(panel).toBeVisible();
    const evidenceDir = process.env.UI_BENCHMARK_EVIDENCE_DIR ?? testInfo.outputPath();
    await mkdir(evidenceDir, { recursive: true });
    await page.screenshot({ path: `${evidenceDir}/${testInfo.project.name}-history-routing-open-${viewport.width}x${viewport.height}.png`, fullPage: true });
    await panel.getByRole('button', { name: 'Close routing details' }).click();
    await expect(panel).toBeHidden();
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });
}

test('desktop New Chat can restore the past-chats sidebar when hidden by preference', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupAuthenticatedMock(page, { hasProviderKey: true, conversations: [], messages: [] });
  await page.addInitScript(() => localStorage.setItem('prismatix.sidebar.chatsHidden', '1'));
  await signInAsMockUser(page);

  const showChats = page.getByRole('button', { name: 'Toggle conversations sidebar' });
  await expect(showChats).toBeVisible();
  await showChats.click();
  await expect(page.locator('.conversation-sidebar')).toBeVisible();
  await expect(page.getByRole('button', { name: '+ New Chat' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(showChats).toBeFocused();
  await page.keyboard.press('Control+Shift+s');
  await expect(page.locator('.conversation-sidebar')).toBeVisible();
  await expect(showChats).toHaveAttribute('aria-expanded', 'true');
});

test('saved-chat Routing details stays open when widening and closes on request', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await setupAuthenticatedMock(page, { hasProviderKey: true });
  await signInAsMockUser(page);
  await page.getByRole('button', { name: 'Toggle conversations sidebar' }).click();
  await page.getByRole('button', { name: /^Architectural Discussion/ }).click();
  const toggle = page.getByRole('button', { name: 'Routing details' });
  await toggle.click();
  await expect(page.locator('.arctic-routing-panel')).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator('.arctic-routing-panel')).toBeVisible();
  await page.locator('.arctic-routing-panel').getByRole('button', { name: 'Close routing details' }).click();
  await expect(page.locator('.arctic-routing-panel')).toBeHidden();
  await expect(page.locator('.arctic-routing-toggle')).toHaveAttribute('aria-expanded', 'false');

  await page.setViewportSize({ width: 1024, height: 600 });
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(page.locator('.arctic-routing-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
});

test('Arctic spend cap keeps $0.10 selected and persisted after controlled rerenders', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('prismatix_max_spend_cap', '0.01'));
  await setupAuthenticatedMock(page, { hasProviderKey: true, conversations: [], messages: [] });
  await signInAsMockUser(page);

  const routingPanel = page.locator('.arctic-routing-panel');
  await page.getByRole('button', { name: 'Routing details', exact: true }).click();
  await openRoutingTools(routingPanel);
  const cap = routingPanel.locator('#arctic-spend-cap');
  await expect(cap).toHaveValue('none');
  await cap.selectOption('0.10');
  await expect(cap).toHaveValue('0.10');
  const savedCap = () => page.evaluate((userId) => {
    const raw = localStorage.getItem(`prismatix_synced_user_preferences_${userId}`);
    return raw ? JSON.parse(raw).maxSpendCap : null;
  }, MOCK_USER.id);
  await expect.poll(savedCap).toBe(0.1);
  await routingPanel.locator('#arctic-routing-profile').selectOption('economy');
  await expect(cap).toHaveValue('0.10');
  await expect.poll(savedCap).toBe(0.1);
  await page.reload();
  await page.getByRole('button', { name: 'Routing details', exact: true }).click();
  await openRoutingTools(routingPanel);
  await expect(cap).toHaveValue('0.10');
});

for (const viewport of [
  { name: 'desktop-1440x900', width: 1440, height: 900 },
  { name: 'compact-1024x600', width: 1024, height: 600 },
  { name: 'mobile-390x844', width: 390, height: 844 },
  { name: 'mobile-320x844', width: 320, height: 844 },
]) {
  test(`New Chat layout fits ${viewport.name}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await setupAuthenticatedMock(page, { hasProviderKey: true, conversations: [], messages: [] });
    await signInAsMockUser(page);
    await expect(page.getByRole('group', { name: 'Chat workflow' })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow, `${viewport.name} should not overflow horizontally`).toBe(false);
    const evidenceDir = process.env.UI_BENCHMARK_EVIDENCE_DIR ?? testInfo.outputPath();
    await mkdir(evidenceDir, { recursive: true });
    await page.screenshot({ path: `${evidenceDir}/${testInfo.project.name}-${viewport.name}-${viewport.width}x${viewport.height}.png`, fullPage: true });
    if (viewport.width <= 1200) {
      await expect(page.getByRole('button', { name: 'Compare', exact: true })).toHaveCount(1);
      if (viewport.width <= 768) {
        await expect(page.locator('#routing-profile-select')).toBeHidden();
        await expect(page.locator('#spend-cap-select')).toBeHidden();
        await page.getByRole('button', { name: 'Add files and tools' }).click();
        const chooser = page.getByRole('group', { name: 'Composer tools' });
        await expect(chooser.getByRole('button', { name: /Search web/ })).toBeVisible();
        await expect(chooser.getByRole('button', { name: /Research/ })).toBeVisible();
        await page.keyboard.press('Escape');
      }
      const toggle = page.getByRole('button', { name: 'Routing details' });
      await toggle.click();
      await expect(page.locator('.arctic-routing-panel')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(toggle).toBeFocused();
    }
    if (viewport.width <= 768) {
      const composerBox = await page.locator('.chat-input-container').boundingBox();
      expect(composerBox).not.toBeNull();
      expect(composerBox!.y + composerBox!.height).toBeLessThanOrEqual(viewport.height + 1);
    }
  });
}

test('Arctic tokens persist from sign-in through saved chat, settings, and reload', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.goto('/');
  const auth = page.locator('.auth-card');
  await expect(auth).toBeVisible();
  await expect(auth.locator('img')).toHaveAttribute('src', '/prismatix-arctic-mark.svg');
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme', 'light');
  const colorToken = (name: string) => root.evaluate((el, token) => getComputedStyle(el).getPropertyValue(token).trim(), name);
  const lightSurface = await colorToken('--color-surface');
  await expect(auth).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(auth.locator('.auth-divider')).toHaveCSS('color', 'rgb(86, 102, 125)');
  await page.screenshot({ path: testInfo.outputPath('sign-in-light.png') });
  await page.goto('/reset-password');
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('recovery-light.png') });

  await setupAuthenticatedMock(page);
  await signInAsMockUser(page);
  expect(await colorToken('--color-surface')).toBe(lightSurface);
  const account = page.getByRole('button', { name: 'Account menu' });
  await account.click();
  const themeToggle = page.getByRole('button', { name: 'Dark theme' });
  await themeToggle.press('Enter');
  await expect(themeToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#03070b');
  const darkSurface = await colorToken('--color-surface');
  expect(darkSurface).not.toBe(lightSurface);
  await account.click();

  await page.getByRole('button', { name: 'Toggle conversations sidebar' }).click();
  const chat = page.locator('.conversation-item-button').first();
  await chat.click();
  await expect(chat).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('.messages-list .message')).toHaveText([
    /Explain the difference between Paxos and Raft/,
    /Paxos and Raft both solve distributed consensus/,
  ]);
  expect(await colorToken('--color-surface')).toBe(darkSurface);
  await page.screenshot({ path: testInfo.outputPath('saved-chat-dark.png') });
  await page.reload();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await account.click();
  await page.locator('.user-dropdown').getByRole('button', { name: 'Provider plug-ins', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Provider plug-ins' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS('background-color', 'rgb(20, 33, 43)');
  await expect(dialog.locator('.provider-models-toggle').first()).toContainText(/visible.*in catalog/);
  await page.screenshot({ path: testInfo.outputPath('providers-dark.png') });
  await page.keyboard.press('Escape');
  await expect(account).toBeFocused();

  await page.emulateMedia({ forcedColors: 'active' });
  await account.focus();
  await expect(account).toBeFocused();
});
