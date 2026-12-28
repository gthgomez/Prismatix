import type { Page } from '@playwright/test';

/** WCAG sRGB contrast for a text sample over solid or translucent CSS colors. */
export function sampleTextContrast(page: Page, selectors: string[]) {
  return page.evaluate((selectors) => {
    type Color = [number, number, number, number];
    const parse = (value: string): Color => {
      const channels = value.match(/[\d.]+/g)?.map(Number) ?? [];
      return [channels[0] ?? 0, channels[1] ?? 0, channels[2] ?? 0, channels[3] ?? 1];
    };
    const over = (front: Color, back: Color): Color => {
      const alpha = front[3] + back[3] * (1 - front[3]);
      if (!alpha) return [0, 0, 0, 0];
      return [0, 1, 2].map((i) => (front[i]! * front[3] + back[i]! * back[3] * (1 - front[3])) / alpha).concat(alpha) as Color;
    };
    const luminance = (color: Color) => {
      const [r, g, b] = color.slice(0, 3).map((value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    return selectors.map((selector) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) throw new Error(`Missing contrast sample: ${selector}`);
      let background: Color = [0, 0, 0, 0];
      for (let current: HTMLElement | null = element; current; current = current.parentElement) {
        background = over(background, parse(getComputedStyle(current).backgroundColor));
      }
      background = over(background, [255, 255, 255, 1]);
      const foreground = over(parse(getComputedStyle(element).color), background);
      const a = luminance(foreground);
      const b = luminance(background);
      return { selector, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
    });
  }, selectors);
}
