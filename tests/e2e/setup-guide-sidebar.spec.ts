import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import type { SkillDiscoveryResult } from '../../src/shared/skills'
import { test, expect } from './helpers/quirky-app'
import {
  getStoreState,
  waitForActiveWorktree,
  waitForSessionReady,
  waitForSettledWorktreeRecords
} from './helpers/store'

const CHECKLIST_TEXT = 'Onboarding checklist'

type SetupGuideFlashMonitor = {
  samples: number[]
  stop: () => number[]
}

test.describe('Setup guide sidebar entry', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
    await waitForActiveWorktree(quirkyPage)
  })

  test('does not flash while completed setup waits for capability readiness', async ({
    electronApp,
    quirkyPage
  }) => {
    await installBlockedCompletedCapabilityFakes(electronApp)
    await quirkyPage.reload()
    await quirkyPage.waitForFunction(() => Boolean(window.__store), null, { timeout: 30_000 })
    await waitForSessionReady(quirkyPage)
    await waitForSettledWorktreeRecords(quirkyPage)
    await seedCompletedSetupExceptCapabilityReadiness(quirkyPage)

    await expect
      .poll(async () => getStoreState<boolean>(quirkyPage, 'setupGuideSidebarDismissed'), {
        timeout: 5_000
      })
      .toBe(false)
    await expect(quirkyPage.getByText(CHECKLIST_TEXT)).toHaveCount(0)

    await startSetupGuideFlashMonitor(quirkyPage)

    await setActiveViewForFlashProbe(quirkyPage, 'tasks')
    await expect
      .poll(async () => getStoreState<string>(quirkyPage, 'activeView'), { timeout: 5_000 })
      .toBe('tasks')
    await quirkyPage.waitForTimeout(500)

    await setActiveViewForFlashProbe(quirkyPage, 'automations')
    await expect
      .poll(async () => getStoreState<string>(quirkyPage, 'activeView'), { timeout: 5_000 })
      .toBe('automations')
    await quirkyPage.waitForTimeout(500)

    await setActiveViewForFlashProbe(quirkyPage, 'mobile')
    await expect
      .poll(async () => getStoreState<string>(quirkyPage, 'activeView'), { timeout: 5_000 })
      .toBe('mobile')
    await quirkyPage.waitForTimeout(500)

    const flashSamples = await stopSetupGuideFlashMonitor(quirkyPage)
    expect(flashSamples, `setup guide sidebar flashed at ${flashSamples.join(', ')}`).toEqual([])

    // Unblock pending skill discovery IPC calls before teardown. Completion
    // after release is covered by the focused progress unit tests.
    await releaseBlockedSkillDiscovery(electronApp)
    await quirkyPage.evaluate(() => {
      window.dispatchEvent(new CustomEvent('quirky:installed-agent-skills-changed'))
    })
  })
})

async function setActiveViewForFlashProbe(
  page: Page,
  view: 'tasks' | 'automations' | 'mobile'
): Promise<void> {
  await page.evaluate((nextView) => {
    // Why: this spec monitors setup-guide visibility during view transitions;
    // CI pointer stability over sidebar nav is covered by separate nav tests.
    window.__store?.getState().setActiveView(nextView)
  }, view)
}

