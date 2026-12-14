// The connected journey's steps on the signed packaged app: the real install and consent, a temporary
// git repository, the avatar's chat, holds answered from a really paired phone, and a relaunch on the
// same profile. Every step acts through the app's own UI or the host calls its renderer makes; no
// store is written and no approval is skipped.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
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
import { chatComposer, chatSendButton, chatStopButton } from '../helpers/native-chat-view'
import type { PairedMobileClient } from '../helpers/paired-mobile-client'
import {
  JourneyMessagesProvider,
  journeyMarker,
  type JourneyRequest
} from './journey-messages-provider'
import { requireMercuryChoice } from './signed-mercury-choice'
import { MERCURY_SUPERVISOR_AGENT } from '../../../src/shared/mercury-profiles'
import { call, openAvatarSettings } from './signed-migration-steps'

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
      for (const cleanup of state.cleanups.splice(0).toReversed()) {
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
  const engine = page.locator('#avatar-engine')
  await engine.click()
  await page.getByRole('option', { name: 'Mercury (preview)' }).click()
  await page
    .getByRole('dialog', { name: 'Run the avatar on Mercury?' })
    .getByRole('button', { name: 'Switch to Mercury' })
    .click()
  await expect(engine).toContainText('Mercury', { timeout: 15_000 })
  const profile = page.getByTestId('mercury-profile-avatar')
  await connectProfile(profile)
  if (run) {
    await turnAvatarOn(page)
  }
  return profile
}

/** Your switch turns the avatar on, and the host itself is seen running its chat on Mercury. */
export async function turnAvatarOn(page: Page): Promise<void> {
  const enabled = page.locator('#avatar-enabled')
  if (!(await enabled.isChecked())) {
    await expect(enabled).toBeEnabled({ timeout: 15_000 })
    await enabled.click()
    await expect
      .poll(() => avatarSwitchState(page, enabled), {
        timeout: 30_000,
        message: 'turning the avatar on'
      })
      .toBe('on')
  }
  // the saved switch is not the proof: the host itself runs the avatar's chat on Mercury
  await expect
    .poll(
      async () => {
        const state = await call(page, 'avatar.state', {})
        const session =
          typeof state === 'object' && state !== null ? Reflect.get(state, 'session') : null
        return typeof session === 'object' && session !== null
          ? { status: Reflect.get(session, 'status'), engine: Reflect.get(session, 'engine') }
          : null
      },
      { timeout: 60_000, message: 'the avatar runs on Mercury' }
    )
    .toEqual({ status: 'running', engine: MERCURY_SUPERVISOR_AGENT })
}

/**
 * Waits until the only call the provider has seen is the avatar's briefing, the first turn your
 * switch sent when it turned the avatar on, answered without any tool. What the scenario causes
 * from here is counted after it. Compares a summary only, never a request's text or key.
 */
export async function expectOnlyAvatarBriefing(provider: JourneyMessagesProvider): Promise<void> {
  await expect
    .poll(
      () =>
        provider.requests.map((request) => ({
          briefing: request.typed.startsWith(AVATAR_BRIEFING_OPENING),
          scenario: request.scenario,
          toolResults: request.toolResults.length
        })),
      { timeout: 60_000, message: 'only the avatar briefing reached the provider' }
    )
    .toEqual([{ briefing: true, scenario: null, toolResults: 0 }])
}

const AVATAR_BRIEFING_OPENING = "You are the user's avatar:"

/** Waits until a profile's Memory and skills has its owner's answer, not the loading or down text. */
export async function learningLoaded(learning: Locator): Promise<void> {
  await expect(learning.getByTestId('mercury-learning-features')).toBeVisible({ timeout: 120_000 })
  await expect(learning.getByTestId('mercury-learning-down')).toHaveCount(0)
}

/** 'on', or what Settings and the avatar itself say when it isn't: the alert you would read and
 *  the avatar's status, engine and down reason, never any key or message. */
async function avatarSwitchState(page: Page, enabled: Locator): Promise<string> {
  if (await enabled.isChecked()) {
    return 'on'
  }
  const alert = page.getByTestId('avatar-settings').getByRole('alert')
  const said = (await alert.count()) > 0 ? ((await alert.first().textContent()) ?? '') : null
  const state = await call(page, 'avatar.state', {}).catch((error: unknown) => String(error))
  const session = typeof state === 'object' && state !== null ? Reflect.get(state, 'session') : null
  const avatar =
    typeof session === 'object' && session !== null
      ? {
          status: Reflect.get(session, 'status'),
          engine: Reflect.get(session, 'engine'),
          downReason: Reflect.get(session, 'downReason')
        }
      : state
  return JSON.stringify({ switch: 'off', alert: said, avatar })
}

