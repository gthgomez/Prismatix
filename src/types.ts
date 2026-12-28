// src/types.ts

export type AnthropicModel = 'opus-4.6' | 'sonnet-4.6' | 'haiku-4.5';

export type OpenCodeModel =
  | 'deepseek-v4-flash'
  | 'deepseek-v4-flash-free'
  | 'deepseek-v4-pro'
  | 'deepseek-v4-1-flash'
  | 'gpt-6-sol'
  | 'gpt-6-astra'
  | 'gpt-6.1-sol'
  | 'gpt-6-luna'
  | 'gpt-5.6-luna'
  | 'gpt-5.6-terra'
  | 'gpt-5.6-sol'
  | 'claude-sonnet-5'
  | 'claude-sonnet-5-5'
  | 'claude-opus-5'
  | 'claude-opus-5-5'
  | 'claude-haiku-4-5'
  | 'claude-haiku-5-5'
  | 'gemini-3.8-flash'
  | 'gemini-3.7-flash'
  | 'grok-4.6'
  | 'grok-4.7'
  | 'mimo-v2.5-free'
  | 'glm-5.3-flash'
  | 'qwen-3.8-flash'
  | 'mimo-2.6-flash';

// Exact inventory IDs, independent of the historical OpenCode alias list.
export type DiscoveredModel =
  | 'gpt-6.3-astra'
  | 'gpt-6.2-sol'
  | 'gpt-6.1-terra'
  | 'claude-fable-5-2'
  | 'gemini-4-carbon'
  | 'gemini-4-neon'
  | 'gemini-4-hydrogen';

export type RouterModel =
  | DiscoveredModel
  | OpenCodeModel
  | AnthropicModel
  | 'gemini-3-flash'
  | 'gemini-2.5-flash'
  | 'gemini-3.1-pro';

export type RouterProvider = import('../supabase/functions/_shared/provider_registry').ProviderId | 'other';

export type ProviderKeyStatus =
  | 'not_configured'
  | 'enabled'
  | 'disabled'
  | 'invalid_revoked'
  | 'restricted'
  | 'unavailable'
  | 'unknown';

/** Per-provider plug-in state resolved for the signed-in user. */
export interface ProviderState {
  id: import('../supabase/functions/_shared/provider_registry').ProviderId;
  label: string;
  enabled: boolean;
  userEnabled?: boolean;
  hasKey: boolean;
  keyLast4: string | null;
  offeredByDefault: boolean;
  defaultProvider: boolean;
  status?: ProviderKeyStatus;
  statusMessage?: string;
  inventoryStatus?: import('../supabase/functions/_shared/serving_routes.ts').InventoryStatus | 'not_configured';
  lastSuccessfulRefresh?: string | null;
  availableModelCount?: number;
  qualifiedModelCount?: number;
}

export interface ProviderSettingsPayload {
  providers: ProviderState[];
  defaultProvider: import('../supabase/functions/_shared/provider_registry').ProviderId | null;
  routes: import('../supabase/functions/_shared/serving_routes.ts').ServingRoute[];
}

export type RouteRole =
  | 'economy'
  | 'fast'
  | 'balanced'
  | 'strong'
  | 'max'
  | 'vision_fast'
  | 'vision_strong'
  | 'code_review'
  | 'cheap_critic';

export type RouteGateway = 'opencode' | 'openrouter' | 'direct_fallback';
export type RouteSelection = 'auto' | 'override';

export type CostStatus = 'settled' | 'estimated' | 'pending' | 'unknown' | 'unmetered';

/**
 * Client mirror of the router's explainable route contract (X-Route-Decision).
 * Answers: which role/model/gateway was chosen, why, whether a fallback was
 * used, and whether the price basis is known. Contains no secrets.
 */
export interface RouteExplanation {
  selection: RouteSelection;
  role?: RouteRole;
  modelTier: RouterModel;
  gateway?: RouteGateway;
  reason: string;
  fallbackUsed?: boolean;
  attemptedModels?: string[];
  priceKnown?: boolean;
}

export type GeminiFlashThinkingLevel = 'low' | 'high';
export type DebateProfile = 'general' | 'code' | 'video_ui' | 'off';
export type DebateRole =
  | 'proposer'
  | 'contrarian'
  | 'critic'
  | 'implementer'
  | 'skeptic'
  | 'reviewer'
  | 'alternative architect'
  | (string & Record<never, never>);

