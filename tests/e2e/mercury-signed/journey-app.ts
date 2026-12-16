// The connected journey's steps on the signed packaged app: the real install and consent, a temporary
// git repository, the avatar's chat, holds answered from a really paired phone, and a relaunch on the
// same profile. Every step acts through the app's own UI or the host calls its renderer makes; no
// store is written and no approval is skipped.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import {
  _electron,
  type ElectronApplication,
  type Locator,
  type Page
} from '@stablyai/playwright-test'
import { AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE } from '../../../src/shared/avatar/avatar-agent-contract'
import { avatarFloorPaneKey } from '../../../src/shared/avatar/avatar-floor-pane-key'
import {
  MERCURY_JOURNEY_FIXTURE_KEY,
  MERCURY_JOURNEY_PORT_ENV
} from '../../../src/main/mercury/mercury-journey-provider'
import { expect, type test } from '../helpers/quirky-app'
import { getElectronIsolatedKeychainArgs } from '../helpers/electron-launch-args'
import { closeElectronAppForE2E } from '../helpers/electron-process-shutdown'
import { chatComposer, chatSendButton, chatStopButton } from '../helpers/native-chat-view'
import type { PairedMobileClient } from '../helpers/paired-mobile-client'
import {
  JourneyMessagesProvider,
  journeyMarker,
  type JourneyRequest
} from './journey-messages-provider'
import {
  chooseMercuryEngine,
  connectSignedAvatar,
  requireMercuryChoice
} from './signed-mercury-choice'
import { call, openAvatarSettings } from './signed-migration-steps'
import { botRead } from './journey-tool-result'
import { answerPrompts, homeChatPane, type PromptedBot } from './journey-bot-prompts'
import { dismissHostNotices, turnAvatarOn } from './journey-avatar'

export { expectOnlyAvatarBriefing, learningLoaded, turnAvatarOn } from './journey-avatar'

/** What one journey test shares between its fixtures and its steps. */
export type JourneyState = {
  provider: JourneyMessagesProvider
  profile: { userDataDir: string; env: NodeJS.ProcessEnv }
  cleanups: (() => void)[]
}

export function newJourneyState(): JourneyState {
  return {
    provider: new JourneyMessagesProvider(),
    profile: { userDataDir: '', env: {} },
    cleanups: []
  }
}

/** What a spec on the journey's loopback provider passes to `test.use`: the provider's env for
 *  the app, closed with its cleanups after, and the profile the app runs on. */
export function journeyFixtures(state: JourneyState): Parameters<typeof test.use>[0] {
  return {
    // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks require object destructuring here.
    quirkyAppExtraEnv: async ({}, provideFixture) => {
      await provideFixture(await journeyAppEnv(state))
      await state.provider.close()
      for (let cleanup = state.cleanups.pop(); cleanup; cleanup = state.cleanups.pop()) {
        cleanup()
      }
    },
    // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks require object destructuring here.
    prepareUserData: async ({}, provideFixture) => {
      await provideFixture(async (prepared) => {
        state.profile.userDataDir = prepared.userDataDir
        state.profile.env = prepared.env
      })
    }
  }
}

async function freeLoopbackPort(): Promise<number> {
  const server = createServer()
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close((error) => (error ? reject(error) : resolve(port)))
    })
  })
}

/**
 * The env both launches share: the provider's port, the only thing the hook reads, and one
 * runtime port, so the paired phone reaches the relaunched host at the address it paired with.
 */
export async function journeyAppEnv(state: JourneyState): Promise<Record<string, string>> {
  await state.provider.listen()
  return {
    [MERCURY_JOURNEY_PORT_ENV]: String(state.provider.port),
    QUIRKY_E2E_RUNTIME_WS_PORT: String(await freeLoopbackPort())
  }
}

/**
 * Fails by name unless this checkout's build compiled the journey provider in: the switch's marker
 * sits beside the main bundle that was packaged. Without it the relay would only ever reach
 * Anthropic, so nothing here could run.
 */
export function requireJourneyBuild(): void {
  const marker = path.join(process.cwd(), 'out', 'main', 'QUIRKY_MERCURY_JOURNEY_PROVIDER_MAIN')
  expect(
    existsSync(marker),
    'build the packaged e2e app with QUIRKY_MERCURY_JOURNEY_PROVIDER=main and QUIRKY_E2E_PACKAGE=mercury-signed-qualification'
  ).toBe(true)
  expect(
    process.env.QUIRKY_E2E_PACKAGED_EXECUTABLE,
    'the journey runs only on the packaged app'
  ).toBeTruthy()
}

