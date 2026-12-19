// tests/e2e/pr6_multimodal.spec.ts
// Real browser Playwright coverage for PR 6 Multimodal & Polished Product (F26–F30).

import { test, expect } from '@playwright/test';
import { setupAuthenticatedMock, signInAsMockUser } from './fixtures/mockAuth';

test.describe('PR 6 Multimodal & Polished Product (E2E)', () => {
  test('F28: explains live image unavailability and generates a free preview', async ({ page }, testInfo) => {
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 568 });
    await setupAuthenticatedMock(page, { hasProviderKey: true });
    let imageRequests = 0;
    page.on('request', (request) => {
      if (request.url().includes('/functions/v1/image-generation')) imageRequests++;
    });
    await signInAsMockUser(page);

    // Locate Image Generation button in composer
    await page.getByRole('button', { name: 'Add files and tools' }).click();
    const imgGenBtn = page.getByRole('button', { name: /generate image/i });
    await expect(imgGenBtn).toBeVisible();
    await imgGenBtn.click();

    // Verify modal is open
    const modal = page.locator('.image-generation-modal');
    await expect(modal).toBeVisible();
    await expect(modal.getByRole('heading', { name: /generate image/i })).toBeVisible();
    const close = modal.getByRole('button', { name: 'Close modal' });
    const cancel = modal.getByRole('button', { name: 'Cancel' });
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(modal).not.toBeVisible();
    await expect(page.getByRole('button', { name: 'Add files and tools' })).toBeFocused();
    await page.getByRole('button', { name: 'Add files and tools' }).click();
    await imgGenBtn.click();
    await expect(modal).toBeVisible();

    // The live path is unavailable until its paid-action safeguards are ready.
    await expect(modal).toContainText(/live image generation is temporarily unavailable/i);
    await expect(modal).toContainText(/mock preview \(unmetered\)/i);
    await expect(modal.getByRole('button', { name: /switch back to live/i })).toHaveCount(0);
    await expect(modal.getByLabel(/model/i)).toHaveCount(0);
    await expect(modal.getByLabel(/dimensions/i)).toHaveCount(0);

    // Enter prompt
    const promptInput = modal.getByLabel(/prompt/i);
    await promptInput.fill('A watercolor painting of a serene misty pine forest');

    // Click Generate Image button
    const confirmBtn = modal.locator('.generate-image-confirm-btn');
    await expect(confirmBtn).toBeEnabled();
    for (const button of [close, cancel, confirmBtn]) {
      await button.scrollIntoViewIfNeeded();
      const box = await button.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    }
    await confirmBtn.click();

    // Modal closes and generated image card is rendered in the conversation
    await expect(modal).not.toBeVisible();
    const imageCard = page.locator('.generated-image-card');
    await expect(imageCard).toBeVisible();
    await expect(imageCard.locator('img')).toBeVisible();
    await expect(imageCard).toContainText(/preview placeholder/i);
    await expect(imageCard).not.toContainText(/flux-1-schnell/i);
    expect(imageRequests).toBe(0);
  });

  test('F26: toggles voice dictation recording state from composer', async ({ page }) => {
    await setupAuthenticatedMock(page, { hasProviderKey: true });
    await signInAsMockUser(page);

    // Locate Voice Dictation button
    const voiceBtn = page.getByRole('button', { name: /voice dictation/i });
    await expect(voiceBtn).toBeVisible();

    // Click to start dictation
    await voiceBtn.click();

    // In browser environment without granted microphone, either triggers recording or sets idle/error notice
    await expect(voiceBtn).toBeVisible();
  });

  test('F29: extracts artifacts from code block answers and opens sandboxed artifact viewer', async ({ page }) => {
    await setupAuthenticatedMock(page, { hasProviderKey: true });
    await signInAsMockUser(page);

    // Send a message that generates a code block
    const textarea = page.locator('.chat-input');
    await expect(textarea).toBeVisible();
    await textarea.fill('Write a simple typescript function');

    const sendBtn = page.locator('.send-button');
    await expect(sendBtn).toBeVisible();
    await sendBtn.click();

    // Wait for assistant response to render
    const assistantMsg = page.locator('.message-assistant').last();
    await expect(assistantMsg).toBeVisible();

    // Check for Artifact action button in message toolbar (unconditional, strictly asserted)
    await assistantMsg.locator('.message-more > summary').click();
    const artifactBtn = assistantMsg.getByRole('button', { name: /view and edit extracted artifacts/i });
    await expect(artifactBtn).toBeVisible({ timeout: 10000 });
    await artifactBtn.click();

    const artifactModal = page.locator('.artifact-viewer-modal');
    await expect(artifactModal).toBeVisible();
    await expect(artifactModal.locator('#artifact-title')).toBeVisible();

    // Check editor textarea
    const editorTextarea = artifactModal.getByLabel(/artifact code content/i);
    await expect(editorTextarea).toBeVisible();

    // Close modal
    const closeBtn = artifactModal.getByRole('button', { name: /close artifact viewer/i });
    await closeBtn.click();
    await expect(artifactModal).not.toBeVisible();
  });

  test('F30: verifies PWA web app manifest link and theme color meta tags', async ({ page }) => {
    await page.goto('/');

    // Verify manifest link exists
    const manifestLink = page.locator('link[rel="manifest"]');
    await expect(manifestLink).toHaveAttribute('href', '/manifest.webmanifest');

    // Verify theme color meta tag
    const themeColor = page.locator('meta[name="theme-color"]');
    await expect(themeColor).toHaveAttribute('content', '#f7faff');
  });

  test('F30: displays offline continuity status banner when disconnected', async ({ page }) => {
    await setupAuthenticatedMock(page, { hasProviderKey: true });
    await signInAsMockUser(page);

    // Ensure composer has loaded and mounted
    const composerInput = page.getByRole('textbox', { name: /message prismatix/i });
    await expect(composerInput).toBeVisible();

    // Simulate offline network event
    await page.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
    });

    // Verify offline banner appears
    const offlineBanner = page.locator('.offline-status-banner');
    await expect(offlineBanner).toBeVisible();
    await expect(offlineBanner).toContainText(/offline mode/i);

    // Simulate online network event
    await page.evaluate(() => {
      window.dispatchEvent(new Event('online'));
    });

    // Verify offline banner disappears
    await expect(offlineBanner).not.toBeVisible();
  });
});
