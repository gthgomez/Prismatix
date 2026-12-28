// tests/e2e/fixtures/mockAuth.ts
// Deterministic mock fixtures for authenticated Playwright testing without paid API calls.

import { expect, type Page } from '@playwright/test';
import type { ServingRoute } from '../../../supabase/functions/_shared/serving_routes.ts';
import { servingRouteFixture } from '../../helpers/serving-route-fixtures.ts';

export const MOCK_USER = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'engineer@prismatix.test',
  aud: 'authenticated',
  role: 'authenticated',
  created_at: '2026-01-01T00:00:00Z',
  app_metadata: { provider: 'email' },
  user_metadata: { name: 'Lead Engineer' },
};

export const MOCK_SESSION = {
  access_token: 'mock-playwright-token-xyz',
  token_type: 'bearer',
  expires_in: 3600,
  // supabase-js treats missing/expired expires_at as a stale session and clears
  // local auth on reload — keep synthetic sessions valid for journey coverage.
  expires_at: Math.floor(Date.now() / 1000) + 60 * 60,
  refresh_token: 'mock-playwright-refresh',
  user: MOCK_USER,
};

export const MOCK_CHAT_ROUTES = [
  { ...servingRouteFixture('openrouter', 'google/gemini-3.8-flash'), name: 'Gemini 3.8 Flash', canonicalId: 'gemini-3.8-flash', developer: 'Google' },
  { ...servingRouteFixture('openrouter', 'openai/gpt-6-sol'), name: 'GPT-6 Sol', canonicalId: 'gpt-6-sol', developer: 'OpenAI' },
];

export async function selectMockCompareRoutes(page: Page) {
  const toggle = page.getByRole('button', { name: 'Routing details', exact: true });
  if (await toggle.isVisible()) await toggle.click();
  const panel = page.getByRole('complementary', { name: 'Routing details' });
  const summary = panel.getByText('Model options', { exact: true });
  if (!await summary.evaluate((element) => element.closest('details')?.open)) await summary.click();
  await panel.getByLabel('Model A').selectOption(MOCK_CHAT_ROUTES[0]!.id);
  await panel.getByLabel('Model B').selectOption(MOCK_CHAT_ROUTES[1]!.id);
  const close = panel.getByRole('button', { name: 'Close routing details' });
  if (await close.isVisible()) await close.click();
}

export interface MockAppOptions {
  hasProviderKey?: boolean;
  routes?: ServingRoute[];
  authSession?: typeof MOCK_SESSION;
  additionalAuthStorageKeys?: string[];
  conversations?: Array<{ id: string; title: string; last_activity_at: string; project_id?: string | null }>;
  messages?: Array<{
    id: string;
    conversation_id: string;
    role: 'user' | 'assistant';
    content: string;
    created_at: string;
    metadata?: Record<string, unknown>;
  }>;
  projects?: Array<{ id: string; name: string; description: string; instructions: string; archived: boolean; created_at: string }>;
  costLogs?: Array<{
    id: string;
    conversation_id: string;
    model: string;
    provider: string;
    total_cost: number;
    cost_status: string;
    created_at: string;
  }>;
}

