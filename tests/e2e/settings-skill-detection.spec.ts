import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'
import type {
  DiscoveredSkill,
  SkillDiscoveryResult,
  SkillSourceKind
} from '../../src/shared/skills'
import { ORCHESTRATION_SKILL_NAME } from '../../src/shared/agent-feature-install-commands'
import { ORCHESTRATION_ENABLED_STORAGE_KEY } from '../../src/renderer/src/lib/orchestration-setup-state'

type MockSkillDiscoveryGlobal = typeof globalThis & {
  __quirkySettingsSkillDiscoveryResult?: SkillDiscoveryResult
}

function makeSkill(sourceKind: SkillSourceKind, rootPath: string): DiscoveredSkill {
  const directoryPath = `${rootPath}/${ORCHESTRATION_SKILL_NAME}`
  return {
    id: `${sourceKind}-quirky-cli`,
    name: ORCHESTRATION_SKILL_NAME,
    description: null,
    providers: ['agent-skills'],
    sourceKind,
    sourceLabel: sourceKind,
    rootPath,
    directoryPath,
    skillFilePath: `${directoryPath}/SKILL.md`,
    installed: true,
    updatedAt: null
  }
}

function discoveryResult(skills: DiscoveredSkill[]): SkillDiscoveryResult {
  return {
    skills,
    sources: [],
    scannedAt: Date.now()
  }
}

async function installMockSkillDiscovery(
  app: ElectronApplication,
  result: SkillDiscoveryResult
): Promise<void> {
  await app.evaluate((electron, initialResult) => {
    const global = globalThis as MockSkillDiscoveryGlobal
    global.__quirkySettingsSkillDiscoveryResult = initialResult
    type InvokeHandler = (event: unknown, args: { method: string }) => unknown
    const runtimeCall = (
      electron.ipcMain as unknown as { _invokeHandlers?: Map<string, InvokeHandler> }
    )._invokeHandlers?.get('runtime:call')
    if (!runtimeCall) {
      throw new Error('Missing runtime:call IPC handler')
    }
    electron.ipcMain.removeHandler('runtime:call')
    electron.ipcMain.handle('runtime:call', (event, args: { method: string }) => {
      if (args.method !== 'skills.discover') {
        return runtimeCall(event, args)
      }
      const latest = (globalThis as MockSkillDiscoveryGlobal).__quirkySettingsSkillDiscoveryResult
      if (!latest) {
        throw new Error('Missing mocked skill discovery result')
      }
      return { id: 'e2e', ok: true, result: latest, _meta: { runtimeId: 'e2e' } }
    })
    electron.ipcMain.removeHandler('skills:freshnessInventory')
    electron.ipcMain.handle('skills:freshnessInventory', () => ({
      schemaVersion: 1,
      installations: [],
      eligibleUpdateNames: [],
      scanIssues: [],
      scannedAt: Date.now()
    }))
  }, result)
}

async function setMockSkillDiscovery(
  app: ElectronApplication,
  result: SkillDiscoveryResult
): Promise<void> {
  await app.evaluate((_, nextResult) => {
    ;(globalThis as MockSkillDiscoveryGlobal).__quirkySettingsSkillDiscoveryResult = nextResult
  }, result)
}

async function openOrchestrationSettings(page: Page): Promise<void> {
  await page.evaluate(
    ({ enabledKey }) => {
      localStorage.removeItem(enabledKey)
      const state = window.__store!.getState()
      state.setSettingsSearchQuery('orchestration')
      state.openSettingsPage()
    },
    {
      enabledKey: ORCHESTRATION_ENABLED_STORAGE_KEY
    }
  )
  await expect(page.getByPlaceholder('Search settings')).toBeVisible({ timeout: 10_000 })
  await page.getByRole('button', { name: /^Orchestration\b/ }).click()
  await expect(
    page
      .locator('[data-settings-section="orchestration"]')
      .getByRole('heading', { name: 'Orchestration', exact: true })
  ).toBeInViewport({ timeout: 10_000 })
}

test.describe('Settings skill detection', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
  })

  test('shows installed only for global orchestration skill installs', async ({
    electronApp,
    quirkyPage
  }) => {
    await installMockSkillDiscovery(
      electronApp,
      discoveryResult([
        makeSkill('repo', '/workspace/.agents/skills'),
        makeSkill('plugin', '/Users/test/.codex/plugins/cache/vendor')
      ])
    )

    await openOrchestrationSettings(quirkyPage)
    const section = quirkyPage.locator('[data-settings-section="orchestration"]')
    await section.getByRole('button', { name: 'Re-check' }).click()

    await expect(section.getByText('Not installed', { exact: true })).toBeVisible()
    await expect(section.getByLabel('Automatically release finished workers')).toBeChecked()
    await expect(
      section.getByText('Enables agents to hand off context and coordinate work through Quirky.')
    ).toBeVisible()

    await setMockSkillDiscovery(
      electronApp,
      discoveryResult([makeSkill('home', '/Users/test/.agents/skills')])
    )
    await section.getByRole('button', { name: 'Re-check' }).click()

    await expect(section.getByText('Installed', { exact: true })).toBeVisible()
    await expect(
      section.getByText('Enables agents to hand off context and coordinate work through Quirky.')
    ).toBeVisible()
  })
})
