import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../../../../shared/execution-host'
import { translate } from '@/i18n/i18n'
import type { SidebarHostOption } from '../sidebar/sidebar-host-options'
import type { ProfileCookieClearHost } from './use-profile-cookie-clear'

export type BrowserSessionHostOption = ProfileCookieClearHost & { detail: string }

/** SSH hosts are listed for their pages' cookie jars, which live on this computer. */
export function browserSessionHostOption(host: SidebarHostOption): BrowserSessionHostOption {
  return {
    id: host.id,
    kind: host.kind,
    label: host.label,
    detail:
      host.kind === 'local'
        ? translate('auto.components.settings.BrowserPane.86b7c83fee', 'This computer')
        : host.kind === 'ssh'
          ? translate(
              'settings.browser.sessionHost.sshDetail',
              'Pages for this SSH host open on this computer.'
            )
          : translate(
              'auto.components.settings.BrowserPane.c0f85056d9',
              'Browser profiles on this Quirky server.'
            )
  }
}

export function resolveAvailableBrowserSessionHostId(
  options: readonly { id: ExecutionHostId }[],
  overrideHostId: ExecutionHostId | null,
  focusedHostId: ExecutionHostId
): ExecutionHostId {
  const availableIds = new Set(options.map((option) => option.id))
  if (overrideHostId && availableIds.has(overrideHostId)) {
    return overrideHostId
  }
  if (availableIds.has(focusedHostId)) {
    return focusedHostId
  }
  return options[0]?.id ?? LOCAL_EXECUTION_HOST_ID
}
