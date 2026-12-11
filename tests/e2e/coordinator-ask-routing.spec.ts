import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { RuntimeClient } from '../../src/cli/runtime-client'
import { QUIRKY_AGENT_SESSION_ID_ENV } from '../../src/shared/agent-session-caller-env'
import type { AskEnvelope } from '../../src/shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskRegistryEvent } from '../../src/shared/fork-ask-question-tool/ask-question-schema'
import {
  formatQuirkySessionAddress,
  isQuirkySessionId
} from '../../src/shared/quirky-session-address'
import {
  createStructuredAgentSessionId,
  structuredAgentSessionCreateParams
} from '../../src/shared/structured-agent-session-create'
import { createStructuredAgentSessionOperationId } from '../../src/shared/structured-agent-session-mutation'
import { structuredAgentSessionSendBody } from '../../src/shared/structured-agent-session-send-mutation'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { SUPPORTED, test } from './helpers/structured-claude-stub'

const execFileAsync = promisify(execFile)
const messageId = z.object({ id: z.string() })

async function startInertChat(client: RuntimeClient, worktree: string, marker: string) {
  const sessionId = createStructuredAgentSessionId('claude', randomUUID)
  if (!isQuirkySessionId(sessionId)) {
    throw new Error(`Invalid fixture session ID: ${sessionId}`)
  }
  const { result } = await client.call(
    'agentSession.create',
    structuredAgentSessionCreateParams({
      sessionId,
      worktree,
      agent: 'claude',
      firstMessage: {
        clientMessageId: createStructuredAgentSessionOperationId(randomUUID),
        body: structuredAgentSessionSendBody(marker, [])
      },
      randomUuid: randomUUID
    })
  )
  expect(result).toMatchObject({ ok: true })
  await expect
    .poll(
      async () => {
        const history = await client.call('agentSession.history', { sessionId, direction: 'tail' })
        return JSON.stringify(history.result)
      },
      { timeout: 30_000 }
    )
    .toContain('Stub reply.')
  return sessionId
}

function sessionCli(profile: string, home: string, sessionId: string) {
  return async (command: string, ...args: string[]): Promise<unknown> => {
    const { stdout } = await execFileAsync(
      process.execPath,
      [join(process.cwd(), 'out', 'cli', 'index.js'), 'orchestration', command, ...args, '--json'],
      {
        env: {
          HOME: home,
          QUIRKY_USER_DATA_PATH: profile,
          [QUIRKY_AGENT_SESSION_ID_ENV]: sessionId
        },
        timeout: 20_000
      }
    )
    return JSON.parse(stdout)
  }
}