async function installBlockedCompletedCapabilityFakes(
  electronApp: ElectronApplication
): Promise<void> {
  await evaluateInElectronMainWithNavigationRetry(electronApp, ({ ipcMain }) => {
    type SetupGuideSkillDiscoveryState = {
      blocked: boolean
      resolvers: (() => void)[]
    }
    const globalWithState = globalThis as typeof globalThis & {
      __setupGuideSkillDiscovery?: SetupGuideSkillDiscoveryState
    }
    globalWithState.__setupGuideSkillDiscovery = {
      blocked: true,
      resolvers: []
    }
    const waitForSkillDiscoveryRelease = async (): Promise<void> => {
      const state = globalWithState.__setupGuideSkillDiscovery
      if (!state?.blocked) {
        return
      }
      await new Promise<void>((resolve) => {
        state.resolvers.push(resolve)
      })
    }
    const makeSkill = (name: string, id: string): SkillDiscoveryResult['skills'][number] => ({
      id,
      name,
      description: null,
      providers: ['agent-skills'],
      sourceKind: 'home',
      sourceLabel: 'E2E skill home',
      rootPath: '/tmp/quirky-e2e-skills',
      directoryPath: `/tmp/quirky-e2e-skills/${name}`,
      skillFilePath: `/tmp/quirky-e2e-skills/${name}/SKILL.md`,
      installed: true,
      updatedAt: 1
    })

    ipcMain.removeHandler('computerUsePermissions:getStatus')
    ipcMain.handle('computerUsePermissions:getStatus', async () => ({
      platform: process.platform,
      helperAppPath: null,
      helperUnavailableReason: 'e2e-unavailable',
      permissions: []
    }))

    type InvokeHandler = (event: unknown, args: { method: string }) => unknown
    const runtimeCall = (
      ipcMain as unknown as { _invokeHandlers?: Map<string, InvokeHandler> }
    )._invokeHandlers?.get('runtime:call')
    if (!runtimeCall) {
      throw new Error('Missing runtime:call IPC handler')
    }
    ipcMain.removeHandler('runtime:call')
    ipcMain.handle('runtime:call', async (event, args) => {
      const reply = (result: unknown) => ({
        id: 'e2e',
        ok: true,
        result,
        _meta: { runtimeId: 'e2e' }
      })
      if (args.method === 'repo.hooksCheck') {
        return reply({ status: 'ok', hasHooks: false, hooks: null, mayNeedUpdate: false })
      }
      if (args.method !== 'skills.discover') {
        return runtimeCall(event, args)
      }
      await waitForSkillDiscoveryRelease()
      const discovery: SkillDiscoveryResult = {
        skills: [
          makeSkill('quirky-cli', 'e2e-quirky-cli'),
          makeSkill('computer-use', 'e2e-computer-use'),
          makeSkill('orchestration', 'e2e-orchestration')
        ],
        sources: [],
        scannedAt: Date.now()
      }
      return reply(discovery)
    })
  })
}

async function releaseBlockedSkillDiscovery(electronApp: ElectronApplication): Promise<void> {
  await evaluateInElectronMainWithNavigationRetry(electronApp, () => {
    const globalWithState = globalThis as typeof globalThis & {
      __setupGuideSkillDiscovery?: {
        blocked: boolean
        resolvers: (() => void)[]
      }
    }
    const state = globalWithState.__setupGuideSkillDiscovery
    if (!state) {
      return
    }
    state.blocked = false
    for (const resolve of state.resolvers.splice(0)) {
      resolve()
    }
  })
}

async function evaluateInElectronMainWithNavigationRetry<T>(
  electronApp: ElectronApplication,
  callback: Parameters<ElectronApplication['evaluate']>[0]
): Promise<T> {
  let lastError: unknown = null
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return (await electronApp.evaluate(callback)) as T
    } catch (error) {
      lastError = error
      if (!(error instanceof Error) || !error.message.includes('Execution context was destroyed')) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  throw lastError
}

