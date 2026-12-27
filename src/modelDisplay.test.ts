import { describe, expect, it } from 'vitest';
import { assistantModelPillDisplay, reportedModelName } from './modelDisplay';

describe('assistantModelPillDisplay', () => {
  it('uses catalog shortName when model is in catalog', () => {
    const r = assistantModelPillDisplay({
      model: 'sonnet-4.6',
      modelId: 'claude-sonnet-4-6',
    });
    expect(r.label).toBe('Sonnet 4.6');
    expect(r.title).toContain('Claude Sonnet 4.6');
    expect(r.title).toContain('claude-sonnet-4-6');
  });

  it('returns empty when no model', () => {
    expect(assistantModelPillDisplay({})).toEqual({ label: '', title: '' });
  });
});

describe('reported model display independent of catalog pricing', () => {
  const route = {
    id: 'openai:gpt-5.4-mini', provider: 'openai', upstreamId: 'gpt-5.4-mini',
    canonicalId: 'gpt-5.4-mini', name: 'GPT-5.4 Mini',
  } as const;

  it('uses the live account display name and keeps the original server ID', () => {
    const msg = { provider: 'openai', reportedModel: route.upstreamId } as const;
    const pill = assistantModelPillDisplay(msg, reportedModelName(msg, [route]));
    expect(pill.label).toBe('GPT-5.4 Mini');
    expect(pill.title).toContain('gpt-5.4-mini');
    expect(pill.title).toContain('No local catalog price');
  });

  it('retains OpenAI history and version suffixes after disconnect', () => {
    expect(reportedModelName({ provider: 'openai', modelId: 'gpt-5.4-mini-2026-03-17' }, []))
      .toBe('GPT-5.4 Mini-2026-03-17');
  });

  it('never borrows a name from another provider or infers a model from a missing ID', () => {
    const other = { provider: 'openrouter', reportedModel: route.upstreamId } as const;
    expect(reportedModelName(other, [route])).toBeUndefined();
    expect(assistantModelPillDisplay(other).label).toBe('Unrecognized model: gpt-5.4-mini');
    expect(reportedModelName({ provider: 'openai' }, [route])).toBeUndefined();
  });
});
