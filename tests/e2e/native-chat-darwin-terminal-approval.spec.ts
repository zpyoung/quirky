import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { readMetadata } from '../../src/cli/runtime/metadata'
import { sendRequest } from '../../src/cli/runtime/transport'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../src/shared/orchestration-runtime-capabilities'
import {
  workerApprovalList,
  type WorkerApprovalPreview
} from '../../src/shared/orchestration-worker-approval'
import type {
  RuntimeTerminalRead,
  RuntimeTerminalSummary
} from '../../src/shared/runtime-terminal-contracts'
import { createStructuredAgentSessionOperationId } from '../../src/shared/structured-agent-session-mutation'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../src/shared/structured-agent-session-send-mutation'
import { z } from 'zod'
import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatView } from './helpers/native-chat-view'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

const APPROVAL_CASE = 'darwin-allow-once'
const DENY_CASE = 'darwin-deny-once'
const WITHDRAW_CASE = 'darwin-withdrawn'
const ABANDON_CASE = 'darwin-abandoned'
const REUSE_CASE = 'darwin-reused-pty'
const CHILD_CASE = 'darwin-child-unclaimed'

const hookResponse = (decision: 'allow' | 'deny') => [
  {},
  {
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: {
        behavior: decision,
        ...(decision === 'deny' ? { message: expect.any(String) } : {})
      }
    }
  }
]

const readJson = (file: string): unknown =>
  existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null

test.skip(process.platform !== 'darwin', 'local Claude approval holds require Darwin provenance')

test.use({
  trace: 'off',
  screenshot: 'off',
  quirkyAppExtraArgs: ['--proxy-server=http://127.0.0.1:9'],
  quirkyAppExtraEnv: {
    HTTPS_PROXY: 'http://127.0.0.1:9',
    HTTP_PROXY: 'http://127.0.0.1:9',
    NO_PROXY: 'localhost,127.0.0.1',
    NODE_USE_ENV_PROXY: '1'
  }
})

