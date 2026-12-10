import { z } from 'zod'
import { hasRenderableUsage, type AccountsSnapshot } from '../components/account-usage-state'
import { ProviderRateLimitsSchema } from '../components/accounts-snapshot'

// A provider newer than this phone is a read-only Usage card, never an Accounts control.
const ReportedUsageSchema = ProviderRateLimitsSchema.extend({
  provider: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
})

const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  'opencode-go': 'OpenCode Go',
  kimi: 'Kimi',
  antigravity: 'Antigravity',
  minimax: 'MiniMax',
  grok: 'Grok',
  cursor: 'Cursor',
  zcode: 'ZCode'
}

export type HomeUsageProvider = {
  id: string
  label: string
  limits: z.output<typeof ReportedUsageSchema> | null
}

export function getHomeUsageProviders(snapshot: AccountsSnapshot): HomeUsageProvider[] {
  const providers: HomeUsageProvider[] = []
  const seen = new Set<string>()
  for (const [slot, value] of Object.entries(snapshot.rateLimits)) {
    const accountUsage =
      (slot === 'claude' || slot === 'codex') && hasRenderableUsage(snapshot, slot)
    const parsed = ReportedUsageSchema.safeParse(value)
    const limits = parsed.success ? parsed.data : null
    if (!limits && !accountUsage) {
      continue
    }
    const id = limits?.provider ?? slot
    if (seen.has(id)) {
      continue
    }
    if (
      !accountUsage &&
      !limits?.session &&
      !limits?.weekly &&
      !limits?.fableWeekly &&
      !limits?.monthly &&
      !limits?.buckets?.length &&
      limits?.status !== 'error' &&
      limits?.status !== 'fetching' &&
      limits?.status !== 'ok'
    ) {
      continue
    }
    seen.add(id)
    const label = Object.hasOwn(PROVIDER_NAMES, id) ? PROVIDER_NAMES[id] : undefined
    providers.push({ id, label: label ?? id.replaceAll('-', ' '), limits })
  }
  return providers
}
