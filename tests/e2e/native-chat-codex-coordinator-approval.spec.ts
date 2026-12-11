import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { readMetadata } from '../../src/cli/runtime/metadata'
import { sendRequest } from '../../src/cli/runtime/transport'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../src/shared/orchestration-runtime-capabilities'
import {
  workerApprovalList,
  type WorkerApprovalPreview
} from '../../src/shared/orchestration-worker-approval'
import type { WorkerApprovalRespondParams } from '../../src/shared/rpc-contract/orchestration-approval-params'
import { createStructuredAgentSessionOperationId } from '../../src/shared/structured-agent-session-mutation'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../src/shared/structured-agent-session-send-mutation'
import { buildShellCommandFromArgv } from '../../src/shared/tui-agent-startup-shell'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatView } from './helpers/native-chat-view'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost } from './helpers/structured-claude-stub'

test.use({
  trace: 'off',
  quirkyAppExtraArgs: ['--proxy-server=http://127.0.0.1:9'],
  quirkyAppExtraEnv: {
    HTTPS_PROXY: 'http://127.0.0.1:9',
    HTTP_PROXY: 'http://127.0.0.1:9',
    NO_PROXY: 'localhost,127.0.0.1',
    NODE_USE_ENV_PROXY: '1'
  }
})

const providerEvent = z.object({
  event: z.string(),
  pid: z.number(),
  frame: z.unknown().optional()
})
const historyFence = z.object({ ok: z.literal(true), page: z.object({ fence: z.number() }) })