/** A throwaway git repository with one commit by a fixture identity, removed after the test. */
export function createJourneyRepo(state: JourneyState): { path: string; head: string } {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'quirky-journey-repo-'))
  state.cleanups.push(() => rmSync(repo, { recursive: true, force: true }))
  const git = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Journey Fixture',
        GIT_AUTHOR_EMAIL: 'journey@example.invalid',
        GIT_COMMITTER_NAME: 'Journey Fixture',
        GIT_COMMITTER_EMAIL: 'journey@example.invalid',
        GIT_CONFIG_NOSYSTEM: '1'
      }
    }).trim()
  git('init', '--initial-branch=main', '--quiet')
  writeFileSync(path.join(repo, 'README.md'), '# Journey fixture\n\nIssues get triaged here.\n')
  git('add', 'README.md')
  git('commit', '--quiet', '-m', 'Start the journey fixture')
  return { path: repo, head: git('rev-parse', 'HEAD') }
}

/** Adds the repository the way the Add Repository dialog does, and waits for its sidebar row. */
export async function onboardRepo(page: Page, repoPath: string): Promise<string> {
  const repoId = await page.evaluate(async (repoPath) => {
    const result = await window.api.repos.add({ path: repoPath })
    if ('error' in result) {
      throw new Error(result.error)
    }
    return result.repo.id
  }, repoPath)
  await expect
    .poll(
      () =>
        page.evaluate(
          (repoId) => window.__store?.getState().repos.some((repo) => repo.id === repoId) ?? false,
          repoId
        ),
      { timeout: 30_000, message: 'the onboarded repository never reached the app' }
    )
    .toBe(true)
  await expect(page.getByText(path.basename(repoPath)).first()).toBeVisible({ timeout: 30_000 })
  return repoId
}

/**
 * Installs the pinned release, moves the avatar to Mercury through the preview dialog, stores the
 * fixture key and accepts API charges until the profile reports Ready, then turns the avatar on
 * unless `run` is false. It is turned on last because the runner has no Claude, so it can only
 * start on Mercury.
 */
export async function putAvatarOnMercury(
  page: Page,
  { run = true }: { run?: boolean } = {}
): Promise<Locator> {
  await openAvatarSettings(page)
  await requireMercuryChoice(page)
  await chooseMercuryEngine(page, page.locator('#avatar-engine'), 'Run the avatar on Mercury?')
  const profile = page.getByTestId('mercury-profile-avatar')
  await connectProfile(profile)
  if (run) {
    await turnAvatarOn(page)
  }
  return profile
}

/** The fixture key and API-charge consent through a profile's own controls, until it runs. */
export async function connectProfile(profile: Locator): Promise<void> {
  if ((await profile.getAttribute('data-testid')) === 'mercury-profile-avatar') {
    return connectSignedAvatar(profile, MERCURY_JOURNEY_FIXTURE_KEY)
  }
  await profile.getByLabel('Anthropic API key').fill(MERCURY_JOURNEY_FIXTURE_KEY)
  await profile.getByRole('button', { name: 'Save' }).click()
  await expect(profile).toContainText('A key is stored in the Keychain for this profile only', {
    timeout: 15_000
  })
  await expect(profile).not.toContainText(MERCURY_JOURNEY_FIXTURE_KEY)
  const consent = profile.getByRole('switch', { name: 'Allow API charges' })
  await consent.click()
  await expect(consent).toBeChecked({ timeout: 15_000 })
  await expect(profile.getByTestId('mercury-profile-readiness')).toContainText('Ready', {
    timeout: 180_000
  })
}

/** Sets the limit every profile shares for today, confirming a raise as the dialog asks. */
export async function setSharedDayLimit(page: Page, dollars: string): Promise<void> {
  const shared = page.getByTestId('mercury-spend-shared')
  await shared.scrollIntoViewIfNeeded()
  const day = shared.getByTestId('mercury-spend-period-day')
  await day.getByRole('textbox', { name: 'Today' }).fill(dollars)
  await day.getByRole('button', { name: 'Set limit' }).click()
  const raise = page.getByRole('dialog', { name: 'Raise this limit?' })
  if (await raise.isVisible().catch(() => false)) {
    await raise.getByRole('button', { name: 'Change limit' }).click()
  }
  await expect(day).toContainText(`of $${Number(dollars).toFixed(2)}`, { timeout: 15_000 })
}

