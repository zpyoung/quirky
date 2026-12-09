import { memo } from 'react'
import { AgentStateDot } from '@/components/AgentStateDot'
import { AgentIcon } from '@/lib/agent-catalog'
import { translate } from '@/i18n/i18n'
import { ShellIcon } from '../tab-bar/shell-icons'
import { usePaneHeaderStatus } from './use-pane-header-status'

type PaneHeaderLeadProps = {
  tabId: string
  worktreeId: string
  leafId: string
  isActivePane: boolean
}

/** A split pane's identity glyphs: agent (from its OSC 7501 status) or shell, with a live-state dot. */
export const PaneHeaderLead = memo(function PaneHeaderLead({
  tabId,
  worktreeId,
  leafId,
  isActivePane
}: PaneHeaderLeadProps): React.JSX.Element {
  const { agent, shell, dotState, attention } = usePaneHeaderStatus(tabId, worktreeId, leafId)
  // an inactive pane's attention state is a pill on the right; the dot would repeat it
  const leadDotState = attention && !isActivePane ? null : dotState
  return (
    <span
      className="pane-title-lead"
      data-agent-icon={agent ?? undefined}
      data-shell-icon={agent ? undefined : (shell ?? 'generic')}
      aria-hidden
    >
      {leadDotState ? <AgentStateDot state={leadDotState} size="md" title={null} /> : null}
      <span className="inline-flex">
        {agent ? <AgentIcon agent={agent} size={12} /> : <ShellIcon shell={shell} size={12} />}
      </span>
    </span>
  )
})

/** Compact Needs input / Failed badge for a split pane the user is not looking at. */
export const PaneHeaderAttentionPill = memo(function PaneHeaderAttentionPill({
  tabId,
  worktreeId,
  leafId
}: Omit<PaneHeaderLeadProps, 'isActivePane'>): React.JSX.Element | null {
  const { attention } = usePaneHeaderStatus(tabId, worktreeId, leafId)
  if (!attention) {
    return null
  }
  return (
    <span
      className="pane-title-status-pill"
      data-pane-status-pill={attention}
      data-tone={attention === 'failed' ? 'danger' : 'warning'}
    >
      <span className="pane-title-status-pill-dot" aria-hidden="true" />
      {attention === 'failed'
        ? translate('components.terminalPaneHeader.failed', 'Failed')
        : translate('components.terminalPaneHeader.needsInput', 'Needs input')}
    </span>
  )
})
