import { describe, expect, it } from 'vitest';
import { graphemePrefix } from './graphemePrefix';

describe('graphemePrefix', () => {
  it.each(['👩🏽‍💻', 'e\u0301', '🇬🇧', '🏳️‍🌈'])('preserves complete %s clusters on either side of a cutoff', cluster => {
    const text = 'a' + cluster + 'b';
    expect(graphemePrefix(text, 2)).toBe('a');
    expect(graphemePrefix(text, cluster.length + 1)).toBe('a' + cluster);
    expect(graphemePrefix(text, text.length)).toBe(text);
  });
});