test('Darwin coordinator answers only the live installed Claude hook on its real worker PTY', async ({
  quirkyPage: page,
  electronApp,
  claudeStub
}, testInfo) => {
  const output = electronApp.process().stdout
  if (output) {
    const lines = createInterface({ input: output })
    let remaining = 24
    lines.on('line', (line) => {
      if (
        remaining > 0 &&
        /^\[darwin-admission\] [a-z-]+(?: [a-z-]+=(?:true|false))+$/.test(line)
      ) {
        remaining--
        console.log(line)
      }
    })
  }
  const [outside, inside] = await electronApp.evaluate(({ session }) =>
    Promise.all([
      session.defaultSession.resolveProxy('https://downloads.claude.ai/'),
      session.defaultSession.resolveProxy('http://127.0.0.1/')
    ])
  )
  expect(outside).toBe('PROXY 127.0.0.1:9')
  expect(inside).toBe('DIRECT')
  test.setTimeout(150_000)
  const dir = dirname(claudeStub.launchLog)
  const executable = join(dir, 'pty', 'claude')
  const fixture = join(process.cwd(), 'tests/e2e/fixtures/darwin-claude-permission-pty.cjs')
  const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`
  mkdirSync(dirname(executable))
  writeFileSync(
    executable,
    `#!/bin/sh\nif [ -t 0 ] && [ -t 1 ]; then\n  exec ${[process.execPath, fixture, dir].map(shellQuote).join(' ')} "$@"\nfi\nexec ${shellQuote(claudeStub.command)} "$@"\n`,
    { mode: 0o755 }
  )
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(async (agentCommand) => {
    await window.__store?.getState().updateSettings({
      agentCmdOverrides: { claude: agentCommand },
      disabledTuiAgents: [],
      terminalHiddenViewParking: false,
      orchestrationCoordinatorWorkerApprovals: true
    })
  }, buildFakeAgentCommandOverride(executable))
  const coordinator = await createChatOnHost(page, worktreeId)
  const unrelated = await createChatOnHost(page, worktreeId)
  const tab = async (id: string) => {
    const uiId = await page.waitForFunction(
      ({ id, worktreeId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((row) => row.entityId === id)?.id,
      { id, worktreeId }
    )
    return page.locator(`[data-testid="sortable-tab"][data-tab-id="${await uiId.jsonValue()}"]`)
  }
  const coordinatorTab = await tab(coordinator)
  const unrelatedTab = await tab(unrelated)
  await coordinatorTab.click()
  const chat = chatView(page)
  const composer = chatComposer(chat)
  const initial = z
    .object({
      ok: z.literal(true),
      result: z.object({ ok: z.literal(true), page: z.object({ fence: z.number() }) })
    })
    .parse(
      await page.evaluate(
        (id) =>
          window.api.runtime.call({
            method: 'agentSession.history',
            params: { sessionId: id, direction: 'tail' }
          }),
        coordinator
      )
    )
  const seed = structuredAgentSessionMessageSendMutation({
    sessionId: coordinator,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    expectedRuntimeFence: initial.result.page.fence,
    body: structuredAgentSessionSendBody('Start the inert coordinator', [])
  })
  expect(
    await page.evaluate(
      (params) =>
        window.api.runtime.call({
          method: 'agentSession.send',
          params
        }),
      seed
    )
  ).toMatchObject({ ok: true })
  await expect(chat.getByText('Stub reply.')).toBeVisible({ timeout: 30_000 })

  const metadata = readMetadata(await electronApp.evaluate(({ app }) => app.getPath('userData')))
  const local = <T>(method: string, params: object, caller?: string, timeout = 15_000) =>
    sendRequest<T>(metadata, method, params, timeout, {
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: randomUUID(),
      ...(caller ? { orchestrationCompatibilityEvidence: { agentSessionId: caller } } : {})
    })
  const result = async <T>(method: string, params: object, caller?: string, timeout?: number) => {
    const response = await local<T>(method, params, caller, timeout)
    if (!response.ok) {
      throw new Error(`${method}: ${response.error.message}`)
    }
    return response.result
  }
  const { run } = await result<{ run: { id: string } }>(
    'orchestration.runCreate',
    { objective: 'Review an inert Darwin PTY request' },
    coordinator
  )
  const from = `quirky_session_id:${coordinator}`
  const start = async (terminal?: string) => {
    const started = await result<{
      dispatchId: string
      state: string
      turnStart: string
      effects: { kind: string; role?: string; id?: string }[]
    }>(
      'orchestration.workerStart',
      {
        from,
        run: run.id,
        agent: 'claude',
        worktree: `id:${worktreeId}`,
        spec: 'Review the local fixture, without running a tool',
        keepOpen: true,
        timeoutMs: 25_000,
        ...(terminal ? { terminal } : {})
      },
      coordinator,
      45_000
    )
    expect(started).toMatchObject({ state: 'ready', turnStart: 'observed' })
    const handle = started.effects.find(
      (effect) => effect.kind === 'terminal' && effect.role === 'agent'
    )?.id
    if (!handle) {
      throw new Error('Host did not start a terminal worker')
    }
    return { dispatchId: started.dispatchId, handle }
  }
  const request = (id: string, agentId?: string) => {
    writeFileSync(join(dir, 'pty-request.tmp'), JSON.stringify({ id, agentId }))
    renameSync(join(dir, 'pty-request.tmp'), join(dir, 'pty-request'))
  }
  const readFixture = (file: string) => {
    const error = readJson(join(dir, 'pty-error'))
    if (error) {
      throw new Error(`PTY executable: ${error}`)
    }
    return readJson(join(dir, file))
  }
  const expectReply = async (id: string, replies: unknown) => {
    await expect
      .poll(() => readFixture(`reply-${id}`), { message: `installed hook stdout for ${id}` })
      .toEqual(replies)
    writeFileSync(join(dir, `finish-${id}`), '')
    await expect.poll(() => readFixture(`finished-${id}`)).toBe(true)
  }
  const noKeys = (id: string) =>
    expect(existsSync(join(dir, `keystrokes-${id}`)), `PTY received bytes during ${id}`).toBe(false)
  const list = async (sessionId: string) => {
    const response = await page.evaluate(
      (id) =>
        window.api.runtime.call({
          method: 'orchestration.approvalList',
          params: { sessionId: id }
        }),
      sessionId
    )
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return workerApprovalList.parse(response.result).approvals
  }
  const band = chat.locator('[data-worker-approvals]')
  const card = band.getByRole('group', { name: 'Allow Bash?' })
  const readScreen = (handle: string) =>
    result<{ terminal: RuntimeTerminalRead }>('terminal.read', {
      terminal: handle,
      screen: true,
      limit: 20
    })
  const current = async (
    id: string,
    { dispatchId, handle }: { dispatchId: string; handle: string }
  ) => {
    await expect
      .poll(
        async () => {
          const approval = (await list(coordinator)).find((row) => row.dispatchId === dispatchId)
          if (!approval) {
            const { terminal } = await readScreen(handle)
            const hooks = await page.evaluate(async () =>
              Promise.all(
                (await window.api.agentStatus.getSnapshot()).map(
                  async ({ state, toolName, providerSession, tabId, paneKey }) => ({
                    state,
                    toolName,
                    sessionId: providerSession?.id,
                    tabId,
                    verifiedProcess:
                      await window.api.agentStatus.hasVerifiableAgentProcess?.(paneKey)
                  })
                )
              )
            )
            return {
              held: false,
              reply: readFixture(`reply-${id}`),
              screen: terminal.source,
              permissionRows: terminal.tail.filter((line) =>
                /1\. Yes|2\. No|Esc to cancel/.test(line)
              ),
              hooks
            }
          }
          return { held: true }
        },
        { message: `host exposes the live in-flight callback for ${id}` }
      )
      .toEqual({ held: true })
    await expect(card).toContainText(`printf ${id}`)
    const [approval] = await list(coordinator)
    if (!approval) {
      throw new Error(`No live host hold for ${id}`)
    }
    expect(approval).toMatchObject({ dispatchId, canAllow: true, canDeny: true })
    expect(approval.promptId).toMatch(/^terminal-approval:/)
    expect(readFixture(`reply-${id}`)).toBeNull()
    return approval
  }
  type AnswerParams = {
    sessionId: string
    dispatch: string
    prompt: string
    consumerGeneration: number
    decision: 'deny'
  }
  const answerParams = (row: WorkerApprovalPreview, sessionId = coordinator): AnswerParams => ({
    sessionId,
    dispatch: row.dispatchId,
    prompt: row.promptId,
    consumerGeneration: row.consumerGeneration,
    decision: 'deny'
  })
  const answer = (params: AnswerParams) =>
    page.evaluate(
      (input) =>
        window.api.runtime.call({ method: 'orchestration.approvalRespond', params: input }),
      params
    )
  const showTerminal = (handle: string) =>
    result<{ terminal: RuntimeTerminalSummary }>('terminal.show', { terminal: handle })
  const hidden = () =>
    electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused())
    )

  const first = await start()
  const { terminal } = await showTerminal(first.handle)
  expect(terminal).toMatchObject({
    ptyId: expect.any(String),
    incarnationId: expect.any(String),
    connected: true
  })
  const identity = readFixture('pty-identity')
  expect(identity).toMatchObject({ platform: 'darwin', pid: expect.any(Number) })
  if (
    !identity ||
    typeof identity !== 'object' ||
    !('pid' in identity) ||
    typeof identity.pid !== 'number'
  ) {
    throw new Error('The inert executable never published its PTY PID')
  }
  const tty = execFileSync('/bin/ps', ['-p', String(identity.pid), '-o', 'tty='], {
    encoding: 'utf8'
  }).trim()
  expect(tty).toMatch(/^(?:tty)?s\d+$/)
  await coordinatorTab.click()
  request(APPROVAL_CASE)
  if (process.env.QUIRKY_DARWIN_ADMISSION_PROBE === '1') {
    try {
      await expect
        .poll(
          async () => {
            const held = (await list(coordinator)).some(
              (row) => row.dispatchId === first.dispatchId
            )
            const neutral = JSON.stringify(readFixture(`reply-${APPROVAL_CASE}`)) === '[{},{}]'
            if (held || neutral) {
              console.log(`[darwin-admission] fixture held=${held} neutral=${neutral}`)
            }
            return held || neutral
          },
          { timeout: 10_000 }
        )
        .toBe(true)
    } finally {
      writeFileSync(join(dir, `withdraw-${APPROVAL_CASE}`), '')
      writeFileSync(join(dir, `finish-${APPROVAL_CASE}`), '')
    }
    await expectReply(APPROVAL_CASE, [{}, {}])
    noKeys(APPROVAL_CASE)
    expect(await hidden()).toBe(true)
    return
  }
  const firstApproval = await current(APPROVAL_CASE, first)
  const screen = await readScreen(first.handle)
  expect(screen.terminal).toMatchObject({
    status: 'running',
    source: 'screen',
    handle: first.handle
  })
  expect(screen.terminal.tail.join('\n')).toContain('Esc to cancel')
  await unrelatedTab.click()
  expect(await list(unrelated)).toEqual([])
  await expect(card).toHaveCount(0)
  expect(await answer(answerParams(firstApproval, unrelated))).toMatchObject({ ok: false })
  expect(
    await local('orchestration.approvalRespond', answerParams(firstApproval), coordinator)
  ).toMatchObject({ ok: false })
  await coordinatorTab.click()
  await current(APPROVAL_CASE, first)
  await expect(band.getByRole('button', { name: 'Allow for this session' })).toHaveCount(0)
  const bandBounds = await band.boundingBox()
  const composerBounds = await composer.boundingBox()
  if (!bandBounds || !composerBounds) {
    throw new Error('The coordinator request and composer must have rendered geometry')
  }
  expect(bandBounds.y + bandBounds.height).toBeLessThanOrEqual(composerBounds.y)
  expect(await hidden()).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('darwin-claude-approval.png') })
  await card.getByRole('button', { name: 'Allow once' }).press('Enter')
  await expectReply(APPROVAL_CASE, hookResponse('allow'))
  expect(await answer(answerParams(firstApproval))).toMatchObject({ ok: false })
  noKeys(APPROVAL_CASE)

  request(DENY_CASE)
  const secondApproval = await current(DENY_CASE, first)
  expect(secondApproval.promptId).not.toBe(firstApproval.promptId)
  expect(await answer(answerParams(firstApproval))).toMatchObject({ ok: false })
  expect(
    await answer({
      ...answerParams(secondApproval),
      consumerGeneration: secondApproval.consumerGeneration + 1
    })
  ).toMatchObject({ ok: false })
  expect(readFixture(`reply-${DENY_CASE}`)).toBeNull()
  const concurrent = await Promise.all([
    answer(answerParams(secondApproval)),
    answer(answerParams(secondApproval))
  ])
  expect(concurrent).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        ok: true,
        result: expect.objectContaining({ outcome: 'delivered_not_confirmed_executed' })
      }),
      expect.objectContaining({ ok: false })
    ])
  )
  await expectReply(DENY_CASE, hookResponse('deny'))
  noKeys(DENY_CASE)

  request(WITHDRAW_CASE)
  const withdrawn = await current(WITHDRAW_CASE, first)
  writeFileSync(join(dir, `withdraw-${WITHDRAW_CASE}`), '')
  await expectReply(WITHDRAW_CASE, [{}, {}])
  await expect(card).toHaveCount(0)
  expect(await answer(answerParams(withdrawn))).toMatchObject({ ok: false })
  noKeys(WITHDRAW_CASE)

  request(ABANDON_CASE)
  const abandoned = await current(ABANDON_CASE, first)
  await result('orchestration.workerAbandon', { dispatch: first.dispatchId }, coordinator)
  await expectReply(ABANDON_CASE, [{}, {}])
  await expect(card).toHaveCount(0)
  expect(await answer(answerParams(abandoned))).toMatchObject({ ok: false })
  noKeys(ABANDON_CASE)
  writeFileSync(join(dir, 'reset-preamble'), '')
  await expect.poll(() => readFixture('preamble-reset')).toBe(true)
  const reused = await start(first.handle)
  expect(reused.handle).toBe(first.handle)
  expect(reused.dispatchId).not.toBe(first.dispatchId)
  expect((await showTerminal(reused.handle)).terminal).toMatchObject({
    ptyId: terminal.ptyId,
    incarnationId: terminal.incarnationId
  })
  expect(readFixture('pty-identity')).toEqual(identity)
  await coordinatorTab.click()
  request(REUSE_CASE)
  const liveReuse = await current(REUSE_CASE, reused)
  expect(await answer({ ...answerParams(liveReuse), prompt: abandoned.promptId })).toMatchObject({
    ok: false
  })
  expect(readFixture(`reply-${REUSE_CASE}`)).toBeNull()
  await card.getByRole('button', { name: 'Deny', exact: true }).press('Enter')
  await expectReply(REUSE_CASE, hookResponse('deny'))
  noKeys(REUSE_CASE)

  request(CHILD_CASE, 'inert-child')
  await expectReply(CHILD_CASE, [{}, {}])
  expect(await list(coordinator)).toEqual([])
  await expect(card).toHaveCount(0)
  noKeys(CHILD_CASE)
  expect(await hidden()).toBe(true)
})
