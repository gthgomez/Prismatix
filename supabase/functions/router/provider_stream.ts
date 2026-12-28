import { record, chatDeltas, responsesDeltas, messagesDeltas, googleDeltas } from './provider_deltas.ts';
import { trustedInferenceEndpoint } from '../_shared/provider_endpoint.ts';
import { createSseParser } from '../_shared/sse_parser.ts';
import { supportsFlashThinking, type ServingRoute } from '../_shared/serving_routes.ts';
import {
  buildAnthropicStreamPayload,
  buildGoogleStreamPayload,
  buildOpenAILegacyStreamPayload,
  buildOpenAIStreamPayload,
  buildResponsesStreamPayload,
  type GeminiFlashThinkingLevel,
} from './provider_payloads.ts';
import { createStubRoutingDebug, type ImageAttachment, type Message, type RouteDecision } from './router_logic.ts';

interface StreamRequest {
  route: ServingRoute;
  apiKey: string;
  messages: Message[];
  images: ImageAttachment[];
  outputCap: number;
  signal: AbortSignal;
  getEnv: (key: string) => string | undefined;
  fetchFn?: typeof fetch;
  sessionId?: string;
  geminiThinkingLevel?: GeminiFlashThinkingLevel;
}

type ExtractDeltas = (payload: unknown) => string[];

function incomplete(): never {
  // A provider error may contain request details. Do not echo it into the stream.
  throw new Error('provider_stream_incomplete');
}

function refused(value: unknown): boolean {
  const item = record(value);
  return item?.type === 'refusal' ||
    (Array.isArray(item?.content) && item.content.some((part) => record(part)?.type === 'refusal'));
}

function validateParts(parts: unknown, google = false): void {
  if (!Array.isArray(parts)) incomplete();
  for (const value of parts) {
    const part = record(value);
    if (!part || (part.text !== undefined && typeof part.text !== 'string')) incomplete();
    if (google) {
      if ((part.thought !== undefined && typeof part.thought !== 'boolean') ||
          part.functionCall != null || part.functionResponse != null) incomplete();
    } else if ((part.type != null && part.type !== 'text' && part.type !== 'output_text') ||
        part.thought || part.refusal) incomplete();
  }
}

function validateSafety(envelope: Record<string, unknown> | undefined): void {
  const ratings = envelope?.safetyRatings;
  if (ratings === undefined) return;
  if (!Array.isArray(ratings)) incomplete();
  for (const rating of ratings) {
    const item = record(rating);
    if (!item || (item.blocked !== undefined && item.blocked !== false)) incomplete();
  }
}

// A text-only turn cannot fulfill a requested tool. Memory tools have their
// own reader and authorization checks. Never present an unanswered call as text.
function validateChatPart(value: unknown): void {
  if (value == null) return;
  const part = record(value);
  if (!part || part.refusal || refused(part) || part.function_call != null) incomplete();
  if (part.tool_calls != null && (!Array.isArray(part.tool_calls) || part.tool_calls.length)) incomplete();
  if (part.content != null && typeof part.content !== 'string') validateParts(part.content);
}

