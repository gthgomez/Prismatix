export interface BudgetDecision {
  blocked: boolean;
  requiresConfirm: boolean;
  reason?: string;
}

export function evaluateBudget(params: {
  estimateUsd: number;
  dailyTotalUsd: number;
  dailyLimitUsd: number;
}): BudgetDecision {
  const { estimateUsd, dailyTotalUsd, dailyLimitUsd } = params;
  if (![estimateUsd, dailyTotalUsd, dailyLimitUsd].every((v) => Number.isFinite(v) && v >= 0)) {
    return { blocked: true, requiresConfirm: false, reason: 'Pricing or daily spend could not be verified. Refresh and try again.' };
  }

  if (dailyTotalUsd >= dailyLimitUsd) {
    return { blocked: true, requiresConfirm: false, reason: 'Daily budget exceeded. Wait for the next UTC day before sending.' };
  }
  if (dailyTotalUsd + estimateUsd > dailyLimitUsd) {
    return {
      blocked: true,
      requiresConfirm: false,
      reason: `Daily budget exceeded ($${dailyTotalUsd.toFixed(2)} + $${estimateUsd.toFixed(2)} > $${dailyLimitUsd.toFixed(2)}). Try Gemini 3 Flash if it is available at a lower rate, or wait for the next UTC day.`,
    };
  }

  if (estimateUsd > 0.5) {
    return { blocked: false, requiresConfirm: true };
  }

  return { blocked: false, requiresConfirm: false };
}
