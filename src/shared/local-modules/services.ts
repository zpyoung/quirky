import { LOCAL_MODULE_FONT_WORKER_ID } from './artifacts'

export const LOCAL_MODULE_GIT_STATUS_PARSE_WORKER_ID =
  'src/main/local-modules/services/git-status-parse.worker.ts'

export const LOCAL_MODULE_FOLDER_WORKSPACE_ORDER_WORKER_ID =
  'src/main/local-modules/services/folder-workspace-order.worker.ts'
export const LOCAL_MODULE_AGENT_TRUST_PLAN_WORKER_ID =
  'src/main/local-modules/services/agent-trust-plan.worker.ts'
export const LOCAL_MODULE_TERMINAL_STARTUP_POLICY_WORKER_ID =
  'src/main/local-modules/services/terminal-startup-policy.worker.ts'
export const LOCAL_MODULE_WORKTREE_FOLDER_RENAME_PLAN_WORKER_ID =
  'src/main/local-modules/services/worktree-folder-rename-plan.worker.ts'
export const LOCAL_MODULE_AGENT_CLI_UPDATE_PLAN_WORKER_ID =
  'src/main/local-modules/services/agent-cli-update-plan.worker.ts'
export const LOCAL_MODULE_IMPORT_SETTINGS_FILL_WORKER_ID =
  'src/main/local-modules/services/import-settings-fill.worker.ts'

export type LocalModuleServiceDescriptor = {
  /** Stable, versioned service name; a breaking payload change needs a new id. */
  readonly id: string
  /** Repo-relative id of the worker source that may replace the installed implementation. */
  readonly moduleId: string
  readonly version: number
  /** `pure` means the worker needs no host resources: no I/O, no imports. */
  readonly capabilities: readonly string[]
}

/** Services the installed app can route to a local worker; a worker module outside this table is rejected. */
export const LOCAL_MODULE_SERVICES = [
  {
    id: 'fonts.list.v1',
    moduleId: LOCAL_MODULE_FONT_WORKER_ID,
    version: 1,
    capabilities: ['pure']
  },
  {
    id: 'git.status.parse.v1',
    moduleId: LOCAL_MODULE_GIT_STATUS_PARSE_WORKER_ID,
    version: 1,
    capabilities: ['pure']
  },
  {
    id: 'worktrees.folder-order.v1',
    moduleId: LOCAL_MODULE_FOLDER_WORKSPACE_ORDER_WORKER_ID,
    version: 1,
    capabilities: ['pure']
  },
  {
    id: 'agent.trust.plan.v1',
    moduleId: LOCAL_MODULE_AGENT_TRUST_PLAN_WORKER_ID,
    version: 1,
    capabilities: ['pure']
  },
  {
    id: 'terminal.startup-policy.v1',
    moduleId: LOCAL_MODULE_TERMINAL_STARTUP_POLICY_WORKER_ID,
    version: 1,
    capabilities: ['pure']
  },
  {
    id: 'worktrees.folder-rename-plan.v1',
    moduleId: LOCAL_MODULE_WORKTREE_FOLDER_RENAME_PLAN_WORKER_ID,
    version: 1,
    capabilities: ['pure']
  },
  {
    id: 'agent.cli-update-plan.v1',
    moduleId: LOCAL_MODULE_AGENT_CLI_UPDATE_PLAN_WORKER_ID,
    version: 1,
    capabilities: ['pure']
  },
  {
    id: 'persistence.import-settings-fill.v1',
    moduleId: LOCAL_MODULE_IMPORT_SETTINGS_FILL_WORKER_ID,
    version: 1,
    capabilities: ['pure']
  }
] as const satisfies readonly LocalModuleServiceDescriptor[]

export const LOCAL_MODULE_SERVICE_MODULE_IDS: ReadonlySet<string> = new Set(
  LOCAL_MODULE_SERVICES.map((service) => service.moduleId)
)

export { LOCAL_MODULE_FONT_WORKER_ID }

export function localModuleServiceDescriptor(id: string): LocalModuleServiceDescriptor {
  const descriptor = LOCAL_MODULE_SERVICES.find((service) => service.id === id)
  if (!descriptor) {
    throw new Error(`Unknown local module service: ${id}`)
  }
  return descriptor
}
