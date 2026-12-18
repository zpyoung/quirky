import { z } from 'zod'
import type { LocalModuleBuild } from '../../shared/local-modules/artifacts'
import { localModuleServiceDescriptor } from '../../shared/local-modules/services'
import { run as installedFontList } from './font-list.worker'
import { agentTrustPlanService } from './services/agent-trust-plan-service'
import { agentCliUpdatePlanService } from './services/agent-cli-update-plan-service'
import { folderWorkspaceOrderService } from './services/folder-workspace-order-service'
import { gitStatusParseService } from './services/git-status-parse-service'
import { importSettingsFillService } from './services/import-settings-fill-service'
import { terminalStartupPolicyService } from './services/terminal-startup-policy-service'
import { worktreeFolderRenamePlanService } from './services/worktree-folder-rename-plan-service'
import {
  createServiceRouter,
  LocalModuleWorkerError,
  type ServiceDefinition
} from './service-router'

export { LocalModuleWorkerError }

type FontInput = string[] | Promise<string[]>

const MAX_FONT_COUNT = 65_536
const MAX_FONT_NAME_CHARACTERS = 8 * 1024 * 1024

const FontListSchema = z
  .array(z.string().min(1))
  .max(MAX_FONT_COUNT)
  .refine(
    (names) => names.reduce((total, name) => total + name.length, 0) <= MAX_FONT_NAME_CHARACTERS
  )

export const fontListService: ServiceDefinition<string[], string[]> = {
  descriptor: localModuleServiceDescriptor('fonts.list.v1'),
  input: z.array(z.string()),
  output: FontListSchema,
  outputLabel: 'font list',
  installed: installedFontList
}

export function createWorkerRouter({
  entryPath,
  drainTimeoutMs
}: { entryPath?: string; drainTimeoutMs?: number } = {}) {
  const router = createServiceRouter({
    services: [
      fontListService,
      gitStatusParseService,
      folderWorkspaceOrderService,
      agentTrustPlanService,
      terminalStartupPolicyService,
      worktreeFolderRenamePlanService,
      agentCliUpdatePlanService,
      importSettingsFillService
    ],
    entryPath,
    drainTimeoutMs
  })
  return {
    stageWorkers: (modules: LocalModuleBuild['modules']) => router.stage(modules),
    resetWorkers: () => router.reset(),
    routeFontList: (input: FontInput) => router.route(fontListService, input),
    route: router.route,
    hasActiveService: router.hasActive,
    setWorkerFailureHandler: router.setFailureHandler
  }
}

let shared: ReturnType<typeof createWorkerRouter> | undefined

/** Built on first use because the git status service module imports this one. */
export function sharedWorkerRouter(): ReturnType<typeof createWorkerRouter> {
  shared ??= createWorkerRouter()
  return shared
}

export const stageWorkers: ReturnType<typeof createWorkerRouter>['stageWorkers'] = (modules) =>
  sharedWorkerRouter().stageWorkers(modules)
export const resetWorkers = (): void => sharedWorkerRouter().resetWorkers()
export const routeFontList: ReturnType<typeof createWorkerRouter>['routeFontList'] = (input) =>
  sharedWorkerRouter().routeFontList(input)
export const setWorkerFailureHandler: ReturnType<
  typeof createWorkerRouter
>['setWorkerFailureHandler'] = (handler) => sharedWorkerRouter().setWorkerFailureHandler(handler)