export async function setupAuthenticatedMock(page: Page, options: MockAppOptions = {}) {
  const hasKey = options.hasProviderKey ?? true;
  const routes = options.routes ?? MOCK_CHAT_ROUTES;
  const conversations = options.conversations ?? [
    {
      id: 'c1111111-1111-4111-8111-111111111111',
      title: 'Architectural Discussion',
      last_activity_at: new Date(Date.now() - 3600000).toISOString(),
      project_id: null,
    },
    {
      id: 'c2222222-2222-4222-8222-222222222222',
      title: 'Performance Benchmark Analysis',
      last_activity_at: new Date(Date.now() - 7200000).toISOString(),
      project_id: null,
    },
  ];

  const messages = options.messages ?? [
    {
      id: 'm1111111-1111-4111-8111-111111111111',
      conversation_id: 'c1111111-1111-4111-8111-111111111111',
      role: 'user',
      content: 'Explain the difference between Paxos and Raft.',
      created_at: new Date(Date.now() - 3600000).toISOString(),
    },
    {
      id: 'm2222222-2222-4222-8222-222222222222',
      conversation_id: 'c1111111-1111-4111-8111-111111111111',
      role: 'assistant',
      content: 'Paxos and Raft both solve distributed consensus under partial network partitions...',
      created_at: new Date(Date.now() - 3590000).toISOString(),
    },
  ];

  const projects = options.projects ?? [];
  const costLogs = options.costLogs ?? [
    {
      id: 'cost-1',
      conversation_id: 'c1111111-1111-4111-8111-111111111111',
      model: 'gemini-3.8-flash',
      provider: 'google',
      total_cost: 0.00045,
      cost_status: 'settled',
      created_at: new Date().toISOString(),
    },
  ];

  // Inject session into all common Supabase storage keys before page scripts run.
  // Include host-derived local keys so reload keeps the authorized shell without
  // requiring another interactive sign-in.
  await page.addInitScript(({ sessionData, additionalKeys }) => {
    const raw = JSON.stringify(sessionData);
    const seedKeys = [
      'sb-mock-auth-token',
      'supabase.auth.token',
      'sb-test-prismatix-auth-token',
      'sb-127-auth-token',
      'sb-127.0.0.1-auth-token',
      'sb-localhost-auth-token',
      ...additionalKeys,
    ];
    for (const key of seedKeys) {
      window.localStorage.setItem(key, raw);
    }
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) {
        window.localStorage.setItem(key, raw);
      }
    }
  }, { sessionData: options.authSession ?? MOCK_SESSION, additionalKeys: options.additionalAuthStorageKeys ?? [] });

  // Mock Supabase Auth API
  await page.route('**/auth/v1/user*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(MOCK_USER),
    });
  });

  await page.route('**/auth/v1/session*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(MOCK_SESSION),
    });
  });

  await page.route('**/auth/v1/token*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(MOCK_SESSION),
    });
  });

  // Mock Provider Settings Edge Function
  await page.route('**/functions/v1/provider-settings*', async (route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      const postData = req.postDataJSON() as Record<string, unknown> | null;
      if (postData?.action === 'validate_key') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ provider: postData.provider ?? 'openrouter', status: hasKey ? 'enabled' : 'not_configured' }),
        });
      }
      if (postData?.action === 'set_key' || postData?.action === 'set_enabled') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            routes,
            providers: [
              {
                id: 'openrouter',
                label: 'OpenRouter',
                enabled: true,
                hasKey: true,
                keyLast4: '9999',
                offeredByDefault: true,
                defaultProvider: true,
                status: 'enabled',
                inventoryStatus: 'verified',
                lastSuccessfulRefresh: new Date().toISOString(),
                qualifiedModelCount: routes.length,
              },
            ],
            defaultProvider: 'openrouter',
          }),
        });
      }
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        routes: hasKey ? routes : [],
        providers: [
          {
            id: 'openrouter',
            label: 'OpenRouter',
            enabled: hasKey,
            hasKey: hasKey,
            keyLast4: hasKey ? '1234' : null,
            offeredByDefault: true,
            defaultProvider: true,
            status: hasKey ? 'enabled' : 'not_configured',
            inventoryStatus: hasKey ? 'verified' : 'not_configured',
            lastSuccessfulRefresh: hasKey ? new Date().toISOString() : null,
            qualifiedModelCount: hasKey ? routes.length : 0,
          },
        ],
        defaultProvider: 'openrouter',
      }),
    });
  });

  // Mock Conversations REST API
  await page.route('**/rest/v1/conversations*', async (route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      const body = req.postDataJSON() as Record<string, unknown> | null;
      const created = {
        id: String(body?.id || `c-${Date.now()}`),
        title: String(body?.title || 'New Chat'),
        last_activity_at: new Date().toISOString(),
        project_id: body?.project_id ? String(body.project_id) : null,
      };
      conversations.unshift(created);
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify([created]),
      });
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(conversations),
    });
  });

  // Mock Messages REST API
  await page.route('**/rest/v1/messages*', async (route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify([{ id: `msg-${Date.now()}`, created_at: new Date().toISOString() }]),
      });
    }

    const url = new URL(req.url());
    const convId = url.searchParams.get('conversation_id');
    const filtered = convId
      ? messages.filter((m) => m.conversation_id === convId.replace(/^eq\./, ''))
      : messages;
    const order = url.searchParams.get('order');
    const rows = order?.startsWith('created_at.desc')
      ? [...filtered].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
      : filtered;

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(rows),
    });
  });

  // Mock Projects REST API
  await page.route('**/rest/v1/projects*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(projects),
    });
  });

  // Mock Cost Logs REST API
  await page.route('**/rest/v1/cost_logs*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(costLogs),
    });
  });

  // Mock Spend Stats Edge Function
  await page.route('**/functions/v1/spend_stats*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ today: 0, thisWeek: 0, thisMonth: 0, allTime: 0, lastMessageCost: 0, messageCount: 0 }),
    });
  });

  // Mock Prompt Templates REST API (Wave 2)
  await page.route('**/rest/v1/prompt_templates*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        {
          id: 'mock-pt-1',
          user_id: MOCK_USER.id,
          title: 'Code Reviewer',
          description: 'Comprehensive code review',
          template: 'Review the following code for security and performance:\n\n{{code}}',
          variables: ['code'],
          category: 'coding',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ]),
    });
  });

  // Mock User Preferences REST API (Wave 2)
  const initialPreferences = {
    user_id: MOCK_USER.id,
    preferences: {
      routingProfile: 'balanced',
      theme: 'dark',
      webSearchEnabled: false,
    },
    updated_at: '2026-11-15T00:00:00Z',
  };
  // A late write from an old session cannot become a different user's row.
  const savedPreferences = new Map([[initialPreferences.user_id, initialPreferences]]);
  await page.route('**/rest/v1/user_preferences*', async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      const row = request.postDataJSON();
      if (!row?.user_id) return route.fulfill({ status: 400 });
      savedPreferences.set(row.user_id, row);
      return route.fulfill({ status: 201 });
    }
    const filter = new URL(request.url()).searchParams.get('user_id');
    if (!filter?.startsWith('eq.')) return route.fulfill({ status: 400 });
    const row = savedPreferences.get(filter.slice(3));
    return route.fulfill({ json: row ? [row] : [] });
  });

  // Mock Router SSE streaming endpoint
  await page.route('**/functions/v1/router*', async (route) => {
    const postData = route.request().postData() || '';
    const hasCodeRequest = postData.includes('typescript') || postData.includes('function') || postData.includes('code');
    const responseText = hasCodeRequest
      ? 'Here is your TypeScript function:\n\n```typescript:calculateSum.ts\nexport function calculateSum(a: number, b: number): number {\n  return a + b;\n}\n```\n'
      : 'Hello from verified Prismatix test environment!';

    const sseResponse = [
      'event: message\n',
      'data: {"type":"meta","model":"gemini-3.8-flash","cost":{"finalUsd":0.00032}}\n\n',
      'event: message\n',
      `data: ${JSON.stringify({ type: 'content_block_delta', delta: { text: responseText } })}\n\n`,
      'event: message\n',
      'data: [DONE]\n\n',
    ].join('');

    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
      },
      body: sseResponse,
    });
  });

  // Mock Image Generation Edge Function
  await page.route('**/functions/v1/image-generation*', async (route) => {
    const postData = (route.request().postDataJSON() || {}) as Record<string, unknown>;
    const prompt = (postData.prompt as string) || 'generated image';
    const modelId = (postData.modelId as string) || 'flux-1-schnell';
    const isMock = Boolean(postData.mockMode);
    const svgData = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#4ECDC4"/><text x="256" y="256" fill="#fff" text-anchor="middle">${prompt}</text></svg>`;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        imageUrl: `data:image/svg+xml;utf8,${encodeURIComponent(svgData)}`,
        modelId,
        prompt,
        size: '1024x1024',
        costUsd: isMock ? 0 : 0.003,
        costStatus: isMock ? 'unmetered' : 'settled',
        isMock,
        executionId: 'mock-exec-id-1234',
        timestamp: new Date().toISOString(),
      }),
    });
  });
}

