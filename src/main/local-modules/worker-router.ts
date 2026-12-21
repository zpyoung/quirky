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
  createServiceDispatch,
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

type WorkerRouter = {
  stageWorkers(modules: LocalModuleBuild['modules']): Promise<{ commit(): void; discard(): void }>
  resetWorkers(): void
  routeFontList(input: FontInput): string[] | Promise<string[]>
  route<Input, Output>(
    service: ServiceDefinition<Input, Output>,
    input: Input | Promise<Input>
  ): Output | Promise<Output>
  hasActiveService(service: { readonly descriptor: { readonly id: string } }): boolean
  setWorkerFailureHandler(
    handler: ((error: LocalModuleWorkerError, hash: string) => void) | undefined
  ): void
}

export function createWorkerRouter({
  entryPath,
  drainTimeoutMs
}: { entryPath?: string; drainTimeoutMs?: number } = {}): WorkerRouter {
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

let shared: WorkerRouter | undefined
const { route, hasActive } = createServiceDispatch()
const installed = { route, hasActiveService: hasActive }

// Only the desktop coordinator can instantiate workers. quirkyd uses installed services.
export function sharedWorkerRouter(): Pick<WorkerRouter, 'route' | 'hasActiveService'> {
  return shared ?? installed
}

function desktopRouter(): WorkerRouter {
  shared ??= createWorkerRouter()
  return shared
}

export const stageWorkers: WorkerRouter['stageWorkers'] = (modules) =>
  desktopRouter().stageWorkers(modules)
export const resetWorkers = (): void => shared?.resetWorkers()
export const routeFontList: WorkerRouter['routeFontList'] = (input) =>
  sharedWorkerRouter().route(fontListService, input)
export const setWorkerFailureHandler: WorkerRouter['setWorkerFailureHandler'] = (handler) =>
  desktopRouter().setWorkerFailureHandler(handler)