/** Turns one of a profile's own switches on and waits for the host to keep it. */
export async function switchOn(scope: Locator, name: string): Promise<void> {
  const control = scope.getByRole('switch', { name })
  await control.scrollIntoViewIfNeeded()
  if (!(await control.isChecked())) {
    await control.click()
  }
  await expect(control).toBeChecked({ timeout: 15_000 })
}

/** The avatar's chat in its sidebar pane, opened from the status bar or its floating button. */
export async function avatarChat(page: Page): Promise<Locator> {
  const pane = page.getByTestId('avatar-pane')
  if (!(await pane.isVisible().catch(() => false))) {
    await page
      .getByTestId('avatar-status-segment')
      .or(page.getByTestId('avatar-floating-button'))
      .first()
      .click()
  }
  const chat = pane.locator('[data-native-chat-root="true"]')
  await expect(chat).toBeVisible({ timeout: 120_000 })
  return chat
}

/**
 * Types `text` to the avatar under `scenario`'s marker and waits until the provider has answered
 * the turn's request that follows `tools` tool results and the chat has stopped. Mercury's own
 * prompt to run a tool is answered Allow once in the chat, as you would; a Quirky change it
 * proposes still waits for its own hold.
 */
export async function sayToAvatar(
  page: Page,
  provider: JourneyMessagesProvider,
  scenario: string,
  text: string,
  tools: number
): Promise<JourneyRequest[]> {
  const chat = await avatarChat(page)
  const before = provider.forScenario(scenario).length
  await dismissHostNotices(page)
  await chatComposer(chat).click()
  await page.keyboard.type(`${journeyMarker(scenario)} ${text}`)
  await chatSendButton(chat).click()
  await expect
    .poll(
      async () => {
        const allow = chat.getByRole('button', { name: 'Allow once', exact: true })
        for (const button of await allow.all()) {
          await button.click().catch(() => {})
        }
        if (provider.problems.length > 0) {
          return 'stopped'
        }
        const sent = provider.forScenario(scenario).slice(before)
        const answered = sent.some((request) => request.toolResults.length >= tools)
        return answered &&
          !(await chatStopButton(chat)
            .isVisible()
            .catch(() => false))
          ? 'finished'
          : 'running'
      },
      { timeout: 180_000, message: `the avatar never finished the ${scenario} turn` }
    )
    .not.toBe('running')
  expect(provider.problems, `the provider refused or couldn't script ${scenario}`).toEqual([])
  return provider.forScenario(scenario).slice(before)
}

/**
 * Opens `bot`'s Home chat from its sidebar row and pastes `text` as you would, then waits until
 * the provider has answered this turn's request that follows `tools` tool results and the chat
 * has stopped. The bot's instructions name `scenario`, so its turns are found without a marker in
 * what you send. Mercury's prompt to run one of the bot's scripted tools is answered Allow once in
 * that chat alone; any other prompt stops the turn's wait at once.
 */
export async function sayToBot(
  page: Page,
  provider: JourneyMessagesProvider,
  bot: PromptedBot,
  scenario: string,
  text: string,
  tools: number
): Promise<JourneyRequest[]> {
  const before = provider.forScenario(scenario).length
  await page.getByTestId('bot-row').filter({ hasText: bot.name }).click()
  const chat = await homeChatPane(page, bot.botId)
  await chatComposer(chat).click()
  await page.keyboard.insertText(text)
  await chatSendButton(chat).click()
  const firstLine = text.split('\n')[0] ?? text
  const sent = () =>
    provider
      .forScenario(scenario)
      .slice(before)
      .filter((request) => request.typed.includes(firstLine))
  const unexpected: string[] = []
  await expect
    .poll(
      async () => {
        unexpected.push(...(await answerPrompts(chat, bot.tools)).unexpected)
        if (provider.problems.length > 0 || unexpected.length > 0) {
          return 'stopped'
        }
        const answered = sent().some((request) => request.toolResults.length >= tools)
        return answered &&
          !(await chatStopButton(chat)
            .isVisible()
            .catch(() => false))
          ? 'finished'
          : 'running'
      },
      { timeout: 300_000, message: `${bot.name} never finished the turn you sent` }
    )
    .not.toBe('running')
  expect(unexpected, `${bot.name} asked to run a tool it isn't scripted to`).toEqual([])
  expect(provider.problems, `the provider refused or couldn't script ${scenario}`).toEqual([])
  return sent()
}

export type PhoneHold = { askId: string; questionId: string; question: string; verified: boolean }

type AskEvent = {
  askId: string
  spec?: { questions?: { id: string; type: string; question: string }[] }
}

