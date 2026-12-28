// Provider payloads are untrusted. Extract response text only, never tool or thinking blocks.
export function record(payload: unknown): Record<string, unknown> | undefined {
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : undefined;
}

function text(value: unknown): string[] {
  return typeof value === 'string' && value ? [value] : [];
}

export function chatDeltas(payload: unknown): string[] {
  const data = record(payload);
  if (data?.error) throw new Error('provider_stream_failed');
  if (!Array.isArray(data?.choices)) return [];
  return data.choices.flatMap((choice) => {
    const content = record(record(choice)?.delta)?.content;
    return Array.isArray(content) ? content.flatMap((part) => text(record(part)?.text)) : text(content);
  });
}

export function responsesDeltas(payload: unknown): string[] {
  const data = record(payload);
  if (data?.type === 'response.incomplete') throw new Error('provider_stream_incomplete');
  if (data?.type === 'error' || data?.type === 'response.failed') throw new Error('provider_stream_failed');
  if (data?.type !== 'response.output_text.delta') return [];
  return text(record(data.delta)?.text ?? data.delta);
}

export function messagesDeltas(payload: unknown): string[] {
  const data = record(payload);
  if (data?.type === 'error') throw new Error('provider_stream_failed');
  if (data?.type !== 'content_block_delta') return [];
  const delta = record(data.delta);
  return !delta?.type || delta.type === 'text_delta' ? text(delta?.text) : [];
}

export function googleDeltas(payload: unknown): string[] {
  const data = record(payload);
  if (data?.error) throw new Error('provider_stream_failed');
  if (!Array.isArray(data?.candidates)) return [];
  return data.candidates.flatMap((candidate) => {
    const parts = record(record(candidate)?.content)?.parts;
    return Array.isArray(parts) ? parts.flatMap((part) => {
      const data = record(part);
      return data?.thought === true ? [] : text(data?.text);
    }) : [];
  });
}
