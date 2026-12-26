// src/services/researchWorkflow.ts
// F24: Bounded multi-source research workflow.
// Orchestrates multi-source grounding (web search + project files + user attachments)
// into bounded, structured research context with strict citation mapping and cost guardrails.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Message } from '../types';
import { searchProjectKnowledge, type KnowledgeSearchResult } from './projectKnowledgeSearch';
import { executeWebSearch, type SearchCitation } from './webSearchService';

export interface ResearchSource {
  id: string;
  type: 'web' | 'project_doc' | 'url_ingestion' | 'attachment';
  title: string;
  url?: string;
  snippet: string;
  score?: number;
}

export interface ResearchContext {
  query: string;
  sources: ResearchSource[];
  totalSources: number;
  groundingPrompt: string;
  estimatedTokens: number;
  citations: NonNullable<Message['citations']>;
}

export interface ResearchWorkflowOptions {
  projectId?: string | null;
  includeWebSearch?: boolean;
  maxWebResults?: number;
  maxProjectChunks?: number;
  tokenBudget?: number;
  existingCitations?: SearchCitation[];
}

/**
 * Builds a bounded research context by querying multiple authoritative sources.
 */
export async function executeResearchWorkflow(
  client: SupabaseClient,
  query: string,
  options: ResearchWorkflowOptions = {},
): Promise<ResearchContext> {
  const tokenBudget = options.tokenBudget ?? 3500;
  const candidates: (ResearchSource & { web?: SearchCitation })[] = [];

  // 1. Gather Project Document chunks if a project workspace is active
  if (options.projectId) {
    try {
      const projectHits: KnowledgeSearchResult[] = await searchProjectKnowledge(client, {
        projectId: options.projectId,
        query,
        limit: options.maxProjectChunks || 3,
      });

      for (const hit of projectHits) {
        candidates.push({
          id: `proj-${hit.chunkId}`,
          type: 'project_doc',
          title: `${hit.documentName} (Section ${hit.chunkIndex + 1})`,
          snippet: hit.content,
          score: hit.score,
        });
      }
    } catch (err) {
      console.warn('[researchWorkflow] Project knowledge retrieval error:', err);
    }
  }

  // 2. Gather Web Search results if explicitly enabled or pre-fetched
  let webHits = options.existingCitations;
  if (webHits === undefined && options.includeWebSearch) {
    try {
      webHits = (await executeWebSearch(query)).citations;
    } catch (err) {
      console.warn('[researchWorkflow] Web search retrieval error:', err);
    }
  }
  for (const hit of webHits ?? []) {
    candidates.push({
      id: `web-${hit.id}`,
      type: 'web', title: hit.title, url: hit.url,
      snippet: hit.snippet || hit.title, web: hit,
    });
  }

  // 3. Construct bounded grounding prompt with explicit citation numbering
  const promptLines: string[] = [];
  promptLines.push('=== MULTI-SOURCE RESEARCH CONTEXT ===');
  promptLines.push(
    'Synthesize the findings across all provided sources. Support all factual assertions with explicit citation markers matching the source index, e.g. [1], [2]. Do not invent unsourced claims.',
  );
  promptLines.push('');

  const sources: ResearchSource[] = [];
  const citations: ResearchContext['citations'] = [];
  const footer = '=== END RESEARCH CONTEXT ===\n';
  const maxChars = Number.isFinite(tokenBudget) ? Math.max(0, Math.floor(tokenBudget)) * 4 : 0;
  let accumulatedChars = [...promptLines, footer].join('\n').length;
  for (const { web, ...s } of candidates) {
    const id = sources.length + 1;
    const sourceHeader = `[Source ${id}: ${s.type.toUpperCase()}] "${s.title}"${s.url ? ` (${s.url})` : ''}`;
    const entry = `${sourceHeader}\n${s.snippet}\n`;
    // Count the join separator and admit only whole passages, including framing.
    if (accumulatedChars + entry.length + 1 > maxChars) continue;
    sources.push(s);
    citations.push(web ? { ...web, id, snippet: s.snippet } : {
      id, title: s.title, domain: 'Project', snippet: s.snippet,
    });
    promptLines.push(entry);
    accumulatedChars += entry.length + 1;
  }
  const groundingPrompt = sources.length ? [...promptLines, footer].join('\n') : '';

  return {
    query,
    sources,
    totalSources: sources.length,
    groundingPrompt,
    estimatedTokens: Math.ceil(groundingPrompt.length / 4),
    citations,
  };
}

/**
 * Validates whether generated research output contains valid citation markers.
 */
export function validateResearchCitations(
  responseContent: string,
  sourceCount: number,
): { valid: boolean; citedIndices: number[]; uncitedSources: number[] } {
  const matches = responseContent.matchAll(/\[(\d+)\]/g);
  const cited = new Set<number>();
  let invalid = false;

  for (const match of matches) {
    if (match[1]) {
      const num = parseInt(match[1], 10);
      if (num >= 1 && num <= sourceCount) {
        cited.add(num);
      } else invalid = true;
    }
  }

  const citedIndices = Array.from(cited).sort((a, b) => a - b);
  const uncitedSources: number[] = [];

  for (let i = 1; i <= sourceCount; i++) {
    if (!cited.has(i)) {
      uncitedSources.push(i);
    }
  }

  return {
    valid: !invalid && citedIndices.length > 0,
    citedIndices,
    uncitedSources,
  };
}
