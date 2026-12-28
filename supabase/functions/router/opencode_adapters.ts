// opencode_adapters.ts
// Protocol-specific adapters for OpenCode Zen/Console models with multimodal support and AbortSignal propagation.

import { record, chatDeltas, responsesDeltas, messagesDeltas, googleDeltas } from './provider_deltas.ts';
import type { ModelConfig } from './models_hub.ts';

export interface UpstreamStreamResult {
  response: Response;
  extractDeltas: (payload: unknown) => string[];
}

export interface AdapterMessage {
  role: string;
  content: string;
}

export interface AdapterImage {
  data: string;
  mediaType: string;
}

// Older gateways may supply untyped Responses envelopes or a Messages text
// delta in a message_delta event. Keep these compatibility shapes local.
function openCodeResponses(payload: unknown): string[] {
  const data = record(payload);
  if (!data || data.type !== undefined) return responsesDeltas(payload);
  const output = record(record(data.response)?.output_text);
  const itemText = record(record(data.output_item)?.text);
  const value = [record(data.delta)?.text, output?.delta, itemText?.delta, data.delta, data.text]
    .find((part): part is string => typeof part === 'string' && part.length > 0);
  if (value) return [value];
  if (!Array.isArray(data.output_items)) return [];
  return data.output_items.flatMap((item) => {
    const delta = record(record(item)?.text)?.delta;
    return typeof delta === 'string' && delta ? [delta] : [];
  });
}

function openCodeMessages(payload: unknown): string[] {
  const data = record(payload);
  return data?.type === 'message_delta'
    ? messagesDeltas({ type: 'content_block_delta', delta: data.delta })
    : messagesDeltas(payload);
}

export async function dispatchOpenCodeStream(params: {
  config: ModelConfig;
  messages: AdapterMessage[];
  images?: AdapterImage[];
  openCodeApiKey: string;
  openCodeBaseUrl?: string;
  sessionId?: string;
  signal?: AbortSignal;
  maxTokens?: number;
  temperature?: number;
}): Promise<UpstreamStreamResult> {
  const {
    config,
    messages,
    images = [],
    openCodeApiKey,
    openCodeBaseUrl = 'https://opencode.ai/zen/v1',
    sessionId,
    signal,
    maxTokens = config.budgetCap,
    temperature = 0.7,
  } = params;

  const clientHeaders = {
    'User-Agent': 'Prismatix/1.0',
    ...(sessionId ? { 'x-opencode-session': sessionId } : {}),
  };

  switch (config.protocol) {
    case 'openai-chat': {
      // OpenAI-compatible Chat Completions protocol with multimodal image support
      const formattedMessages = messages.map((m, idx) => {
        const isLastUser = m.role === 'user' && idx === messages.length - 1;
        if (isLastUser && images.length > 0) {
          return {
            role: m.role,
            content: [
              { type: 'text', text: m.content },
              ...images.map((img) => ({
                type: 'image_url',
                image_url: { url: `data:${img.mediaType};base64,${img.data}` },
              })),
            ],
          };
        }
        return { role: m.role, content: m.content };
      });

      const body = {
        model: config.modelId,
        messages: formattedMessages,
        stream: true,
        max_tokens: maxTokens,
        temperature,
      };

      const response = await fetch(`${openCodeBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          ...clientHeaders,
          'Authorization': `Bearer ${openCodeApiKey}`,
          'Content-Type': 'application/json',
          'Accept': 'text/event-stream',
        },
        body: JSON.stringify(body),
        signal,
      });

      return {
        response,
        extractDeltas: chatDeltas,
      };
    }

    case 'openai-responses': {
      // OpenAI Responses protocol with structured role hierarchy and multimodal image support
      const inputPayload = messages.map((m, idx) => {
        const isLastUser = m.role === 'user' && idx === messages.length - 1;
        if (isLastUser && images.length > 0) {
          return {
            role: m.role,
            content: [
              { type: 'input_text', text: m.content },
              ...images.map((img) => ({
                type: 'input_image',
                image_url: `data:${img.mediaType};base64,${img.data}`,
              })),
            ],
          };
        }
        return {
          role: m.role,
          content: m.content,
        };
      });

      const body = {
        model: config.modelId,
        input: inputPayload,
        stream: true,
        max_output_tokens: maxTokens,
        // GPT reasoning defaults reject sampling parameters. Grok supports them.
        ...(config.family === 'openai' ? {} : { temperature }),
      };

      const response = await fetch(`${openCodeBaseUrl}/responses`, {
        method: 'POST',
        headers: {
          ...clientHeaders,
          'Authorization': `Bearer ${openCodeApiKey}`,
          'Content-Type': 'application/json',
          'Accept': 'text/event-stream',
        },
        body: JSON.stringify(body),
        signal,
      });

      return {
        response,
        extractDeltas: openCodeResponses,
      };
    }

    case 'anthropic-messages': {
      // Anthropic Messages protocol via OpenCode with multimodal image block support
      const systemMsg = messages.find((m) => m.role === 'system')?.content;
      const nonSystemMessages = messages
        .filter((m) => m.role !== 'system')
        .map((m, idx, arr) => {
          const isLastUser = m.role === 'user' && idx === arr.length - 1;
          if (isLastUser && images.length > 0) {
            return {
              role: 'user',
              content: [
                ...images.map((img) => ({
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: img.mediaType,
                    data: img.data,
                  },
                })),
                { type: 'text', text: m.content },
              ],
            };
          }
          return {
            role: m.role === 'assistant' ? 'assistant' : 'user',
            content: m.content,
          };
        });

      const body = {
        ...(systemMsg ? { system: systemMsg } : {}),
        model: config.modelId,
        messages: nonSystemMessages,
        max_tokens: maxTokens,
        stream: true,
        // Claude 5.5 removed sampling controls; compatible Messages models keep them.
        ...(/^claude-.*-5-5$/.test(config.modelId) ? {} : { temperature }),
      };

      const response = await fetch(`${openCodeBaseUrl}/messages`, {
        method: 'POST',
        headers: {
          ...clientHeaders,
          'x-api-key': openCodeApiKey,
          'Authorization': `Bearer ${openCodeApiKey}`,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json',
          'Accept': 'text/event-stream',
        },
        body: JSON.stringify(body),
        signal,
      });

      return {
        response,
        extractDeltas: openCodeMessages,
      };
    }

    case 'gemini': {
      // Gemini streaming via specialized endpoint or proxy with multimodal inline_data support
      const formattedContents = messages.map((m, idx) => {
        const isLastUser = m.role === 'user' && idx === messages.length - 1;
        const parts: ({ text: string } | { inline_data: { mime_type: string; data: string } })[] = [{ text: m.content }];
        if (isLastUser && images.length > 0) {
          for (const img of images) {
            parts.push({
              inline_data: {
                mime_type: img.mediaType,
                data: img.data,
              },
            });
          }
        }
        return {
          role: m.role === 'assistant' ? 'model' : 'user',
          parts,
        };
      });

      const body = {
        contents: formattedContents,
        generationConfig: {
          maxOutputTokens: maxTokens,
          temperature,
        },
      };

      const response = await fetch(
        `${openCodeBaseUrl}/models/${encodeURIComponent(config.modelId)}:streamGenerateContent?alt=sse`,
        {
          method: 'POST',
          headers: {
            ...clientHeaders,
            'Authorization': `Bearer ${openCodeApiKey}`,
            'Content-Type': 'application/json',
            'Accept': 'text/event-stream',
          },
          body: JSON.stringify(body),
          signal,
        },
      );

      return {
        response,
        extractDeltas: googleDeltas,
      };
    }
  }
}