test('the inline coordinator answers the exact live Codex stdio request once', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  test.setTimeout(120_000)
  const dir = testInfo.outputPath('codex-fixture')
  mkdirSync(dir, { recursive: true })
  const command = join(dir, 'codex')
  const fixture = join(process.cwd(), 'tests/e2e/fixtures/structured-codex-relay-stub.cjs')
  const wrapper = buildShellCommandFromArgv(
    [process.execPath, fixture, dir, '--approval-fixture'],
    'posix'
  )
  writeFileSync(command, `#!/bin/sh\nexec ${wrapper} "$@"\n`, { mode: 0o700 })

  const hidden = () =>
    electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused())
    )
  expect(await hidden()).toBe(true)
  const proxies = await electronApp.evaluate(({ session }) =>
    Promise.all([
      session.defaultSession.resolveProxy('https://api.openai.com/'),
      session.defaultSession.resolveProxy('http://127.0.0.1/')
    ])
  )
  expect(proxies).toEqual(['PROXY 127.0.0.1:9', 'DIRECT'])
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(async (codex) => {
    await window.__store?.getState().updateSettings({ agentCmdOverrides: { codex } })
  }, buildFakeAgentCommandOverride(command))

  const coordinator = await createChatOnHost(page, worktreeId, 'codex')
  const worker = await createChatOnHost(page, worktreeId, 'codex')
  const other = await createChatOnHost(page, worktreeId, 'codex')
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
  const workerTab = await tab(worker)
  const otherTab = await tab(other)
  const chat = chatView(page)
  const composer = chatComposer(chat)
  const band = chat.locator('[data-worker-approvals]')
  const card = band.getByRole('group', { name: 'Run a command?' })
  const desktop = (method: string, params: object) =>
    page.evaluate((input) => window.api.runtime.call(input), { method, params })
  const desktopResult = async (method: string, params: object) => {
    const response = await desktop(method, params)
    if (!response.ok) {
      throw new Error(`${method}: ${response.error.message}`)
    }
    return response.result
  }
  const send = async (sessionId: string, text: string) => {
    const { page: history } = historyFence.parse(
      await desktopResult('agentSession.history', {
        sessionId,
        direction: 'tail'
      })
    )
    await desktopResult(
      'agentSession.send',
      structuredAgentSessionMessageSendMutation({
        sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
        expectedRuntimeFence: history.fence,
        body: structuredAgentSessionSendBody(text, [])
      })
    )
  }
  const metadata = readMetadata(await electronApp.evaluate(({ app }) => app.getPath('userData')))
  const agent = <T>(sessionId: string, method: string, params: object) =>
    sendRequest<T>(metadata, `orchestration.${method}`, params, 15_000, {
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: randomUUID(),
      orchestrationCompatibilityEvidence: { agentSessionId: sessionId }
    })
  const agentResult = async <T>(sessionId: string, method: string, params: object): Promise<T> => {
    const response = await agent<T>(sessionId, method, params)
    if (!response.ok) {
      throw new Error(`${method}: ${response.error.message}`)
    }
    return response.result
  }
  const runFor = async (sessionId: string) => {
    const { run } = await agentResult<{ run: { id: string } }>(sessionId, 'runCreate', {
      objective: 'Review the inert Codex fixture'
    })
    return run.id
  }
  await coordinatorTab.click()
  await send(coordinator, 'Start the inert coordinator')
  await expect(chat.getByText('Inert coordinator ready.')).toBeVisible({ timeout: 30_000 })
  const run = await runFor(coordinator)
  await otherTab.click()
  await send(other, 'Start the unrelated coordinator')
  await expect(chat.getByText('Unrelated coordinator ready.')).toBeVisible({ timeout: 30_000 })
  expect(await runFor(other)).not.toBe(run)
  const { task } = await agentResult<{ task: { id: string } }>(coordinator, 'taskCreate', {
    run,
    spec: 'Review synthetic approvals'
  })
  const { dispatch } = await agentResult<{ dispatch: { id: string } }>(coordinator, 'dispatch', {
    run,
    task: task.id,
    to: `quirky_session_id:${worker}`
  })
  const list = async (sessionId: string) =>
    workerApprovalList.parse(await desktopResult('orchestration.approvalList', { sessionId }))
  const getApproval = async (detail: string, dispatchId = dispatch.id) => {
    await expect
      .poll(async () => (await list(coordinator)).approvals)
      .toEqual([expect.objectContaining({ dispatchId, detail, canAllow: true, canDeny: true })])
    const [row] = (await list(coordinator)).approvals
    if (!row) {
      throw new Error(`No bound Codex approval for ${detail}`)
    }
    await expect(card).toContainText(detail)
    return row
  }
  const answerParams = (row: WorkerApprovalPreview, decision: 'allow' | 'deny' = 'deny') => ({
    sessionId: coordinator,
    dispatch: row.dispatchId,
    prompt: row.promptId,
    revision: row.revision,
    consumerGeneration: row.consumerGeneration,
    decision
  })
  const answer = (params: z.input<typeof WorkerApprovalRespondParams>) =>
    desktop('orchestration.approvalRespond', params)
  const gate = (name: string) => writeFileSync(join(dir, name), '1')
  const providerLog = join(dir, 'provider.jsonl')
  const events = () => {
    if (!existsSync(providerLog)) {
      return []
    }
    const log = readFileSync(providerLog, 'utf8')
    return log
      .trimEnd()
      .split('\n')
      .filter(Boolean)
      .map((line) => providerEvent.parse(JSON.parse(line)))
  }
  const receipts = () => events().filter(({ event }) => event === 'approval-reply')
  const frames = () => receipts().map(({ frame }) => frame)
  const allowed = { id: 401, result: { decision: 'accept' } }
  const denied = { id: 'replace-new', result: { decision: 'decline' } }

  await test.step('only the current coordinator and consumer generation can allow once', async () => {
    await send(worker, 'Request inert approvals')
    expect(await list(other)).toEqual({ coordinating: true, approvals: [] })
    await expect(band).toHaveCount(0)
    await coordinatorTab.click()
    const first = await getApproval('printf fixture-allow')
    await expect(band.getByRole('button', { name: 'Allow for this session' })).toHaveCount(0)
    const cardBounds = await band.boundingBox()
    const composerBounds = await composer.boundingBox()
    if (!cardBounds || !composerBounds) {
      throw new Error('No rendered coordinator card or composer geometry')
    }
    expect(cardBounds.y + cardBounds.height).toBeLessThanOrEqual(composerBounds.y)
    await page.screenshot({ path: testInfo.outputPath('codex-coordinator-approval.png') })
    const request = answerParams(first, 'allow')
    expect(await answer({ ...request, sessionId: other })).toMatchObject({ ok: false })
    expect(
      await answer({ ...request, consumerGeneration: request.consumerGeneration + 1 })
    ).toMatchObject({ ok: false })
    expect(await agent(coordinator, 'approvalRespond', request)).toMatchObject({ ok: false })
    expect(frames()).toEqual([])
    await card.getByRole('button', { name: 'Allow once' }).click()
    await expect.poll(frames).toEqual([allowed])
    await expect(card).toHaveCount(0)
    const replays = await Promise.all([answer(request), answer(answerParams(first))])
    expect(replays).toMatchObject([{ ok: false }, { ok: false }])
  })

  await test.step('only the replacement callback may receive Deny', async () => {
    gate('replace')
    const stale = await getApproval('printf fixture-old')
    gate('replace-callback')
    await workerTab.click()
    await expect(chat.getByText(/Replacement notifications sent\./)).toBeVisible()
    await coordinatorTab.click()
    const current = await getApproval('printf fixture-reject')
    expect(current.promptId).not.toBe(stale.promptId)
    expect(await answer(answerParams(stale, 'allow'))).toMatchObject({ ok: false })
    expect(frames()).toEqual([allowed])
    await card.getByRole('button', { name: 'Deny' }).click()
    await expect.poll(frames).toEqual([allowed, denied])
    await expect(card).toHaveCount(0)
  })

  await test.step('a provider withdrawal before turn end retires the binding', async () => {
    gate('withdraw')
    const withdrawn = await getApproval('printf fixture-withdraw')
    gate('withdraw-callback')
    await workerTab.click()
    await expect(chat.getByText(/Withdrawal notification sent\./)).toBeVisible()
    await coordinatorTab.click()
    expect(await answer(answerParams(withdrawn))).toMatchObject({ ok: false })
    expect((await list(coordinator)).approvals).toEqual([])
    await expect(card).toHaveCount(0)
    expect(events().some(({ event }) => event === 'worker-turn-ended')).toBe(false)
    gate('finish-approvals')
    await expect.poll(() => events().some(({ event }) => event === 'worker-turn-ended')).toBe(true)
    const replies = receipts()
    expect(replies.map(({ frame }) => frame)).toEqual([allowed, denied])
    const [first] = replies
    expect(events().filter(({ event }) => event === 'worker-turn-start')).toEqual([
      { event: 'worker-turn-start', pid: first?.pid }
    ])
    expect(replies.every(({ pid }) => pid === first?.pid)).toBe(true)
    const workerEvents = events().filter(({ pid }) => pid === first?.pid)
    expect(workerEvents).toContainEqual({ event: 'initialize', pid: first?.pid })
    expect(workerEvents).toContainEqual({ event: 'thread/start', pid: first?.pid })
    expect(workerEvents.filter(({ event }) => event === 'thread/resume')).toEqual([])
    expect(await hidden()).toBe(true)
  })

  await test.step('a real managed Dispatch rejects its earlier consumer generation', async () => {
    const started = await agentResult<{ dispatchId: string; state: string; turnStart: string }>(
      coordinator,
      'workerStart',
      {
        from: `quirky_session_id:${coordinator}`,
        run,
        worktree: `id:${worktreeId}`,
        spec: 'Check the previous consumer generation.',
        agent: 'codex',
        surface: 'chat',
        timeoutMs: 10_000
      }
    )
    expect(started).toMatchObject({ state: 'ready', turnStart: 'observed' })
    await coordinatorTab.click()
    gate('managed-approval')
    const held = await getApproval('printf fixture-managed', started.dispatchId)
    const request = answerParams(held)
    expect(request.consumerGeneration).toBe(1)
    expect(await answer({ ...request, consumerGeneration: 0 })).toMatchObject({ ok: false })
    expect(frames()).toEqual([allowed, denied])
    await card.getByRole('button', { name: 'Deny' }).click()
    await expect
      .poll(frames)
      .toEqual([allowed, denied, { id: 404, result: { decision: 'decline' } }])
    expect(events().filter(({ event }) => event === 'managed-turn-start')).toEqual([
      { event: 'managed-turn-start', pid: receipts().at(-1)?.pid }
    ])
    await expect(card).toHaveCount(0)
    expect(await hidden()).toBe(true)
    gate('finish-managed')
  })
})