/** The fixture key and API-charge consent through a profile's own controls, until it runs. */
export async function connectProfile(profile: Locator): Promise<void> {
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
/** Notices the runner's host raises over the chat, which you'd close with their own × button. */
const HOST_NOTICES = ['Phone paired', 'macOS is blocking Quirky notifications']

/** Closes each host notice showing, as you would, and waits until it is gone. */
async function dismissHostNotices(page: Page): Promise<void> {
  for (const title of HOST_NOTICES) {
    const notice = page.locator('[data-sonner-toast]').filter({ hasText: title })
    for (const shown of await notice.all()) {
      if (await shown.isVisible().catch(() => false)) {
        await shown.getByRole('button', { name: 'Close toast' }).click()
      }
    }
    await expect(notice).toHaveCount(0, { timeout: 15_000 })
  }
}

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
        const sent = provider.forScenario(scenario).slice(before)
        const answered = sent.some((request) => request.toolResults.length >= tools)
        return (
          answered &&
          !(await chatStopButton(chat)
            .isVisible()
            .catch(() => false))
        )
      },
      { timeout: 180_000, message: `the avatar never finished the ${scenario} turn` }
    )
    .toBe(true)
  expect(provider.problems, `the provider refused or couldn't script ${scenario}`).toEqual([])
  return provider.forScenario(scenario).slice(before)
}

/**
 * Opens `name`'s Home chat from its sidebar row and pastes `text` as you would, then waits until
 * the provider has answered this turn's request that follows `tools` tool results and the chat
 * has stopped. The bot's instructions name `scenario`, so its turns are found without a marker in
 * what you send. Mercury's prompt to run a tool is answered Allow once, as in the avatar's chat.
 */
export async function sayToBot(
  page: Page,
  provider: JourneyMessagesProvider,
  name: string,
  scenario: string,
  text: string,
  tools: number
): Promise<JourneyRequest[]> {
  const before = provider.forScenario(scenario).length
  await page.getByTestId('bot-row').filter({ hasText: name }).click()
  const chat = page.locator('[data-native-chat-root="true"]').filter({ visible: true }).last()
  await expect(chat).toBeVisible({ timeout: 120_000 })
  await chatComposer(chat).click()
  await page.keyboard.insertText(text)
  await chatSendButton(chat).click()
  const firstLine = text.split('\n')[0] ?? text
  const sent = () =>
    provider
      .forScenario(scenario)
      .slice(before)
      .filter((request) => request.typed.includes(firstLine))
  await expect
    .poll(
      async () => {
        const allow = chat.getByRole('button', { name: 'Allow once', exact: true })
        for (const button of await allow.all()) {
          await button.click().catch(() => {})
        }
        const answered = sent().some((request) => request.toolResults.length >= tools)
        return (
          answered &&
          !(await chatStopButton(chat)
            .isVisible()
            .catch(() => false))
        )
      },
      { timeout: 300_000, message: `${name} never finished the turn you sent` }
    )
    .toBe(true)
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

/** One pipeline's YAML and revision as the pipeline editor reads it. */
export async function pipelineYaml(page: Page, id: string): Promise<string | null> {
  const got = await call(page, 'pipeline.get', { id })
  const pipeline = typeof got === 'object' && got !== null ? Reflect.get(got, 'pipeline') : null
  const raw =
    typeof pipeline === 'object' && pipeline !== null ? Reflect.get(pipeline, 'rawYaml') : null
  return typeof raw === 'string' ? raw : null
}

/** The bot named `name`, as the bots list reports it. */
export async function botNamed(page: Page, name: string): Promise<string> {
  const listed = await call(page, 'bots.list', {})
  const bots = typeof listed === 'object' && listed !== null ? Reflect.get(listed, 'bots') : null
  const match = Array.isArray(bots)
    ? bots.find(
        (bot: unknown) =>
          typeof bot === 'object' && bot !== null && Reflect.get(bot, 'name') === name
      )
    : undefined
  const id = typeof match === 'object' && match !== null ? Reflect.get(match, 'id') : null
  expect(typeof id, `no bot named ${name}`).toBe('string')
  return String(id)
}

/** Opens a bot's settings from its row in the sidebar's bots section. */
export async function openBotSettings(page: Page, name: string): Promise<Locator> {
  await expect(page.getByTestId('bots-section')).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('bot-row').filter({ hasText: name }).click()
  await page.getByRole('button', { name: 'Bot settings' }).click()
  const settings = page.getByTestId('bot-settings')
  await expect(settings).toBeVisible({ timeout: 15_000 })
  return settings
}

/**
 * Moves a bot to Mercury through its settings' preview dialog, connects its profile with the
 * fixture key and accepted API charges, and lets it run work you didn't send, as you would.
 */
export async function putBotOnMercury(page: Page, name: string): Promise<Locator> {
  const settings = await openBotSettings(page, name)
  const profile = settings.getByTestId('mercury-profile-bot')
  await profile.locator('[id^="mercury-engine-"]').click()
  await page.getByRole('option', { name: 'Mercury (preview)' }).click()
  await page
    .getByRole('dialog', { name: `Run ${name} on Mercury?` })
    .getByRole('button', { name: 'Switch to Mercury' })
    .click()
  await connectProfile(profile)
  await switchOn(profile, 'Allow work you didn’t send')
  return profile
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
  const exited = new Promise<void>((resolve) => app.process().once('exit', () => resolve()))
  await app.close()
  await exited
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
