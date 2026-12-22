import { rpcResultOrSkip, rpcResultOrThrowMessage } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import {
  detectedAgentIdsSchema,
  repoBaseRefSearchSchema,
  repoSetupHooksSchema,
  repoSparsePresetListSchema,
  repoSparsePresetSaveSchema,
  sshConnectionStateSchema
} from './workspace-source-reply-schema'

// The repo and SSH reads the workspace-create drawer runs: connection state, agent detection,
// repo-owned setup hooks, sparse presets and base-branch search. Checked against
// workspace-source-reply-schema.ts.

const sshConnectionStateReader = rpcResultVariant('ssh-connection-state', sshConnectionStateSchema)

/** Connecting an SSH repo before create. The reply's only read field is `state`. */
export const sshRepoConnectRun = rpcResultOrThrowMessage({
  name: 'ssh.connect-repo',
  method: 'ssh.connect',
  read: sshConnectionStateReader
})

/** The same field, read by the drawer's state effect and by the pre-create readiness check. */
export const sshRepoStateRead = rpcResultOrThrowMessage({
  name: 'ssh.repo-state',
  method: 'ssh.getState',
  read: sshConnectionStateReader
})

// Agent detection is advisory: a refused or failed probe leaves the drawer with an empty set and
// the runtime still validates availability before spawning, so refusal is a skip.
export const remoteAgentDetectionRead = rpcResultOrSkip({
  name: 'preflight.detect-remote-agents-or-skip',
  method: 'preflight.detectRemoteAgents',
  read: rpcResultVariant('detected-agent-ids', detectedAgentIdsSchema)
})

/** The local host's agents, for a repo with no SSH connection. */
export const localAgentDetectionRead = rpcResultOrSkip({
  name: 'preflight.detect-agents-or-skip',
  method: 'preflight.detectAgents',
  read: rpcResultVariant('detected-agent-ids', detectedAgentIdsSchema)
})

/** The repo's quirky.yaml hooks, which decide whether create must ask before running setup. */
export const repoSetupHooksRead = rpcResultOrThrowMessage({
  name: 'repo.setup-hooks',
  method: 'repo.hooks',
  read: rpcResultVariant('repo-hooks', repoSetupHooksSchema)
})

export const repoSparsePresetListRead = rpcResultOrThrowMessage({
  name: 'repo.sparse-preset-list',
  method: 'repo.sparsePresets',
  read: rpcResultVariant('sparse-presets', repoSparsePresetListSchema)
})

export const repoSparsePresetSaveRun = rpcResultOrThrowMessage({
  name: 'repo.save-sparse-preset',
  method: 'repo.saveSparsePreset',
  read: rpcResultVariant('saved-sparse-preset', repoSparsePresetSaveSchema)
})

/**
 * Base-branch search. Both callers — the drawer's picker effect and the Smart source picker —
 * spell their own `refDetails ?? refs.map(...)` fallback, and that stays where it is: the schema
 * requires neither member, so the choice between them is still the call site's.
 */
export const repoBaseRefSearchRead = rpcResultOrThrowMessage({
  name: 'repo.base-ref-search',
  method: 'repo.searchRefs',
  read: rpcResultVariant('base-ref-search', repoBaseRefSearchSchema)
})
