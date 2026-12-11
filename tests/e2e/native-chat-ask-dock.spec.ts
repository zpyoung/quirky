import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Page } from '@stablyai/playwright-test'
import { QUIRKY_AGENT_SESSION_ID_ENV } from '../../src/shared/agent-session-caller-env'
import { ASK_SURFACE_CLIENT_CAPABILITY } from '../../src/shared/fork-ask-question-tool/ask-question-capability'
import { nativeChatAskPaneKey } from '../../src/shared/fork-ask-question-tool/native-chat-ask-pane'
import {
  createStructuredAgentSessionId,
  structuredAgentSessionCreateParams
} from '../../src/shared/structured-agent-session-create'
import { createStructuredAgentSessionOperationId } from '../../src/shared/structured-agent-session-mutation'
import { structuredAgentSessionSendBody } from '../../src/shared/structured-agent-session-send-mutation'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { chatSendButton } from './helpers/native-chat-view'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient
} from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { expect } from './helpers/quirky-app'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, SUPPORTED, test } from './helpers/structured-claude-stub'
import { waitForActivePaneHookDescriptor, waitForActiveTerminalManager } from './helpers/terminal'

const execFileAsync = promisify(execFile)
const NO_IDENTITY_REASON =
  'no attached UI: set QUIRKY_PANE_KEY, QUIRKY_TERMINAL_HANDLE, QUIRKY_WORKTREE_ID, or QUIRKY_WORKSPACE_ID'
const NO_CHAT_SURFACE_REASON =
  "no Quirky desktop window or phone is open to show this chat's question"
const visibleChat = (page: Page) => page.locator('[data-native-chat-root="true"]:visible')
const answerField = (page: Page, question: string) =>
  page.getByRole('textbox', { name: question, exact: true, includeHidden: true })

function ownerAskCli(profile: string, home: string) {
  const ask = async (env: NodeJS.ProcessEnv, ...args: string[]): Promise<unknown[]> => {
    const { stdout } = await execFileAsync(
      process.execPath,
      [join(process.cwd(), 'out', 'cli', 'index.js'), 'ask', ...args],
      { env: { HOME: home, QUIRKY_USER_DATA_PATH: profile, ...env }, timeout: 20_000 }
    )
    return stdout
      .trim()
      .split('\n')
      .map((line): unknown => JSON.parse(line))
  }
  return {
    register: (question: string, env: NodeJS.ProcessEnv = {}) =>
      ask(
        env,
        '--spec',
        JSON.stringify({ questions: [{ id: 'word', type: 'text', question }] }),
        '--chunk-ms',
        '1'
      ),
    wait: (askId: string) => ask({}, 'wait', '--id', askId, '--chunk-ms', '5000'),
    cancel: (askId: string) => ask({}, 'cancel', '--id', askId)
  }
}

function registeredId([receipt]: unknown[]): string {
  if (
    typeof receipt !== 'object' ||
    receipt === null ||
    !('status' in receipt) ||
    receipt.status !== 'registered' ||
    !('askId' in receipt) ||
    typeof receipt.askId !== 'string'
  ) {
    throw new Error(`Expected an owner registration receipt, got ${JSON.stringify(receipt)}`)
  }
  return receipt.askId
}

async function chatTab(page: Page, worktreeId: string, sessionId: string) {
  let tabId: string | undefined
  await expect
    .poll(
      async () => {
        tabId = await page.evaluate(
          ({ worktreeId, sessionId }) =>
            window.__store
              ?.getState()
              .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
          { worktreeId, sessionId }
        )
        return tabId
      },
      { timeout: 30_000 }
    )
    .toBeTruthy()
  return page.locator(`[data-testid="sortable-tab"][data-tab-id="${tabId}"]`)
}

async function startFixtureChat(page: Page, worktreeId: string, marker: string): Promise<string> {
  const sessionId = await createChatOnHost(page, worktreeId)
  await (await chatTab(page, worktreeId, sessionId)).click()
  await visibleChat(page).locator('[data-composer-mode="chat"]').getByRole('textbox').click()
  await page.keyboard.type(marker)
  await chatSendButton(visibleChat(page)).click()
  await expect(visibleChat(page).getByText('Stub reply.', { exact: true })).toBeVisible({
    timeout: 30_000
  })
  return sessionId
}

