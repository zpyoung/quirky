/**
 * The live trajectory inspector in Pi-Bolt's chat view, end to end: repeated failures surface
 * in the inspector with their evidence, the composer keeps its draft, the read-only tools
 * answer, and with observation off the chat simply goes on without the inspector.
 */

import path from 'node:path'
import type { Locator, Page } from '@stablyai/playwright-test'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton } from './helpers/native-chat-view'
import {
  allowAgent,
  capture,
  closeSettings,
  countChatTabs,
  chooseFromViewMenu,
  linkPlugin,
  lookForModels,
  modulesRow,
  observeProject,
  openNewChat,
  openModelPicker,
  packPlugin,
  reviewModules,
  send,
  turnModuleOn
} from './helpers/plugin-agent-chat-steps'
import { createPiBoltStandIn, type PiBoltStandIn } from './helpers/plugin-agent-stub'
import { expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'
import { test as claudeTest } from './helpers/structured-claude-stub'

const test = claudeTest.extend<{
  standIn: PiBoltStandIn
  standInVersion: string
  standInPlatform: string
}>({
  standInVersion: ['1.5.0', { option: true }],
  standInPlatform: ['darwin-arm64', { option: true }],
  standIn: async ({ standInVersion, standInPlatform }, provideFixture) => {
    // darwin-arm64 matches the committed Pi-Bolt 1.5.0 probe report from compatibility run 51994440704,
    // which qualifies extension-tools; unreported builds stay off with an explanatory notice.
    // Per-test versions via test.use swap the one stand-in this launch actually runs.
    const standIn = createPiBoltStandIn({
      chatView: true,
      platform: standInPlatform,
      version: standInVersion
    })
    await provideFixture(standIn)
    standIn.dispose()
  },
  launchEnv: async ({ claudeStub, standIn }, provideFixture) => {
    await provideFixture({
      PATH: [
        standIn.binDir,
        path.dirname(claudeStub.command),
        '/usr/bin',
        '/bin',
        '/usr/sbin',
        '/sbin'
      ].join(path.delimiter),
      PI_CODING_AGENT_DIR: standIn.agentDir
    })
  }
})

const SLOT = '[data-chat-view-surface="tab"]:visible'
const PLUGIN_SLOT = '[data-chat-view-surface="tab"][data-plugin-chat-view]:visible'

async function configure(
  page: Page,
  claudeCommand: string,
  progressObservation: boolean
): Promise<void> {
  await waitForSessionReady(page)
  await page.evaluate(
    async ({ claude, progress }) => {
      await window.__store?.getState().updateSettings({
        pluginSystemEnabled: true,
        defaultTuiAgent: 'claude',
        newChatEngine: { agent: 'claude' },
        agentCmdOverrides: { claude },
        nativeChatQueueFollowUps: false,
        piBoltProgressObservation: progress
      })
      await window.api.plugins.refresh()
    },
    { claude: buildFakeAgentCommandOverride(claudeCommand), progress: progressObservation }
  )
}

/** Allows Pi-Bolt and its view, then opens a Pi-Bolt chat in the plugin view. */
async function openPiBoltView(
  page: Page,
  standIn: PiBoltStandIn,
  claudeCommand: string,
  progressObservation: boolean,
  options?: { activityTrace?: boolean }
): Promise<Locator> {
  await packPlugin(standIn)
  await configure(page, claudeCommand, progressObservation)
  // Sent, so the next new chat can't reuse it and it stays on Claude.
  const claude = await openNewChat(page)
  await send(page, claude, 'hello')
  await expect(claude.getByText('Stub reply.')).toBeVisible({ timeout: 30_000 })
  const approval = await linkPlugin(page, standIn.pluginDir)
  await approval.getByRole('button', { name: 'Review Agent: Pi-Bolt' }).click()
  const agentDialog = page.getByRole('dialog', { name: 'Allow Pi-Bolt to run an agent?' })
  await agentDialog.getByRole('button', { name: 'Allow agent' }).click()
  const consent = page.getByRole('dialog', { name: 'Let Pi-Bolt draw its own chats?' })
  await expect(consent).toBeVisible()
  await consent.getByRole('button', { name: 'Close' }).click()
  await expect(consent).toBeHidden()
  if (progressObservation && options?.activityTrace) {
    const dialog = await reviewModules(page)
    await dialog.getByRole('checkbox', { name: /^Trajectory history/ }).click()
    await dialog.getByRole('checkbox', { name: /^Activity trace/ }).click()
    await dialog.getByRole('button', { name: 'Allow modules' }).click()
    await expect(dialog).toBeHidden()
    await expect(modulesRow(page)).toContainText('Allowed')
  } else if (progressObservation) {
    await turnModuleOn(page, /^Trajectory history/)
  } else if (options?.activityTrace) {
    await turnModuleOn(page, /^Activity trace/)
  }
  await closeSettings(page)
  const worktreeId = await page.evaluate(() => window.__store?.getState().activeWorktreeId ?? '')
  const chat = await openNewChat(page)
  // Until the new tab is in, the chat on screen is still the Claude one.
  await expect.poll(() => countChatTabs(page, worktreeId)).toBe(2)
  await lookForModels(page, chat)
  const slot = page.locator(SLOT)
  const pending = slot.locator('[data-plugin-chat-view-notice="pending"]')
  await expect(pending).toContainText('Pi-Bolt’s view isn’t allowed yet', { timeout: 30_000 })
  await pending.getByRole('button', { name: 'Review' }).click()
  await expect(consent).toContainText('This code runs as part of the Quirky app.')
  const allow = consent.getByRole('button', { name: 'Allow view' })
  await expect(allow).toBeDisabled()
  await consent
    .getByRole('checkbox', { name: 'I trust this plugin to run as Quirky app code' })
    .click()
  await allow.click()
  await expect(consent).toBeHidden()
  await closeSettings(page)
  await expect(slot).toHaveAttribute('data-plugin-chat-view', /\/pi-bolt$/, { timeout: 30_000 })
  await expect(chatComposer(chat)).toBeVisible({ timeout: 30_000 })
  return chat
}

test.describe('pi-bolt trajectory inspector', () => {
  test('shows live failures with evidence, preserves the draft, and answers tools', async ({
    claudeStub,
    standIn,
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(300_000)
    const chat = await openPiBoltView(page, standIn, claudeStub.command, true)
    await send(page, chat, 'repeat the failing command')
    await expect(chat.getByText('Repeated it.')).toBeVisible({ timeout: 30_000 })
    const region = chat.getByRole('region', { name: 'Trajectory' })
    await expect(region).toContainText('3 failed', { timeout: 30_000 })
    const composer = chatComposer(chat)
    await composer.click()
    await page.keyboard.type('draft survives')
    await region.getByRole('button').first().click()
    const finding = chat.getByRole('button', { name: /identical-failure-retry/ })
    await expect(finding).toBeVisible()
    await finding.click()
    await expect(region.getByText('Evidence:')).toBeVisible()
    await expect(chat.getByText('draft survives')).toBeVisible()
    await capture(page, testInfo, 'trajectory-inspector-open')
    await composer.click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.press('Backspace')
    await expect(chat.locator('.cm-placeholder')).toBeVisible()
    await expect(chatSendButton(chat)).toBeDisabled()
    await send(page, chat, 'inspect the progress')
    await expect(chat.getByText('inspect the progress', { exact: true })).toBeVisible({
      timeout: 30_000
    })
    await expect(chat.getByText('Inspected.')).toBeVisible({ timeout: 30_000 })
    const activity = chat.getByRole('group', { name: 'Tool activity' })
    const outerOpen = await activity.evaluate((el) => el instanceof HTMLDetailsElement && el.open)
    if (!outerOpen) {
      await activity.getByText(/Used 1 other tool/).click()
    }
    await activity.locator('summary', { hasText: 'inspect_progress' }).click()
    const result = activity.locator('pre', { hasText: 'Live progress (read-only)' })
    await expect(result).toBeVisible({ timeout: 30_000 })
    await expect(result).toContainText('identical-failure-retry')
    await chooseFromViewMenu(page, 'menuitemradio', 'Built-in, for this chat')
    await expect(page.locator(PLUGIN_SLOT)).toHaveCount(0)
    await expect(chat.getByText('Inspected.')).toBeVisible()
    await chooseFromViewMenu(page, 'menuitemradio', 'Pi-Bolt')
    await expect(page.locator(PLUGIN_SLOT)).toHaveCount(1, { timeout: 30_000 })
    await expect(region).toContainText('3 failed', { timeout: 30_000 })
  })

  test('chats on without the inspector when observation is off', async ({
    claudeStub,
    standIn,
    quirkyPage: page
  }) => {
    test.setTimeout(300_000)
    const chat = await openPiBoltView(page, standIn, claudeStub.command, false)
    await expect(chat.getByRole('region', { name: 'Trajectory' })).toHaveCount(0)
    await send(page, chat, 'run a command here')
    await expect(chat.getByText('Ran a command here.')).toBeVisible({ timeout: 30_000 })
  })

  test('shows the recovered finding with its evidence when the same command then succeeds', async ({
    claudeStub,
    standIn,
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(300_000)
    const chat = await openPiBoltView(page, standIn, claudeStub.command, true)
    await send(page, chat, 'fail then recover')
    await expect(chat.getByText('Recovered it.')).toBeVisible({ timeout: 30_000 })
    const region = chat.getByRole('region', { name: 'Trajectory' })
    await expect(region).toContainText('3 failed', { timeout: 30_000 })
    await expect(region).toContainText('1 recovered')
    await region.getByRole('button').first().click()
    const finding = chat.getByRole('button', { name: /identical-failure-retry \(recovered/ })
    await expect(finding).toBeVisible()
    await finding.click()
    await expect(region.getByText(/Showing 3 of 3 evidence events/)).toBeVisible()
    await capture(page, testInfo, 'trajectory-inspector-recovered')
  })

  test('pages deep evidence to the exact call, compares findings, and clears on revocation', async ({
    claudeStub,
    standIn,
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(300_000)
    const chat = await openPiBoltView(page, standIn, claudeStub.command, true)
    await send(page, chat, 'hammer the failing command thirty times')
    await expect(chat.getByText('Repeated it many times.')).toBeVisible({ timeout: 30_000 })
    const region = chat.getByRole('region', { name: 'Trajectory' })
    await expect(region).toContainText('30 failed', { timeout: 30_000 })
    const composer = chatComposer(chat)
    await composer.click()
    await page.keyboard.type('draft during deep paging')
    await region.getByRole('button').first().click()
    const finding = chat.getByRole('button', { name: /identical-failure-retry/ })
    await expect(finding).toBeVisible()
    await finding.first().click()
    await expect(region.getByText('Showing 6 of 30 evidence events.')).toBeVisible({
      timeout: 30_000
    })
    await expect(region).toContainText(
      /Selected call pi-1-1: agent · command · failed · at \d+ · attempt 1:1 · revision unknown · input fingerprint [0-9a-f]{64}/
    )
    await region.getByRole('button', { name: 'Show more evidence' }).click()
    await region.getByRole('button', { name: 'Show more evidence' }).click()
    await expect(region.getByText('Showing 18 of 30 evidence events.')).toBeVisible()
    const next = region.getByRole('button', { name: 'Next call' })
    for (let step = 0; step < 11; step += 1) {
      await next.click()
    }
    await expect(region).toContainText(/Selected call pi-1-12: .*attempt 1:12 · revision unknown/)
    await expect(chat.getByText('draft during deep paging')).toBeVisible()
    await capture(page, testInfo, 'trajectory-inspector-deep')
    await composer.click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.press('Backspace')
    await send(page, chat, 'hammer the failing command thirty times')
    await expect.poll(() => chat.getByText('Repeated it many times.').count()).toBe(2)
    await expect(chat.getByText('Repeated it many times.').last()).toBeVisible({
      timeout: 30_000
    })
    await expect(region).toContainText('60 failed', { timeout: 30_000 })
    const firstFinding = finding.first()
    await expect(firstFinding).toBeVisible()
    if ((await firstFinding.getAttribute('aria-expanded')) !== 'true') {
      await firstFinding.click()
    }
    await region.locator('select').selectOption({ index: 1 })
    await expect(region.getByText(/first divergence at step 1:/)).toBeVisible()
    await expect(region).toContainText('Common evidence: 0')
    await expect(region).toContainText('Based on published evidence only.')
    await composer.click()
    await page.keyboard.type('draft at revocation')
    await page.evaluate(async () => {
      await window.__store?.getState().updateSettings({ piBoltProgressObservation: false })
      await window.api.plugins.refresh()
    })
    await expect(chat.getByRole('region', { name: 'Trajectory' })).toHaveCount(0, {
      timeout: 30_000
    })
    await expect(chat.getByText('draft at revocation')).toBeVisible()
    await composer.click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.press('Backspace')
    await expect(chat.locator('.cm-placeholder')).toBeVisible()
    await send(page, chat, 'run a command here')
    await expect(chat.getByText('Ran a command here.')).toBeVisible({ timeout: 30_000 })
  })

  test('keeps chatting without the inspector after observation is turned off', async ({
    claudeStub,
    standIn,
    quirkyPage: page
  }) => {
    test.setTimeout(300_000)
    const chat = await openPiBoltView(page, standIn, claudeStub.command, true)
    await send(page, chat, 'repeat the failing command')
    await expect(chat.getByText('Repeated it.')).toBeVisible({ timeout: 30_000 })
    const region = chat.getByRole('region', { name: 'Trajectory' })
    await expect(region).toContainText('3 failed', { timeout: 30_000 })
    await page.evaluate(async () => {
      await window.__store?.getState().updateSettings({ piBoltProgressObservation: false })
      await window.api.plugins.refresh()
    })
    await send(page, chat, 'run a command here')
    await expect(chat.getByText('Ran a command here.')).toBeVisible({ timeout: 30_000 })
    await expect(chat.getByRole('region', { name: 'Trajectory' })).toHaveCount(0, {
      timeout: 30_000
    })
  })
  // Controlled stand-in only: these navigations drive the real host observer, recovery
  // boundary and settings wiring against scripted tool calls. They are synthetic fixtures,
  // never measured live-session evidence, and the stand-in cannot produce host check-plan
  // evidence, so checkpoint scope verdicts are covered by the unit suites instead.
  test('shows boundary-time guidance as a chat status, then stays silent after opt-out', async ({
    claudeStub,
    standIn,
    quirkyPage: page
  }, testInfo) => {
    test.setTimeout(300_000)
    const chat = await openPiBoltView(page, standIn, claudeStub.command, true)
    await page.evaluate(async () => {
      await window.__store?.getState().updateSettings({ piBoltProgressAdvice: true })
      await window.api.plugins.refresh()
    })
    await send(page, chat, 'repeat the failing command')
    await expect(chat.getByText('Repeated it.')).toBeVisible({ timeout: 30_000 })
    const guidance = chat.getByText(/Progress guidance: the same command keeps failing/)
    await expect(guidance).toBeVisible({ timeout: 30_000 })
    await expect(guidance).toContainText('Try a different approach instead of repeating this one.')
    await capture(page, testInfo, 'pi-progress-boundary-guidance')
    // Opt out through the real Settings switch: turning observation off there clears
    // advice and recovery together, exactly as a person opting out would. Setting the
    // observation flag alone would leave advice enabled by priority.
    await page.evaluate(() => {
      const store = window.__store?.getState()
      store?.openSettingsTarget({
        pane: 'chat',
        repoId: null,
        sectionId: 'chat-progress-observation'
      })
      store?.openSettingsPage()
    })
    const observeSwitch = page.getByRole('switch', {
      name: 'Toggle Pi-Bolt progress observation'
    })
    await expect(observeSwitch).toBeVisible({ timeout: 10_000 })
    await expect(observeSwitch).toBeChecked()
    await observeSwitch.click()
    await expect(observeSwitch).not.toBeChecked()
    await expect(
      page.getByRole('switch', { name: 'Toggle Pi-Bolt progress advice' })
    ).not.toBeChecked()
    await expect
      .poll(async () => {
        const settings = await page.evaluate(async () => window.api.settings.get())
        return [
          settings.piBoltProgressObservation,
          settings.piBoltProgressAdvice,
          settings.piBoltProgressRecovery
        ]
      })
      .toEqual([false, false, false])
    await closeSettings(page)
    // The inspector must be gone before the next send, not merely absent afterwards.
    await expect(chat.getByRole('region', { name: 'Trajectory' })).toHaveCount(0, {
      timeout: 30_000
    })
    await send(page, chat, 'repeat the failing command')
    await expect.poll(() => chat.getByText('Repeated it.').count()).toBe(2)
    await expect(chat.getByText('Repeated it.').last()).toBeVisible({ timeout: 30_000 })
    await expect(guidance).toHaveCount(1)
    await expect(chat.getByRole('region', { name: 'Trajectory' })).toHaveCount(0, {
      timeout: 30_000
    })
    await capture(page, testInfo, 'pi-progress-opt-out')
  })

  test.describe('unsupported older peer', () => {
    test.use({ standInVersion: '1.4.0' })

    test('refuses the unsupported Pi-Bolt build in the picker and keeps the selected agent', async ({
      claudeStub,
      standIn,
      quirkyPage: page
    }) => {
      test.setTimeout(300_000)
      await packPlugin(standIn)
      await configure(page, claudeStub.command, true)
      await linkPlugin(page, standIn.pluginDir)
      await allowAgent(page, standIn)
      await closeSettings(page)
      const chat = await openNewChat(page)
      const picker = await openModelPicker(page, chat)
      await picker.getByRole('button', { name: 'Unavailable' }).click()
      const refused = picker.getByRole('radio', { name: /^Pi-Bolt/ })
      await expect(refused).toBeVisible()
      await expect(refused).toHaveAttribute('aria-disabled', 'true')
      await expect(picker).toContainText(/Pi-Bolt 1\.4\.0 on .+ isn’t supported/)
      await page.keyboard.press('Escape')
      await expect(picker).toBeHidden()
      await send(page, chat, 'hello there')
      await expect(chat.getByText('Stub reply.')).toBeVisible({ timeout: 30_000 })
      await expect(chat.getByText(/Live progress \(read-only\)/)).toHaveCount(0)
      await expect(chat.getByRole('region', { name: 'Trajectory' })).toHaveCount(0)
    })
  })

  test.describe('supported but unqualified build', () => {
    test.use({ standInVersion: '1.8.0' })

    test('shows the untested notice', async ({ claudeStub, standIn, quirkyPage: page }) => {
      test.setTimeout(300_000)
      const chat = await openPiBoltView(page, standIn, claudeStub.command, true)
      await send(page, chat, 'hello there')
      await expect(chat.getByText('Stand-in reply to: hello there')).toBeVisible({
        timeout: 30_000
      })
      await expect(
        chat.getByText(
          /Trajectory history is off because Quirky hasn’t tested Pi-Bolt 1\.8\.0 on darwin-arm64\./
        )
      ).toBeVisible()
    })
  })

  test.describe('managed comparison projection', () => {
    // Observe traces run on a build with a committed report, as in the cost spec.
    test.use({ standInPlatform: 'linux-x64' })

    async function openSeedChat(page: Page): Promise<Locator> {
      const chat = await openNewChat(page, 'Pi-Bolt', async (launcher) => {
        await expect(
          launcher.getByRole('button', { name: 'Pi-Bolt', exact: true })
        ).toHaveAttribute('aria-pressed', 'true')
      })
      await expect(chat.getByRole('button', { name: /^Model and effort: Pi-Bolt/ })).toBeVisible({
        timeout: 30_000
      })
      await expect(page.locator(PLUGIN_SLOT)).toHaveCount(1, { timeout: 30_000 })
      await expect(chatComposer(chat)).toBeVisible({ timeout: 30_000 })
      return chat
    }

    test('projects a user-requested comparison into the inspector without a model turn', async ({
      claudeStub,
      standIn,
      quirkyPage: page
    }, testInfo) => {
      test.setTimeout(300_000)
      const chat = await openPiBoltView(page, standIn, claudeStub.command, true, {
        activityTrace: true
      })
      const worktreeId = await page.evaluate(
        () => window.__store?.getState().activeWorktreeId ?? ''
      )
      await observeProject(page, worktreeId)
      await send(page, chat, 'repeat the failing command')
      await expect(chat.getByText('Repeated it.')).toBeVisible({ timeout: 30_000 })
      const fixed = await openSeedChat(page)
      await send(page, fixed, 'fail, fix, then pass')
      await expect(fixed.getByText('Fixed and passed.')).toBeVisible({ timeout: 30_000 })
      const observingScope = () =>
        page.evaluate(async () => {
          const response = await window.api.runtime.call({
            method: 'traceObservation.status',
            params: {}
          })
          if (!response.ok) {
            return null
          }
          const result = response.result as {
            scopes?: {
              state?: string
              project?: string
              agent?: string
              stored?: { events?: number } | null
            }[]
          }
          const scope = result.scopes?.find((entry) => entry.state === 'observing')
          return scope
            ? {
                project: scope.project ?? '',
                agent: scope.agent ?? '',
                events: scope.stored?.events ?? 0
              }
            : null
        })
      const readAttempts = (target: { project: string; agent: string }) =>
        page.evaluate(async (scopeTarget) => {
          const response = await window.api.runtime.call({
            method: 'traceObservation.read',
            params: { project: scopeTarget.project, agent: scopeTarget.agent, limit: 256 }
          })
          if (!response.ok) {
            return { attempts: [], refusal: response.error?.code ?? 'unknown' }
          }
          const result = response.result as {
            status?: string
            reason?: string
            events?: {
              scope?: { run?: string; attempt?: string }
              type?: string
              phase?: string
              outcome?: string
              file?: string | { unknown: string }
            }[]
          }
          if (result.status !== 'page' || !result.events) {
            return { attempts: [], refusal: result.reason ?? result.status ?? 'unknown' }
          }
          const byAttempt = new Map<
            string,
            {
              run: string
              attempt: string
              successes: number
              failures: number
              editAfterFailure: boolean
              lastOutcome: string
            }
          >()
          for (const event of result.events) {
            const run = event.scope?.run ?? ''
            const attempt = event.scope?.attempt ?? ''
            if (run === '' || attempt === '') {
              continue
            }
            const key = `${run}:${attempt}`
            const entry = byAttempt.get(key) ?? {
              run,
              attempt,
              successes: 0,
              failures: 0,
              editAfterFailure: false,
              lastOutcome: ''
            }
            if (event.type === 'tool' && event.phase === 'ended' && event.outcome === 'success') {
              entry.successes += 1
            }
            if (event.type === 'tool' && event.phase === 'ended' && event.outcome === 'failure') {
              entry.failures += 1
            }
            if (typeof event.outcome === 'string') {
              entry.lastOutcome = event.outcome
            }
            if (event.type === 'edit' && entry.failures > 0 && typeof event.file === 'string') {
              entry.editAfterFailure = true
            }
            byAttempt.set(key, entry)
          }
          return {
            attempts: [...byAttempt.values()].map(
              ({ run: r, attempt: a, successes, failures, editAfterFailure, lastOutcome }) => ({
                run: r,
                attempt: a,
                successes,
                failures,
                editAfterFailure,
                finalPass: failures > 0 && lastOutcome === 'success'
              })
            ),
            refusal: null
          }
        }, target)
      const initialScope = await observingScope()
      if (!initialScope || initialScope.project === '' || initialScope.agent === '') {
        throw new Error('observing scope missing')
      }
      const scopeTarget = { project: initialScope.project, agent: initialScope.agent }
      // Non-acting readiness on evidenced entries: both seeded failures ingested, and the
      // fix attempt carries a known-file edit after its failure plus a final passing command.
      await expect
        .poll(
          async () => {
            const entries = (await readAttempts(scopeTarget)).attempts
            const failing = entries.filter((entry) => entry.failures > 0)
            return failing.length >= 2 &&
              failing.some((entry) => entry.editAfterFailure && entry.finalPass)
              ? 1
              : 0
          },
          { timeout: 120_000 }
        )
        .toBe(1)
      const beforeRead = await readAttempts(scopeTarget)
      expect(
        beforeRead.refusal,
        `trace read before seeded turn: ${beforeRead.refusal ?? 'ok'}`
      ).toBeNull()
      const before = beforeRead.attempts
      const caller = await openSeedChat(page)
      await send(page, caller, 'run a command here')
      await expect(caller.getByText('Ran a command here.')).toBeVisible({ timeout: 30_000 })
      await expect
        .poll(
          async () => {
            const entries = (await readAttempts(scopeTarget)).attempts
            const freshNow = entries.filter(
              (entry) =>
                !before.some((seen) => seen.run === entry.run && seen.attempt === entry.attempt)
            )
            return freshNow.length === 1 && (freshNow[0]?.successes ?? 0) > 0 ? 1 : 0
          },
          { timeout: 120_000 }
        )
        .toBe(1)
      const afterRead = await readAttempts(scopeTarget)
      expect(
        afterRead.refusal,
        `trace read after seeded turn: ${afterRead.refusal ?? 'ok'}`
      ).toBeNull()
      const after = afterRead.attempts
      const fresh = after.filter(
        (entry) => !before.some((seen) => seen.run === entry.run && seen.attempt === entry.attempt)
      )
      expect(
        fresh,
        `fresh=${fresh.length} before=${before.length} after=${after.length}`
      ).toHaveLength(1)
      const unrelated = fresh[0]
      if (!unrelated) {
        throw new Error('unrelated control missing')
      }
      expect(
        unrelated.successes,
        `unrelated successes=${unrelated.successes} failures=${unrelated.failures}`
      ).toBeGreaterThan(0)
      expect(unrelated.failures, `unrelated failures=${unrelated.failures}`).toBe(0)
      const composer = chatComposer(caller)
      await composer.click()
      await page.keyboard.type('draft before comparing')
      await page.keyboard.press('ControlOrMeta+A')
      await page.keyboard.press('Backspace')
      const promptsBefore = standIn.prompts().length
      await send(
        page,
        caller,
        `compare the failed and passing runs ${unrelated.run} ${unrelated.attempt}`
      )
      await expect(caller.getByText('Compared them.')).toBeVisible({ timeout: 60_000 })
      expect(standIn.prompts()).toHaveLength(promptsBefore + 1)
      const region = caller.getByRole('region', { name: 'Trajectory' })
      await expect(region).toBeVisible({ timeout: 30_000 })
      await composer.click()
      await page.keyboard.type('draft during comparison')
      await region.getByRole('button').first().click()
      const historical = region.getByRole('button', { name: /Historical comparison/ })
      await expect(historical).toBeVisible({ timeout: 30_000 })
      await historical.click()
      await expect(region).toContainText('From your last compare_runs request')
      await expect(region).toContainText(/common steps/)
      await expect(region).toContainText(/First divergence at left/)
      expect(standIn.prompts()).toHaveLength(promptsBefore + 1)
      await expect(caller.getByText('draft during comparison')).toBeVisible()
      await capture(page, testInfo, 'trajectory-comparison-projection')
      await chooseFromViewMenu(page, 'menuitemradio', 'Built-in, for this chat')
      await expect(page.locator(PLUGIN_SLOT)).toHaveCount(0)
      await chooseFromViewMenu(page, 'menuitemradio', 'Pi-Bolt')
      await expect(page.locator(PLUGIN_SLOT)).toHaveCount(1, { timeout: 30_000 })
      await region.getByRole('button').first().click()
      await expect(region.getByRole('button', { name: /Historical comparison/ })).toBeVisible({
        timeout: 30_000
      })
      expect(standIn.prompts()).toHaveLength(promptsBefore + 1)
      const scope = await observingScope()
      if (!scope || scope.project === '' || scope.agent === '') {
        throw new Error('observing scope missing')
      }
      await page.evaluate(
        async (target) => {
          const response = await window.api.runtime.call({
            method: 'traceObservation.stop',
            params: target
          })
          if (!response.ok) {
            throw new Error('traceObservation.stop failed')
          }
        },
        { project: scope.project, agent: scope.agent }
      )
      await expect(region.getByRole('button', { name: /Historical comparison/ })).toHaveCount(0, {
        timeout: 30_000
      })
      await expect(region).toBeVisible()
      await expect(caller.getByText('draft during comparison')).toBeVisible()
      await composer.click()
      await page.keyboard.press('ControlOrMeta+A')
      await page.keyboard.press('Backspace')
      const ranBefore = await caller.getByText('Ran a command here.').count()
      await send(page, caller, 'run a command here')
      await expect(caller.getByText('Ran a command here.')).toHaveCount(ranBefore + 1, {
        timeout: 30_000
      })
      expect(standIn.prompts().at(-1)).toBe('run a command here')
      expect(standIn.prompts()).toHaveLength(promptsBefore + 2)
    })
  })
})
