import { BrowserWindow } from 'electron'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import {
  SkillDiscoveryTargetSchema,
  type SkillDiscoveryResult,
  type SkillDiscoveryTarget
} from '../../shared/skills'
import type {
  SkillFreshnessInventory,
  SkillUpdateRun,
  SkillUpdateStartOptions,
  SkillUpdateStartResult
} from '../../shared/skill-freshness'
import { planSilentSkillUpdates } from '../../shared/skill-silent-update-plan'
import { inventorySkillFreshness } from '../skills/skill-freshness-inventory'
import { SkillUpdateRunner } from '../skills/skill-update-run'
import { skillUpdateFailedNames } from '../skills/skill-update-outcome'
import {
  clearSkillDiscoveryCaches,
  discoverSkillsOnTarget,
  resolveSkillDiscoveryTarget
} from '../skills/skill-discovery-target'
import { handleMainWindowSkillIpc } from './skill-ipc-main-window'
import type { IpcHandleListener, IpcHandleRegistrar } from './lazy-ipc-handle-group'

export function registerSkillsHandlers(
  store: Store,
  runtime?: QuirkyRuntimeService,
  ipc?: IpcHandleRegistrar
): void {
  const handle = (channel: string, listener: IpcHandleListener): void =>
    handleMainWindowSkillIpc(channel, listener, ipc)
  const discover = async (target?: SkillDiscoveryTarget): Promise<SkillDiscoveryResult> => {
    const parsedTarget = target ? SkillDiscoveryTargetSchema.parse(target) : undefined
    const resolvedTarget = resolveSkillDiscoveryTarget(parsedTarget)
    return discoverSkillsOnTarget(resolvedTarget, store.getRepos(), {
      providerRootOverrides: await runtime?.resolveSkillDiscoveryProviderRoots(resolvedTarget),
      refresh: parsedTarget?.refresh === true
    })
  }
  const scanInventory = (): Promise<SkillFreshnessInventory> =>
    // Why: the update command targets this machine's global homes. WSL and SSH
    // inventories stay out until their installer rail has an equivalent proof.
    inventorySkillFreshness({ repos: store.getRepos() })

  const runner = new SkillUpdateRunner({
    sourceCommit: QUIRKY_BUILD_COMMIT,
    // Why: per-skill outcomes come from re-hashing what is actually on disk, not
    // from scraping stdout.
    rescanOutdatedNames: async (names) => {
      // Why: the run just rewrote skill packages on this host. Clients that never
      // send `refresh` (older builds) would otherwise read a pre-run scan.
      clearSkillDiscoveryCaches()
      return skillUpdateFailedNames(names, (await scanInventory()).installations)
    },
    onState: (run: SkillUpdateRun) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send('skills:updateRun', run)
        }
      }
    }
  })

  handle(
    'skills:discover',
    async (_event, target?: SkillDiscoveryTarget): Promise<SkillDiscoveryResult> => discover(target)
  )

  handle('skills:freshnessInventory', async (): Promise<SkillFreshnessInventory> => {
    return scanInventory()
  })

  handle(
    'skills:startUpdateRun',
    async (
      _event,
      names: string[],
      options?: SkillUpdateStartOptions
    ): Promise<SkillUpdateStartResult> => {
      const requested = Array.isArray(names) ? names : []
      const expected = options?.expectedStates
      if (!expected) {
        return runner.start(requested)
      }
      // Why: a silent update overwrites without asking, so it re-plans from the disk as it is
      // now; a copy edited since the renderer planned keeps its edit and goes to the prompt.
      clearSkillDiscoveryCaches()
      const fresh = planSilentSkillUpdates(await scanInventory())
      const stillPlanned = requested.filter(
        (name) => expected[name] !== undefined && fresh.get(name) === expected[name]
      )
      return stillPlanned.length > 0
        ? runner.start(stillPlanned)
        : { started: false, reason: 'state-changed' }
    }
  )

  handle('skills:cancelUpdateRun', async (): Promise<void> => {
    runner.cancel()
  })

  handle('skills:acknowledgeUpdateRun', async (): Promise<void> => {
    runner.acknowledge()
  })

  handle('skills:getUpdateRun', async (): Promise<SkillUpdateRun> => {
    return runner.getState()
  })
}