export async function signInAsMockUser(page: Page, options: { verifyConfiguredProviders?: boolean } = {}) {
  await page.goto('/');
  const emailInput = page.locator('#email');
  const composer = page.getByRole('textbox', { name: /message prismatix/i });

  // The authenticated shell or the sign-in form can win while client auth is
  // hydrating. Wait for whichever state becomes visible first.
  const initialState = await Promise.race([
    composer.waitFor({ state: 'visible', timeout: 30000 }).then(() => 'shell' as const).catch(() => null),
    emailInput.waitFor({ state: 'visible', timeout: 30000 }).then(() => 'login' as const).catch(() => null),
  ]);

  if (initialState === 'login') {
    await emailInput.waitFor({ state: 'visible', timeout: 10000 });
    await emailInput.fill(MOCK_USER.email);
    await page.locator('#password').fill('ValidPassword123!');
    await page.locator('button[type="submit"]').click();
    await composer.waitFor({ state: 'visible', timeout: 15000 });
  } else if (initialState !== 'shell') {
    throw new Error('Mock sign-in did not reach either the authenticated chat shell or the sign-in form.');
  }

  await expect.poll(async () => (await page.locator('.arctic-route-status').innerText().catch(() => '')).trim())
    .not.toContain('Checking provider setup');

  if (options.verifyConfiguredProviders !== false) {
    const verify = page.getByRole('button', { name: 'Verify provider keys', exact: true }).first();
    if (await verify.isVisible().catch(() => false)) {
      await verify.click();
      await expect(page.locator('.arctic-route-status')).toContainText('Provider verified · route ready');
    }
  }
}