// A transport close alone cannot distinguish a finished answer from a lost
// connection. Apply the same protocol rules to visible and debate answers.
function terminalFrame(protocol: ServingRoute['protocol'], frame: Record<string, unknown>): boolean {
  if (frame.error || frame.type === 'error') throw new Error('provider_stream_failed');
  switch (protocol) {
    case 'responses': {
      if (frame.type === 'response.refusal.delta' || frame.type === 'response.refusal.done' ||
          refused(frame.part) || refused(frame.item)) incomplete();
      if (frame.type === 'response.output_text.delta' &&
          typeof (record(frame.delta)?.text ?? frame.delta) !== 'string') incomplete();
      if (frame.type !== 'response.completed') return false;
      const response = record(frame.response);
      if ((frame.response !== undefined && !response) || response?.error || response?.incomplete_details ||
          (response?.status !== undefined && response.status !== 'completed')) incomplete();
      if (response?.output !== undefined) {
        if (!Array.isArray(response.output)) incomplete();
        for (const value of response.output) {
          const item = record(value);
          if (!item || refused(item) || (item.status !== undefined && item.status !== 'completed')) incomplete();
        }
      }
      return true;
    }
    case 'anthropic_messages': {
      const delta = record(frame.delta);
      if (frame.type === 'content_block_delta' && (!delta ||
          ((!delta.type || delta.type === 'text_delta') && typeof delta.text !== 'string'))) incomplete();
      const reason = delta?.stop_reason;
      if (reason != null && reason !== 'end_turn' && reason !== 'stop_sequence') incomplete();
      return frame.type === 'message_stop';
    }
    case 'chat_completions':
    case 'google_generate_content': {
      const chat = protocol === 'chat_completions';
      const outputs = chat ? frame.choices : frame.candidates;
      if (!chat) {
        const feedback = record(frame.promptFeedback);
        if (frame.promptFeedback != null && !feedback) incomplete();
        if (feedback?.blockReason && feedback.blockReason !== 'BLOCK_REASON_UNSPECIFIED') incomplete();
        validateSafety(feedback);
      }
      // Usage-only frames can follow the model's stop marker.
      if (outputs === undefined) return false;
      if (!Array.isArray(outputs) || outputs.length > 1) incomplete();
      if (!outputs.length) return false;
      const item = record(outputs[0]);
      if (!item || item.error) incomplete();
      if (chat) {
        validateChatPart(item.delta);
        validateChatPart(item.message);
        // Some gateways supply only the original provider's limit reason.
        if (typeof item.native_finish_reason === 'string' &&
            /^(length|max_tokens|content_filter|refusal|safety)$/i.test(item.native_finish_reason)) incomplete();
      } else {
        validateSafety(item);
        if (item.content !== undefined) {
          const content = record(item.content);
          if (!content) incomplete();
          if (content.parts !== undefined) validateParts(content.parts, true);
        }
      }
      const reason = chat ? item.finish_reason : item.finishReason;
      if (reason == null) return false;
      if (reason !== (chat ? 'stop' : 'STOP')) incomplete();
      return true;
    }
  }
}

function answerReader(protocol: ServingRoute['protocol'], extract: ExtractDeltas) {
  let finished = false;
  let hasText = false;
  return {
    extractDeltas(payload: unknown): string[] {
      const frame = record(payload);
      if (!frame) incomplete();
      const terminal = terminalFrame(protocol, frame);
      const parts = extract(frame);
      if (finished && parts.length) incomplete();
      hasText ||= parts.some((part) => part.trim().length > 0);
      finished ||= terminal;
      return parts;
    },
    // Legacy chat-compatible providers may send only [DONE]. Other protocols
    // need their own terminal event even when a gateway appends [DONE].
    isComplete: (doneSeen = false) => hasText && (finished || (protocol === 'chat_completions' && doneSeen)),
  };
}

// A debate draft or review is evidence only after the provider finished it.
// A matching prefix (including a locally clipped one) is not a completion.
export async function readDebateStage(
  upstream: { response: Response; extractDeltas: ExtractDeltas; isComplete?: (doneSeen?: boolean) => boolean },
  protocol: ServingRoute['protocol'],
  signal: AbortSignal,
  maxChars: number,
): Promise<string> {
  const { response } = upstream;
  if (!response.ok || !response.body || signal.aborted) return '';
  const output = upstream.isComplete ? upstream : answerReader(protocol, upstream.extractDeltas);
  const parser = createSseParser();
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  let answer = '';
  let doneSeen = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) return '';
      for (const event of done ? parser.flush() : parser.push(value)) {
        if (event.event === 'error') return '';
        const data = event.data.trim();
        if (!data) continue;
        if (doneSeen) return '';
        if (data === '[DONE]') {
          doneSeen = true;
          continue;
        }
        // Keep the stored text bounded, but observe late failures and the end
        // marker even if the answer exceeds the prompt's character budget.
        for (const part of output.extractDeltas(JSON.parse(data))) {
          // One extra character distinguishes an exact fit from a clipped prefix.
          if (answer.length <= maxChars) answer += part.slice(0, maxChars + 1 - answer.length);
        }
      }
      if (done) break;
    }
    if (!output.isComplete?.(doneSeen) || !answer.trim()) return '';
    if (answer.length <= maxChars) return answer.trim();
    // Avoid splitting a UTF-16 surrogate pair in the persisted participant text.
    let end = maxChars - 1;
    const last = answer.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end--;
    return answer.slice(0, end) + '…';
  } catch {
    return '';
  } finally {
    signal.removeEventListener('abort', cancel);
    // The separate usage reader must remain free to settle this attempt.
    cancel();
  }
}