/** The avatar's open hold whose text carries `text`, as the paired phone reads the ask registry. */
export async function holdOnPhone(phone: PairedMobileClient, text: string): Promise<PhoneHold> {
  const thread = await phone.call<{ sessionId: string }>('avatar.thread')
  const paneKey = avatarFloorPaneKey(thread.sessionId)
  const box: { hold: PhoneHold | null } = { hold: null }
  await expect
    .poll(
      async () => {
        const { asks } = await phone.call<{ asks: AskEvent[] }>('ask.snapshot', { paneKey })
        for (const ask of asks) {
          const [question, ...rest] = ask.spec?.questions ?? []
          if (
            question?.type === 'confirm' &&
            rest.length === 0 &&
            question.question.includes(text)
          ) {
            box.hold = {
              askId: ask.askId,
              questionId: question.id,
              question: question.question,
              verified:
                question.question.split('\n').at(-1) === AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE
            }
          }
        }
        return box.hold !== null
      },
      { timeout: 60_000, message: `the phone never saw a hold naming ${text}` }
    )
    .toBe(true)
  if (box.hold === null) {
    throw new Error(`no hold names ${text}`)
  }
  return box.hold
}

/** The phone's yes or no to a hold, exactly as its card sends it. */
export function answerOnPhone(
  phone: PairedMobileClient,
  hold: PhoneHold,
  approve: boolean
): Promise<{ ok: boolean; result?: unknown; error?: unknown }> {
  return phone.request('ask.answer', {
    askId: hold.askId,
    answers: { [hold.questionId]: { value: approve, source: 'input' } },
    skipped: []
  })
}

export type ChangeItem = { proposalId: string; status: string; change: string[]; summary: string }
type ChangeEntry = { id: string; kind: string; title: string; status: string; items: ChangeItem[] }

/** Your Mercury change history, as Settings reads it from the host. */
export async function changes(page: Page): Promise<ChangeEntry[]> {
  const listed = await call(page, 'mercuryChanges.list', {})
  const entries =
    typeof listed === 'object' && listed !== null ? Reflect.get(listed, 'entries') : null
  expect(Array.isArray(entries), 'mercuryChanges.list returned no entries').toBe(true)
  return Array.isArray(entries) ? entries : []
}

/** Waits for the newest proposal whose summary or exact change carries `text` to reach `status`. */
export async function proposalSettles(
  page: Page,
  text: string,
  status: string,
  timeout = 60_000
): Promise<ChangeItem> {
  let item: ChangeItem | undefined
  await expect
    .poll(
      async () => {
        item = (await changes(page))
          .flatMap((entry) => entry.items)
          .find((candidate) => [candidate.summary, ...candidate.change].join('\n').includes(text))
        return item?.status
      },
      { timeout, message: `no proposal naming ${text} reached ${status}` }
    )
    .toBe(status)
  if (item === undefined) {
    throw new Error(`no proposal names ${text}`)
  }
  return item
}

/** The stored name of the same bot across owner edits, proposal decisions and restarts. */
export async function botNameById(page: Page, botId: string): Promise<string> {
  return z
    .object({ bot: z.object({ id: z.literal(botId), name: z.string() }) })
    .parse(await call(page, 'bots.get', { botId })).bot.name
}

/** Have the model read the current revision before proposing a rename against that exact revision. */
export async function proposeBotRename(
  page: Page,
  provider: JourneyMessagesProvider,
  scenario: string,
  botId: string,
  name: string
): Promise<void> {
  provider.script(scenario, ({ toolResults }) => {
    if (toolResults.length === 0) {
      return { tool: 'quirky_bot_get', input: { botId } }
    }
    if (toolResults.length === 1) {
      const read = botRead(toolResults[0] ?? '', botId)
      if ('journey' in read) {
        return { text: read.journey }
      }
      return {
        tool: 'quirky_bot_update_propose',
        input: { botId, baseRevision: read.revision, name }
      }
    }
    return { text: `TOOL_RESULT ${toolResults.at(-1) ?? ''}` }
  })
  await sayToAvatar(page, provider, scenario, `Rename the bot to ${name}.`, 2)
}

/** Each bot `bots.list` names, read from the summary's own `bot`: its id and name. */
export async function botsListed(page: Page): Promise<{ id: string; name: string }[]> {
  const bot = z.object({ id: z.string(), name: z.string() })
  const { bots } = z
    .object({ bots: z.array(z.object({ bot })) })
    .parse(await call(page, 'bots.list', {}))
  return bots.map((row) => row.bot)
}