test('a native CLI ask has one dock per viewer, cannot move lanes, and retires with its chat', async ({
  quirkyPage: owner,
  electronApp,
  claudeStub
}, testInfo) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  test.setTimeout(120_000)
  await waitForSessionReady(owner)
  const worktreeId = await waitForActiveWorktree(owner)
  await ensureTerminalVisible(owner)
  await waitForActiveTerminalManager(owner)
  const { paneKey } = await waitForActivePaneHookDescriptor(owner)
  await owner.evaluate(
    (command) =>
      window.__store!.getState().updateSettings({ agentCmdOverrides: { claude: command } }),
    buildFakeAgentCommandOverride(claudeStub.command)
  )
  const ownerMarker = 'Fixture chat A owns the ask'
  const otherMarker = 'Fixture chat B has no ask'
  const sessionId = await startFixtureChat(owner, worktreeId, ownerMarker)
  const otherSessionId = await startFixtureChat(owner, worktreeId, otherMarker)
  const { home, profile } = await electronApp.evaluate(({ app }) => ({
    home: app.getPath('home'),
    profile: app.getPath('userData')
  }))
  const cli = ownerAskCli(profile, home)
  const question = 'What is the fixture word?'
  const stale = createStructuredAgentSessionId('claude', randomUUID)
  for (const env of [{}, { [QUIRKY_AGENT_SESSION_ID_ENV]: stale }]) {
    expect(await cli.register(question, env)).toEqual([
      { status: 'unavailable', reason: NO_IDENTITY_REASON }
    ])
  }
  await expect(answerField(owner, question)).toHaveCount(0)

  const paired = await launchPairedElectronClient(
    await createRuntimeDesktopPairingOffer(owner),
    testInfo,
    'Native ask owner'
  )
  try {
    const viewer = paired.page
    await viewer
      .locator(
        `[data-worktree-sidebar] [role="option"][data-worktree-id=${JSON.stringify(worktreeId)}] [data-worktree-card-surface]`
      )
      .click({ timeout: 30_000 })
    const otherTab = await chatTab(viewer, worktreeId, otherSessionId)
    await otherTab.click()
    await expect(
      visibleChat(viewer)
        .getByRole('region', { name: 'Turn' })
        .getByText(otherMarker, { exact: true })
    ).toBeVisible()

    // A live terminal still works as a fallback without a chat claim.
    const terminalAsk = registeredId(
      await cli.register('Fixture terminal control?', { QUIRKY_PANE_KEY: paneKey })
    )
    const snapshot = () =>
      owner.evaluate(() => window.api.runtime.call({ method: 'ask.snapshot', params: {} }))
    expect(await snapshot()).toMatchObject({
      ok: true,
      result: { asks: [{ askId: terminalAsk, paneKey }] }
    })
    await cli.cancel(terminalAsk)

    const claim = { [QUIRKY_AGENT_SESSION_ID_ENV]: sessionId, QUIRKY_PANE_KEY: paneKey }
    const askId = registeredId(await cli.register(question, claim))
    expect(await snapshot()).toMatchObject({
      ok: true,
      result: { asks: [{ askId, paneKey: nativeChatAskPaneKey(sessionId), worktreeId }] }
    })
    const otherHostAnswer = await viewer.evaluate(
      (id) =>
        window.api.runtime.call({
          method: 'ask.answer',
          params: {
            askId: id,
            answers: { word: { value: 'wrong host', source: 'input' } },
            skipped: []
          }
        }),
      askId
    )
    expect(otherHostAnswer).toMatchObject({ ok: true, result: { committed: false } })
    await expect(answerField(owner, question)).toHaveCount(0)
    await expect(answerField(viewer, question)).toHaveCount(0)

    const ownerTab = await chatTab(owner, worktreeId, sessionId)
    const pairedOwnerTab = await chatTab(viewer, worktreeId, sessionId)
    await ownerTab.click()
    await pairedOwnerTab.click()
    for (const page of [owner, viewer]) {
      await expect(
        visibleChat(page)
          .getByRole('region', { name: 'Turn' })
          .getByText(ownerMarker, { exact: true })
      ).toBeVisible()
      await expect(
        visibleChat(page).getByRole('textbox', { name: question, exact: true })
      ).toBeVisible()
      await expect(answerField(page, question)).toHaveCount(1)
    }
    const screenshot = testInfo.outputPath('appearance-screenshots', 'native-chat-ask-dock.png')
    await visibleChat(viewer).screenshot({ path: screenshot })

    await otherTab.click()
    await expect(
      visibleChat(viewer)
        .getByRole('region', { name: 'Turn' })
        .getByText(otherMarker, { exact: true })
    ).toBeVisible()
    await expect(answerField(viewer, question)).toHaveCount(0)
    await pairedOwnerTab.click()
    const value = 'indigo'
    await answerField(viewer, question).fill(value)
    await visibleChat(viewer).getByRole('button', { name: 'Submit', exact: true }).click()
    expect(await cli.wait(askId)).toMatchObject([
      { askId, status: 'answered', answers: { word: { value, source: 'input' } }, skipped: [] }
    ])
    await expect(answerField(viewer, question)).toHaveCount(0)
    await expect(answerField(owner, question)).toHaveCount(0)

    const closingQuestion = 'Which fixture question is retired?'
    const closingId = registeredId(await cli.register(closingQuestion, claim))
    await expect(answerField(viewer, closingQuestion)).toBeVisible()
    await ownerTab.locator('[data-tab-close-button]').click()
    await expect(ownerTab).toHaveCount(0)
    expect(await cli.wait(closingId)).toMatchObject([
      {
        askId: closingId,
        status: 'unavailable',
        reason: 'the pane that asked was closed',
        answers: {}
      }
    ])
    expect(
      await owner.evaluate(
        (id) =>
          window.api.runtime.call({
            method: 'ask.answer',
            params: {
              askId: id,
              answers: { word: { value: 'too late', source: 'input' } },
              skipped: []
            }
          }),
        closingId
      )
    ).toMatchObject({ ok: true, result: { committed: false } })
    await expect(answerField(viewer, closingQuestion)).toHaveCount(0)
    await expect(answerField(owner, closingQuestion)).toHaveCount(0)
    expect(
      await cli.register(closingQuestion, { [QUIRKY_AGENT_SESSION_ID_ENV]: sessionId })
    ).toEqual([{ status: 'unavailable', reason: NO_IDENTITY_REASON }])
    expect(await snapshot()).toMatchObject({ ok: true, result: { asks: [] } })
  } finally {
    await paired.dispose()
  }
})

