import { translate } from '@/i18n/i18n'
import {
  getProviderChecksLabel,
  getProviderChecksOutcome
} from '../../../shared/provider-check-summary'
import type { ProviderCheckSummary } from '../../../shared/github/pull-request-types'

type ChecksPillItem = { checksSummary?: ProviderCheckSummary }

/**
 * The Tasks-grid checks pill. Label and tone both read the one shared summary so the pill can never
 * contradict its own colour — a green pill used to read "1 unresolved" whenever neutral > 0.
 */
export function getChecksLabel(item: ChecksPillItem): string {
  return getProviderChecksOutcome(item.checksSummary) === 'cancelled'
    ? translate('auto.components.editor.CheckRunDetailsPanel.91a4c7e2b0', 'Cancelled')
    : getProviderChecksLabel(item.checksSummary)
}

export function getChecksPillTone(item: ChecksPillItem): string {
  const state = getProviderChecksOutcome(item.checksSummary)
  if (state === 'success') {
    return 'border-status-success-border bg-status-success-background text-status-success-foreground'
  }
  if (state === 'failure') {
    return 'border-destructive/30 bg-destructive/10 text-destructive'
  }
  if (state === 'pending') {
    return 'border-status-warning-border bg-status-warning-background text-status-warning-foreground'
  }
  return 'border-border/60 bg-background/70 text-muted-foreground'
}
