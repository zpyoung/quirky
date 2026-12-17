import type { ElectronApplication } from '@stablyai/playwright-test'
import type { LocalModuleActivationPlan } from '../../../src/shared/local-modules/activation-plan'
import type {
  LocalModuleCommand,
  LocalModuleResult,
  LocalModuleStatus
} from '../../../src/shared/local-modules/control'

export const PLAN_BINDING_ID = 'plan-binding'
export const PLAN_MODULE = 'src/renderer/src/components/sidebar/FilterToggleRow.tsx'
export const PLAN_ENTRY = 'src/renderer/src/App.tsx'
export const PLAN_ROOT = '/tmp/staged-plan-source'

const COMMAND_CHANNEL = 'localModules:command'

/** What the host answers to the next non-status command, on top of its current status. */
export type HostAnswer = Pick<LocalModuleResult, 'blockers'> & { error?: string }

type PlanOverrides = Partial<LocalModuleActivationPlan['groups'][number]>

/** A staged plan whose single deciding group carries the given action and alternatives. */
export function stagedPlan(
  id: string,
  action: 'remount' | 'reload-windows',
  overrides: PlanOverrides
): LocalModuleActivationPlan {
  return {
    version: 1,
    id,
    installedBuild: 'b'.repeat(64),
    graphRevision: 7,
    sources: [],
    groups: [
      {
        moduleIds: [PLAN_MODULE],
        action,
        reason: 'The module is imported by the window entry.',
        chain: [PLAN_ENTRY, PLAN_MODULE],
        chains: [[PLAN_ENTRY, PLAN_MODULE]],
        owners: [PLAN_BINDING_ID],
        windows: ['index'],
        services: [],
        stateAtRisk: [],
        missingCapabilities: [],
        alternatives: [],
        ...overrides
      }
    ],
    action,
    consent: action === 'remount' ? ['reset-state'] : ['reset-state', 'reload-windows'],
    automatic: false
  }
}

/**
 * Stands in for the desktop host's local-modules command channel so Settings renders a scripted
 * staged plan. Every non-status command is recorded and answered from the queued results.
 */
export async function installLocalModulePlanHost(app: ElectronApplication) {
  const probe = await app.evaluateHandle(
    ({ ipcMain }, { channel, bindingId, root, moduleId }) => {
      type InvokeHandler = (event: unknown, command: unknown) => unknown
      const registry = Reflect.get(ipcMain, '_invokeHandlers')
      if (!(registry instanceof Map)) {
        throw new Error('Missing IPC handler registry')
      }
      const original: InvokeHandler | undefined = registry.get(channel)
      if (typeof original !== 'function') {
        throw new Error('Missing local modules command handler')
      }

      const received: LocalModuleCommand[] = []
      const queued: { answer: HostAnswer; clearPlan: boolean }[] = []
      let plan: LocalModuleActivationPlan | undefined

      const status = (): LocalModuleStatus => ({
        enabled: true,
        available: true,
        instance: 'plan-host',
        revision: 1,
        windows: [],
        bindings: [
          {
            id: bindingId,
            root,
            selection: moduleId,
            moduleIds: [moduleId],
            state: 'active',
            activeRevision: 1,
            ...(plan ? { plan } : {})
          }
        ]
      })

      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, (_event, command: LocalModuleCommand): LocalModuleResult => {
        if (command.action === 'status') {
          return { status: status() }
        }
        received.push(command)
        const next = queued.shift()
        if (next?.clearPlan) {
          plan = undefined
        }
        const { error, blockers } = next?.answer ?? {}
        return { status: { ...status(), ...(error ? { error } : {}) }, blockers }
      })

      return {
        setPlan(next: LocalModuleActivationPlan | undefined) {
          plan = next
        },
        queue(answer: HostAnswer, clearPlan: boolean) {
          queued.push({ answer, clearPlan })
        },
        received: () => received.map((command) => structuredClone(command)),
        restore() {
          ipcMain.removeHandler(channel)
          ipcMain.handle(channel, original)
        }
      }
    },
    {
      channel: COMMAND_CHANNEL,
      bindingId: PLAN_BINDING_ID,
      root: PLAN_ROOT,
      moduleId: PLAN_MODULE
    }
  )

  return {
    setPlan: (plan: LocalModuleActivationPlan | undefined) =>
      probe.evaluate((state, value) => state.setPlan(value), plan),
    /** Answers the next non-status command; a plan-clearing answer mimics a completed apply. */
    queue: (answer: HostAnswer, clearPlan = false) =>
      probe.evaluate((state, { value, clear }) => state.queue(value, clear), {
        value: answer,
        clear: clearPlan
      }),
    commands: (): Promise<LocalModuleCommand[]> => probe.evaluate((state) => state.received()),
    async restore() {
      await probe.evaluate((state) => state.restore())
      await probe.dispose()
    }
  }
}