/** The one bot named `name`, as the bots list reports it. */
export async function botNamed(page: Page, name: string): Promise<string> {
  const named = (await botsListed(page)).filter((bot) => bot.name === name)
  expect(named, `exactly one bot named ${name}`).toHaveLength(1)
  return named[0].id
}

/** Opens a bot's settings from its row in the sidebar's bots section, leaving full-page
 *  Settings through its own Back to app control first, as you would. */
export async function openBotSettings(page: Page, name: string): Promise<Locator> {
  const back = page.getByRole('button', { name: 'Back to app' })
  if (await back.isVisible()) {
    await back.click()
    await expect(back).toHaveCount(0)
  }
  await expect(page.getByTestId('bots-section')).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('bot-row').filter({ hasText: name }).click()
  await page.getByRole('button', { name: 'Bot settings' }).click()
  const settings = page.getByTestId('bot-settings')
  await expect(settings).toBeVisible({ timeout: 15_000 })
  return settings
}

/**
 * Moves a bot to Mercury through its settings, as you would, connects its profile with the fixture
 * key and accepted API charges, and lets it run work you didn't send once the host has seen its
 * own owner meter its calls. The proof comes from the owner's verified connection that its
 * memory and skills panel opens, never from a model call, so moving it reaches no provider.
 */
export async function putBotOnMercury(
  page: Page,
  provider: JourneyMessagesProvider,
  name: string
): Promise<Locator> {
  const calls = provider.requests.length
  const settings = await openBotSettings(page, name)
  const profile = settings.getByTestId('mercury-profile-bot')
  await chooseMercuryEngine(
    page,
    profile.locator('[id^="mercury-engine-"]'),
    `Run ${name} on Mercury?`
  )
  await connectProfile(profile)
  const botId = await botNamed(page, name)
  await expect
    .poll(() => botSpendMode(page, botId), {
      timeout: 90_000,
      message: `${name}'s own owner showed it meters its calls`
    })
    .toBe('hard')
  expect(provider.requests.length, `moving ${name} to Mercury called no model`).toBe(calls)
  const unattended = profile.getByRole('switch', { name: 'Allow work you didn’t send' })
  await unattended.scrollIntoViewIfNeeded()
  // the settings summary refreshes every few seconds
  await expect(unattended).toBeEnabled({ timeout: 30_000 })
  await switchOn(profile, 'Allow work you didn’t send')
  return profile
}

/** How the host's spending record meters one bot's own Mercury profile. */
async function botSpendMode(page: Page, botId: string): Promise<unknown> {
  const listed = z
    .object({
      profiles: z.array(z.looseObject({ botId: z.string().nullable(), profileKey: z.string() }))
    })
    .parse(await call(page, 'mercuryProfiles.list', {}))
  const key = listed.profiles.find((profile) => profile.botId === botId)?.profileKey
  const summary = z
    .object({ profiles: z.array(z.looseObject({ profileKey: z.string(), mode: z.string() })) })
    .parse(await call(page, 'mercurySpend.summary', {}))
  return summary.profiles.find((profile) => profile.profileKey === key)?.mode ?? null
}

/** Quits the packaged app and opens it again on the same profile, as reopening it would. */
export async function relaunch(
  state: JourneyState,
  app: ElectronApplication
): Promise<{ app: ElectronApplication; page: Page }> {
  const executablePath = process.env.QUIRKY_E2E_PACKAGED_EXECUTABLE
  if (!executablePath) {
    throw new Error('the journey relaunches only the packaged app')
  }
  const proc = app.process()
  // bounded, and keeps the profile and its daemons for the reopen
  await closeElectronAppForE2E(app)
  expect(proc.exitCode, 'the app quit on its own, not by a forced kill').toBe(0)
  const next = await _electron.launch({
    executablePath,
    args: [...getElectronIsolatedKeychainArgs(), '-ApplePersistenceIgnoreState', 'YES'],
    env: { ...state.profile.env, QUIRKY_E2E_HEADLESS: '1' }
  })
  const page = await next.firstWindow({ timeout: 120_000 })
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(
    () => window.__store?.getState().workspaceSessionReady === true,
    null,
    { timeout: 120_000 }
  )
  return { app: next, page }
}

/** Nothing the provider saw carried another key, and nothing reached it unscripted by mistake. */
export function expectOnlyFixtureCalls(provider: JourneyMessagesProvider): void {
  expect(provider.problems).toEqual([])
  expect(provider.requests.length).toBeGreaterThan(0)
  expect(provider.requests.every((request) => request.apiKey === MERCURY_JOURNEY_FIXTURE_KEY)).toBe(
    true
  )
}