export function openRouterPriceControls(route: ServingRoute) {
  return {
    allow_fallbacks: false,
    require_parameters: true,
    max_price: {
      prompt: route.tariff.inputPerMillion,
      completion: route.tariff.outputPerMillion,
      request: route.tariff.requestUsd ?? 0,
      image: 0,
    },
  };
}

// Give Command Code a stable, provider-specific opaque UUID for one conversation.
// The server has already authorized ownership of the conversation. Never send
// its database ID, or scope a chat to a user-wide or process-wide session.
async function commandCodeSession(conversationId?: string): Promise<string> {
  if (!conversationId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(conversationId)) {
    throw new Error('commandcode_session_required');
  }
  const material = new TextEncoder().encode(`prismatix:commandcode:conversation:v1:${conversationId.toLowerCase()}`);
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', material), 0, 16);
  // RFC 9562 UUIDv8, with a custom digest-based payload.
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

/** Translates one exact route into one credential-bearing request. */
export async function dispatchServingRoute(request: StreamRequest) {
  const { route, apiKey, messages, images, outputCap, signal } = request;
  const endpoint = trustedInferenceEndpoint(route, request.getEnv);
  const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'text/event-stream' });
  if (route.provider === 'anthropic') headers.set('x-api-key', apiKey);
  else if (route.provider === 'google') headers.set('x-goog-api-key', apiKey);
  else headers.set('Authorization', `Bearer ${apiKey}`);
  if (route.protocol === 'anthropic_messages') headers.set('anthropic-version', '2023-06-01');
  if (route.provider === 'openrouter') headers.set('X-Title', 'Prismatix');
  if (route.provider === 'commandcode' && route.protocol === 'chat_completions') {
    if (endpoint !== 'https://api.commandcode.ai/provider/v1/chat/completions') {
      throw new Error('commandcode_session_destination');
    }
    signal.throwIfAborted();
    headers.set('CommandCode-Session-Id', await commandCodeSession(request.sessionId));
    signal.throwIfAborted();
  }
  if (route.provider === 'opencode' || route.provider === 'opencode_go') {
    headers.set('User-Agent', 'Prismatix/1.0');
    if (request.sessionId) headers.set('x-opencode-session', request.sessionId);
  }

  const decision: RouteDecision = {
    provider: route.provider, model: route.upstreamId, modelTier: route.canonicalId, budgetCap: outputCap,
    complexityScore: 0, rationaleTag: 'provider-dispatch', routingDebug: createStubRoutingDebug(0, 'provider-dispatch'),
  };
  let body: Record<string, unknown>;
  let extractDeltas: (payload: unknown) => string[];
  switch (route.protocol) {
    case 'responses':
      body = buildResponsesStreamPayload(decision, messages, images);
      extractDeltas = responsesDeltas;
      break;
    case 'anthropic_messages':
      body = buildAnthropicStreamPayload(decision, messages, images);
      extractDeltas = messagesDeltas;
      break;
    case 'google_generate_content':
      body = buildGoogleStreamPayload(decision, messages, images, false, request.geminiThinkingLevel ?? 'high');
      if (supportsFlashThinking(route) && request.geminiThinkingLevel) {
        // Gemini 2.5 uses a token budget, while newer families use thinking levels.
        const thinkingBudget = request.geminiThinkingLevel === 'low' ? 0 : Math.min(1024, Math.floor(outputCap / 2));
        body.generationConfig = { maxOutputTokens: outputCap, thinkingConfig: { thinkingBudget } };
      }
      extractDeltas = googleDeltas;
      break;
    case 'chat_completions': {
      const includeUsage = ['openai', 'openrouter', 'commandcode'].includes(route.provider);
      body = route.provider === 'openai'
        ? buildOpenAIStreamPayload(decision, messages, images, includeUsage)
        : buildOpenAILegacyStreamPayload(decision, messages, images, includeUsage);
      if (route.provider === 'openrouter') body.provider = openRouterPriceControls(route);
      extractDeltas = chatDeltas;
      break;
    }
  }
  const response = await (request.fetchFn ?? fetch)(endpoint, {
    method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error',
  });
  return { response, effectiveModelId: route.upstreamId, ...answerReader(route.protocol, extractDeltas) };
}
