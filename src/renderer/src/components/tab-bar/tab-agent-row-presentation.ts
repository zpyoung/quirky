import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import type { ChatUnavailableReason, NewTabAgentMenuRow } from '@/lib/new-tab-agent-menu-rows'

export function chatUnavailableLabel(reason: ChatUnavailableReason): string {
  switch (reason) {
    case 'check-failed':
      return translate(
        'auto.components.tab.bar.QuickLaunchButton.chatCheckFailed',
        'Couldn’t check chat availability'
      )
    case 'ssh':
      return translate(
        'auto.components.tab.bar.QuickLaunchButton.chatNeedsHost',
        'Needs a Quirky host'
      )
    case 'browser':
      return translate(
        'auto.components.tab.bar.QuickLaunchButton.chatNotInBrowser',
        'Not available in the browser'
      )
    case 'not-on-host':
      return translate(
        'auto.components.tab.bar.QuickLaunchButton.chatNotOnHost',
        'No chat on this host'
      )
    case 'wsl':
      return translate('auto.components.tab.bar.QuickLaunchButton.chatNotInWsl', 'No chat in WSL')
  }
}

export function rowTitle(row: NewTabAgentMenuRow): string {
  return row.kind === 'terminal'
    ? translate(
        'auto.components.tab.bar.QuickLaunchButton.ec2adf093e',
        'Launch {{value0}} in a new terminal',
        { value0: structuredAgentLabel(row.agent, row.executionHostId) }
      )
    : translate('auto.components.tab.bar.QuickLaunchButton.startNewChat', 'Start a new chat')
}

export function rowLabel(row: NewTabAgentMenuRow): string {
  return row.kind === 'terminal'
    ? structuredAgentLabel(row.agent, row.executionHostId)
    : translate('auto.components.tab.bar.QuickLaunchButton.chatRow', 'Chat')
}

/** The engine and model a new chat starts on, as the Chat row's trailing hint. */
export function chatRowHint(row: Extract<NewTabAgentMenuRow, { kind: 'chat' }>): string {
  if (row.engine === null) {
    return translate(
      'auto.components.tab.bar.QuickLaunchButton.chatNoEngine',
      'No engine installed'
    )
  }
  const engine = structuredAgentLabel(row.engine, row.executionHostId)
  return row.model ? `${engine} · ${row.model}` : engine
}

export function rowId(row: NewTabAgentMenuRow): string {
  return row.kind === 'terminal' ? `terminal:${row.agent}` : 'chat'
}