test('a coordinator handoff stays out of the desktop stack live and after renderer reload', async ({
  quirkyPage: page,
  electronApp,
  claudeStub,
  testRepoPath
}, testInfo) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  test.setTimeout(120_000)
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const worktree = `id:${worktreeId}`
  const { home, profile } = await electronApp.evaluate(({ app }) => ({
    home: app.getPath('home'),
    profile: app.getPath('userData')
  }))
  const client = new RuntimeClient(profile, 20_000, null, null)
  await page.evaluate((command) => {
    const store = globalThis.window.__store!.getState()
    return store.updateSettings({
      agentCmdOverrides: { claude: command },
      agentApprovalPolicy: {
        ...store.settings!.agentApprovalPolicy,
        'file-overwrite-delete': 'ask'
      }
    })
  }, buildFakeAgentCommandOverride(claudeStub.command))

  const coordinator = sessionCli(
    profile,
    home,
    await startInertChat(client, worktree, 'Fixture coordinator')
  )
  const other = sessionCli(
    profile,
    home,
    await startInertChat(client, worktree, 'Fixture unrelated coordinator')
  )
  const worker = await startInertChat(client, worktree, 'Fixture worker')
  const createRun = async (cli: typeof coordinator) =>
    z
      .object({ result: z.object({ run: messageId }) })
      .parse(await cli('run-create', '--objective', 'Coordinator routing fixture')).result.run.id
  const run = await createRun(coordinator)
  await createRun(other)
  const {
    result: {
      task: { id: taskId }
    }
  } = z
    .object({ result: z.object({ task: messageId }) })
    .parse(await coordinator('task-create', '--run', run, '--spec', 'Inert ask routing check'))
  const workerAddress = formatQuirkySessionAddress(worker)
  const {
    result: {
      dispatch: { id: dispatchId }
    }
  } = z
    .object({ result: z.object({ dispatch: messageId }) })
    .parse(await coordinator('dispatch', '--run', run, '--task', taskId, '--to', workerAddress))

  const question = 'Which fixture word should the coordinator choose?'
  const cursor = () => page.evaluate(() => globalThis.window.__store?.getState().askWatermark)
  await expect.poll(cursor).toMatchObject({ seq: expect.any(Number), epoch: expect.any(String) })
  // The legacy identity route names this exact active Dispatch, which has no terminal surface.
  const {
    result: { askId }
  } = await client.call<{ askId: string }>('ask.register', {
    requestId: randomUUID(),
    terminalHandle: workerAddress,
    cwd: testRepoPath,
    worktreeId,
    spec: { questions: [{ id: 'word', type: 'text', question }] }
  })
  expect(askId).toMatch(/^ask_/)
  const snapshot = async () =>
    (
      await client.call<{ asks: AskRegistryEvent[]; seq: number; epoch: string }>(
        'ask.snapshot',
        {}
      )
    ).result
  const live = await snapshot()
  expect(live.asks).toMatchObject([
    { askId, origin: 'handoff', paneKey: null, status: 'registered' }
  ])
  // A real ask:set event was applied even though it must not mount a card.
  await expect.poll(cursor).toEqual({ seq: live.seq, epoch: live.epoch })
  const stack = page.getByRole('region', {
    name: 'Request waiting for your answer',
    includeHidden: true
  })
  const handoffField = () =>
    page.getByRole('textbox', { name: question, exact: true, includeHidden: true })
  await expect(stack).toHaveCount(0)
  await expect(handoffField()).toHaveCount(0)

  const wait = async (chunkMs: number) =>
    (await client.call<AskEnvelope>('ask.wait', { askId, chunkMs })).result
  expect(await wait(1)).toMatchObject({ status: 'pending', askId })
  const mail = await coordinator('check', '--run', run, '--all', '--types', 'question')
  expect(mail).toMatchObject({
    ok: true,
    result: {
      runId: run,
      messages: [
        {
          type: 'question',
          from_handle: `dispatch:${dispatchId}`,
          to_handle: `run:${run}`,
          body: expect.stringContaining(question)
        }
      ]
    }
  })
  const {
    result: {
      messages: [{ id: questionId }]
    }
  } = z
    .object({
      result: z.object({ messages: z.tuple([messageId]) })
    })
    .parse(mail)
  const reply = ['--run', run, '--id', questionId, '--body', 'word: indigo']
  await expect(other('reply', ...reply)).rejects.toMatchObject({
    stdout: expect.stringContaining('consumer_fenced')
  })
  expect(await wait(1)).toMatchObject({ status: 'pending', askId })

  const relativePath = 'coordinator-routing-control.txt'
  const controlPath = join(testRepoPath, relativePath)
  await writeFile(controlPath, 'original fixture content')
  const directRequest = client
    .call(
      'files.write',
      { worktree, relativePath, content: 'must not be written' },
      {
        publicContract: true,
        confirm: true
      }
    )
    .catch((error: unknown) => error)
  await expect(stack).toHaveCount(1)
  await expect(stack.getByText('Approval needed', { exact: true })).toBeVisible()
  await expect(handoffField()).toHaveCount(0)
  const beforeReload = await snapshot()
  expect(beforeReload.asks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ askId, origin: 'handoff', paneKey: null }),
      expect.objectContaining({ origin: 'cli', paneKey: null, worktreeId })
    ])
  )
  const approval = beforeReload.asks.find((ask) => ask.origin === 'cli')
  if (!approval) {
    throw new Error('Missing the owner’s direct approval')
  }
  await expect(
    client.call('ask.answer', {
      askId: approval.askId,
      answers: { approve: { value: true, source: 'input' } },
      skipped: []
    })
  ).rejects.toMatchObject({ code: 'unauthorized', data: { reason: 'approval_requires_user' } })
  await expect
    .poll(async () => (await snapshot()).asks)
    .toContainEqual(expect.objectContaining({ askId: approval.askId, status: 'registered' }))

  const needsYouTool = page.locator('[data-rail-tool="needs-you"]')
  const needsYou = page.getByTestId('needs-you-panel')
  const assertNeedsYouIsolation = async () => {
    if (!(await needsYou.isVisible())) {
      await needsYouTool.click()
    }
    const controls = needsYou.locator('[data-needs-you-row][data-item-kind="approval"]')
    await expect(controls).toHaveCount(1)
    await expect(controls.getByRole('button', { name: 'Approve', exact: true })).toBeVisible()
    await controls.getByRole('button', { name: /^Script wants to: Write a file/ }).click()
    await expect(controls).toContainText(relativePath)
    await expect(page.locator('[data-needs-you-row]').filter({ hasText: question })).toHaveCount(0)
    await expect(handoffField()).toHaveCount(0)
    await needsYouTool.click()
    await expect(needsYou).toBeHidden()
  }
  await assertNeedsYouIsolation()

  await page.reload()
  await waitForSessionReady(page)
  await expect.poll(cursor).toEqual({ seq: beforeReload.seq, epoch: beforeReload.epoch })
  await expect(stack).toHaveCount(1)
  await expect(stack.getByText('Approval needed', { exact: true })).toBeVisible()
  await assertNeedsYouIsolation()
  const browserWindow = await electronApp.browserWindow(page)
  expect(await browserWindow.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([
    false,
    false
  ])
  await stack.screenshot({
    path: testInfo.outputPath('appearance-screenshots', 'coordinator-handoff-direct-control.png')
  })

  expect(await coordinator('reply', ...reply)).toMatchObject({
    ok: true,
    result: {
      message: {
        from_handle: `run:${run}`,
        to_handle: `dispatch:${dispatchId}`,
        thread_id: questionId
      }
    }
  })
  expect(await wait(5000)).toMatchObject({
    status: 'answered',
    askId,
    answers: { word: { value: 'indigo', source: 'input' } },
    skipped: []
  })
  expect((await snapshot()).asks).not.toContainEqual(expect.objectContaining({ askId }))
  await expect(handoffField()).toHaveCount(0)
  await stack.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(await directRequest).toMatchObject({
    code: 'needs_confirmation',
    data: { reason: 'declined' }
  })
  expect(await readFile(controlPath, 'utf8')).toBe('original fixture content')
  expect(await browserWindow.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([
    false,
    false
  ])
})