async function seedCompletedSetupExceptCapabilityReadiness(page: Page): Promise<void> {
  await page.evaluate(() => {
    const store = window.__store
    if (!store) {
      throw new Error('window.__store is not available')
    }
    const state = store.getState()
    const existingRepo = state.repos[0] ?? {
      id: 'setup-guide-repo-a',
      path: '/tmp/setup-guide-repo-a',
      displayName: 'setup-guide-repo-a',
      badgeColor: '#64748b',
      addedAt: Date.now(),
      kind: 'git'
    }
    const primaryRepo = {
      ...existingRepo,
      kind: 'git',
      hookSettings: {
        mode: 'auto',
        commandSourcePolicy: 'local-only',
        scripts: { setup: 'echo setup', archive: '' }
      }
    }
    const secondaryRepo = {
      ...primaryRepo,
      id: 'setup-guide-repo-b',
      path: `${primaryRepo.path}-b`,
      displayName: 'setup-guide-repo-b'
    }
    const makeWorktree = (args: {
      id: string
      repoId: string
      path: string
      displayName: string
      isMainWorktree: boolean
    }) => ({
      id: args.id,
      repoId: args.repoId,
      path: args.path,
      displayName: args.displayName,
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: Date.now(),
      head: '0000000000000000000000000000000000000000',
      branch: args.displayName,
      isBare: false,
      isMainWorktree: args.isMainWorktree
    })
    const mainWorktree = makeWorktree({
      id: 'setup-guide-main-worktree',
      repoId: primaryRepo.id,
      path: primaryRepo.path,
      displayName: 'main',
      isMainWorktree: true
    })
    const secondaryWorktree = makeWorktree({
      id: 'setup-guide-secondary-worktree',
      repoId: primaryRepo.id,
      path: `${primaryRepo.path}-secondary`,
      displayName: 'setup-guide-secondary',
      isMainWorktree: false
    })

    store.setState({
      settings: {
        ...state.settings,
        activeRuntimeEnvironmentId: null,
        defaultTuiAgent: 'codex',
        notifications: {
          ...state.settings?.notifications,
          enabled: true,
          agentTaskComplete: true
        }
      },
      preflightStatus: {
        git: { installed: true },
        gh: { installed: true, authenticated: true },
        glab: { installed: false, authenticated: false }
      },
      preflightStatusChecked: true,
      preflightStatusLoading: false,
      linearStatus: { connected: false, viewer: null },
      linearStatusChecked: true,
      repos: [primaryRepo, secondaryRepo],
      activeRepoId: primaryRepo.id,
      worktreesByRepo: {
        [primaryRepo.id]: [mainWorktree, secondaryWorktree],
        [secondaryRepo.id]: [
          makeWorktree({
            id: 'setup-guide-secondary-repo-main-worktree',
            repoId: secondaryRepo.id,
            path: secondaryRepo.path,
            displayName: 'main',
            isMainWorktree: true
          })
        ]
      },
      tabsByWorktree: {
        [secondaryWorktree.id]: [{ id: 'setup-guide-terminal-tab', title: 'Terminal' }]
      },
      terminalLayoutsByTabId: {
        'setup-guide-terminal-tab': {
          root: {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', leafId: 'setup-guide-left' },
            second: { type: 'leaf', leafId: 'setup-guide-right' }
          }
        }
      },
      setupGuideSidebarDismissed: false,
      persistedUIReady: true
    })
  })
  await page.waitForTimeout(250)
}

async function startSetupGuideFlashMonitor(page: Page): Promise<void> {
  await page.evaluate((text) => {
    const monitoredWindow = window as Window & {
      __setupGuideFlashMonitor?: SetupGuideFlashMonitor
    }
    monitoredWindow.__setupGuideFlashMonitor?.stop()

    const samples: number[] = []
    let rafId = 0
    const isChecklistVisible = (): boolean =>
      Array.from(document.querySelectorAll('button,[role="button"],a,div,span')).some((element) => {
        if (!element.textContent?.includes(text)) {
          return false
        }
        if (element.getClientRects().length === 0) {
          return false
        }
        const style = window.getComputedStyle(element)
        return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'
      })

    const record = (): void => {
      if (isChecklistVisible()) {
        samples.push(Math.round(performance.now()))
      }
    }
    const observer = new MutationObserver(record)
    observer.observe(document.body, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true
    })
    const sampleFrame = (): void => {
      record()
      rafId = requestAnimationFrame(sampleFrame)
    }
    sampleFrame()

    monitoredWindow.__setupGuideFlashMonitor = {
      samples,
      stop: () => {
        cancelAnimationFrame(rafId)
        observer.disconnect()
        record()
        return samples
      }
    }
  }, CHECKLIST_TEXT)
}

async function stopSetupGuideFlashMonitor(page: Page): Promise<number[]> {
  return page.evaluate(
    () =>
      (
        window as Window & {
          __setupGuideFlashMonitor?: SetupGuideFlashMonitor
        }
      ).__setupGuideFlashMonitor?.stop() ?? []
  )
}