test('a windowless owner refuses a verified chat ask with only the older surface capability', async ({
  claudeStub,
  testRepoPath
}) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  test.setTimeout(120_000)
  const host = await launchHeadlessPairedRuntimeHost({
    pairingScope: 'mobile',
    initialSettings: {
      agentCmdOverrides: { claude: buildFakeAgentCommandOverride(claudeStub.command) }
    }
  })
  const older = pairMobileClient(host.offer, [ASK_SURFACE_CLIENT_CAPABILITY])
  const current = pairMobileClient(host.offer)
  try {
    await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    const sessionId = createStructuredAgentSessionId('claude', randomUUID)
    const created = await host.client.call(
      'agentSession.create',
      structuredAgentSessionCreateParams({
        sessionId,
        worktree: `path:${testRepoPath}`,
        agent: 'claude',
        firstMessage: {
          clientMessageId: createStructuredAgentSessionOperationId(randomUUID),
          body: structuredAgentSessionSendBody('Windowless fixture turn', [])
        },
        randomUuid: randomUUID
      })
    )
    expect(created.result).toMatchObject({ ok: true })
    const home = await host.app.evaluate(({ app }) => app.getPath('home'))
    const cli = ownerAskCli(host.userDataDir, home)
    const question = 'What is the windowless fixture word?'
    const claim = { [QUIRKY_AGENT_SESSION_ID_ENV]: sessionId }
    await expect
      .poll(
        async () => {
          const { result } = await host.client.call('agentSession.history', {
            sessionId,
            direction: 'tail'
          })
          return JSON.stringify(result)
        },
        { timeout: 30_000 }
      )
      .toContain('Stub reply.')
    const unavailable = [{ status: 'unavailable', reason: NO_CHAT_SURFACE_REASON }]
    expect(await cli.register(question, claim)).toEqual(unavailable)

    const oldSocket = await older.openSocket()
    oldSocket.send('old-status', 'status.get', {})
    await expect
      .poll(() => oldSocket.frames.find((frame) => frame.id === 'old-status'))
      .toMatchObject({ ok: true })
    expect(await cli.register(question, claim)).toEqual(unavailable)
    expect((await host.client.call('ask.snapshot')).result).toMatchObject({ asks: [] })

    const currentSocket = await current.openSocket()
    currentSocket.send('current-status', 'status.get', {})
    await expect
      .poll(() => currentSocket.frames.find((frame) => frame.id === 'current-status'))
      .toMatchObject({ ok: true })
    const askId = registeredId(await cli.register(question, claim))
    expect((await host.client.call('ask.snapshot')).result).toMatchObject({
      asks: [{ askId, paneKey: nativeChatAskPaneKey(sessionId) }]
    })
    await cli.cancel(askId)
  } finally {
    current.dispose()
    older.dispose()
    await host.dispose()
  }
})