export interface DebateParticipant {
  model: RouterModel;
  role: DebateRole;
  response: string;
  keyPoints?: string[];
}
export type AttachmentKind = 'image' | 'text' | 'video';
export type VideoAssetStatus =
  | 'pending_upload'
  | 'uploaded'
  | 'processing'
  | 'ready'
  | 'failed'
  | 'expired';

export type RoutingProfile = 'economy' | 'balanced' | 'capability';

export interface MessageCost {
  estimatedUsd?: number;
  finalUsd?: number;
  status?: CostStatus;
  pricingVersion?: string;
  promptTokens?: number;
  completionTokens?: number;
  durationMs?: number;
  /**
   * Provenance of the component costs/tokens. A settled total with
   * `unavailable` means the breakdown was not recorded; the token fields must
   * not be presented as confirmed usage. Absent on legacy live messages.
   */
  breakdownSource?: 'confirmed' | 'estimated' | 'unavailable';
  /** Authoritative ledger components, present only when `confirmed`. */
  breakdown?: {
    inputUsd: number;
    outputUsd: number;
    thinkingUsd: number;
  };
}

export interface Message {
  id?: string;
  createdAt?: string;
  role: 'user' | 'assistant';
  content: string | unknown[]; // Supports multimodal content
  timestamp: number;
  model?: RouterModel;
  /** Raw router model id unknown to this client; never use it for price lookup. */
  reportedModel?: string;
  /** Route selection rationale retained without asserting an unknown model tier. */
  routeRationale?: string;
  provider?: RouterProvider;
  modelId?: string;
  modelOverride?: string;
  routeRole?: RouteRole;
  routeInfo?: RouteExplanation;
  geminiFlashThinkingLevel?: GeminiFlashThinkingLevel;
  debateActive?: boolean;
  debateProfile?: DebateProfile;
  debateTrigger?: string;
  debateModel?: string;
  debateExecutionMode?: 'auto' | 'manual';
  debateCostNote?: string;
  debateDegraded?: boolean;
  debateDegradedReason?: string;
  debateParticipants?: DebateParticipant[];
  imageData?: string;            // Base64 image data (first image for display)
  mediaType?: string;            // MIME type
  imageStorageUrl?: string;      // Private Supabase storage reference
  attachments?: FileUploadPayload[]; // All attachments for reference
  thinkingLog?: string[];
  thinkingDurationMs?: number;
  cost?: MessageCost;
  /** Explicitly false means the router reported that this answer was not persisted. */
  transcriptSaved?: boolean;
  feedback?: 'up' | 'down';
  citations?: Array<{
    id: number;
    title: string;
    // Project sections have a local label and no external destination.
    url?: string;
    domain: string;
    snippet: string;
  }>;
  comparisonResults?: {
    modelA: { model: string; content: string; hasResponse?: boolean; cost?: number; costStatus?: 'settled' | 'pending' | 'estimated' | 'unknown'; status?: 'completed' | 'interrupted' | 'stopped' | 'failed'; transcriptSaved?: boolean; executionId?: string; assistantMessageId?: string };
    modelB: { model: string; content: string; hasResponse?: boolean; cost?: number; costStatus?: 'settled' | 'pending' | 'estimated' | 'unknown'; status?: 'completed' | 'interrupted' | 'stopped' | 'failed'; transcriptSaved?: boolean; executionId?: string; assistantMessageId?: string };
    preferred?: 'A' | 'B';
    preferencePending?: boolean;
  };
  compareGroupId?: string;
  compareGroupChild?: 'A' | 'B';
  metadata?: Record<string, unknown>;
}

export interface FileUploadPayload {
  clientId?: string;
  name: string;
  kind?: AttachmentKind;
  isImage: boolean;
  imageData?: string;   // Base64 (without data URL prefix)
  mediaType?: string;
  sizeBytes?: number;
  size?: number;
  storageUrl?: string;  // Set after uploading to Supabase Storage
  extractedText?: string;
  fileText?: string;
  content?: string;
  file?: File;
  status?: string;
  errorCode?: string;
  uploadProgress?: number;
  durationMs?: number;
  videoAssetId?: string;
  videoStatus?: VideoAssetStatus;
  videoDurationSeconds?: number;
  videoMimeType?: string;
  videoError?: string;
  pageCount?: number;
  sheetCount?: number;
  previewText?: string;
}

export interface ModelOption {
  value: string;
  label: string;
  description: string;
  provider: RouterProvider;
  icon: string;
  badge?: string;
}

export interface ChatStats {
  totalMessages: number;
  totalTokens: number;
  estimatedCost: number;
}
