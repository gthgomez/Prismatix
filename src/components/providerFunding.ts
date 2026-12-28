import type { ProviderId } from '../providerRegistry';
import type { ServingRoute } from '../../supabase/functions/_shared/serving_routes';

export function providerFunding(id: ProviderId): string {
  switch (id) {
    case 'openai': return 'OpenAI API billing is separate from your ChatGPT plan.';
    case 'opencode': return 'OpenCode Zen uses prepaid credits. Go has a separate allowance.';
    case 'opencode_go': return 'Go subscription allowance for coding. Check your quota and paid overage settings.';
    case 'openrouter': return 'OpenRouter uses your account credits.';
    case 'commandcode': return 'Requires Provider API access. The Go allowance cannot pay for API requests. Separate credits can be charged. A public model list cannot verify your plan or prices.';
    case 'brave': return 'Search only. Connecting or testing a key runs one search and may use your Brave quota.';
    default: return 'Your provider bills API usage.';
  }
}

export function routeFunding(route: ServingRoute): string {
  switch (route.tariff.billing) {
    case 'prepaid_credits': return route.provider === 'opencode' ? 'Zen prepaid credits' : 'Prepaid credits';
    case 'subscription_allowance': return route.provider === 'opencode_go' ? 'Go allowance · coding only' : 'Plan allowance';
    case 'pay_as_you_go': return route.provider === 'openai' ? 'OpenAI API · billed separately from ChatGPT' : 'Metered API';
    default: return 'Billing unknown';
  }
}
