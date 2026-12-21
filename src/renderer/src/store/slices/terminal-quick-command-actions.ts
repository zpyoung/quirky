import { parseExecutionHostId, type ExecutionHostId } from '../../../../shared/execution-host'
import type {
  LocalModuleActionLease,
  LocalModuleLifecycle
} from '../../../../shared/local-modules/lifecycle'
import type { TerminalQuickCommand } from '../../../../shared/terminal-quick-command-types'
import type { TerminalQuickCommandMutation } from '../../../../shared/terminal-quick-commands'

type PersistMutation = (
  mutation: TerminalQuickCommandMutation,
  environmentId?: string
) => Promise<boolean>

type Actions = {
  upsert: (
    persist: PersistMutation,
    lease: LocalModuleActionLease,
    hostId: ExecutionHostId,
    command: TerminalQuickCommand
  ) => Promise<boolean>
  remove: (
    persist: PersistMutation,
    lease: LocalModuleActionLease,
    hostId: ExecutionHostId,
    commandId: string
  ) => Promise<boolean>
}

function persistForHost(
  persist: PersistMutation,
  hostId: ExecutionHostId,
  mutation: TerminalQuickCommandMutation
): Promise<boolean> {
  const host = parseExecutionHostId(hostId)
  return persist(mutation, host?.kind === 'runtime' ? host.environmentId : undefined)
}

const actions: Actions = {
  upsert: (persist, _lease, hostId, command) =>
    persistForHost(persist, hostId, {
      type: 'upsert',
      command
    }),
  remove: (persist, _lease, hostId, id) => persistForHost(persist, hostId, { type: 'delete', id })
}

export const localModuleLifecycle: LocalModuleLifecycle<Actions, null> = {
  stateVersion: 1,
  decodeState: (transfer) => {
    // The installed owner keeps all command state and queues; there is no generation-local data.
    if (transfer && transfer.value !== null) {
      throw new Error('Incompatible terminal quick command action state')
    }
    return null
  },
  prepare: (state) => ({ actions, snapshot: () => state })
}
