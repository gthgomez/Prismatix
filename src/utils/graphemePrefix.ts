/// <reference lib="es2022.intl" />

// Preserve UTF-16 length limits without cutting through an emoji or combining mark.
const segmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

export function graphemeBoundary(text: string, offset: number, edge: 'start' | 'end' = 'start'): number {
  if (offset <= 0) return 0;
  if (offset >= text.length) return text.length;
  const boundary = segmenter?.segment(text).containing(offset);
  if (boundary) {
    return edge === 'end' && boundary.index < offset
      ? boundary.index + boundary.segment.length
      : boundary.index;
  }
  // Older engines without Segmenter must still avoid an unmatched surrogate.
  const previous = text.charCodeAt(offset - 1);
  return previous >= 0xD800 && previous <= 0xDBFF
    ? offset + (edge === 'start' ? -1 : 1)
    : offset;
}

export function graphemePrefix(text: string, limit: number): string {
  return text.slice(0, graphemeBoundary(text, limit));
}
