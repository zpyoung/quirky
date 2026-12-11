import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { readMetadata } from '../../src/cli/runtime/metadata'
import { sendRequest } from '../../src/cli/runtime/transport'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../src/shared/orchestration-runtime-capabilities'
import {
  workerApprovalList,
  type WorkerApprovalPreview
} from '../../src/shared/orchestration-worker-approval'
import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatView } from './helpers/native-chat-view'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'

const PROMPT = 'Ask before running the preflight'

test('only the live coordinator composer can decide a worker’s current permission once', async ({
  quirkyPage: page,
  electronApp,
  claudeStub
}) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  test.setTimeout(120_000)
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(async (command) => {
    await window.__store?.getState().updateSettings({ agentCmdOverrides: { claude: command } })
  }, buildFakeAgentCommandOverride(claudeStub.command))
  const coordinator = await createChatOnHost(page, worktreeId)
  const worker = await createChatOnHost(page, worktreeId)
  const other = await createChatOnHost(page, worktreeId)
  const readTabId = (id: string) =>
    page.evaluate(
      ({ worktreeId, id }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((row) => row.entityId === id)?.id,
      { worktreeId, id }
    )
  const tabIds = new Map<string, string>()
  for (const id of [coordinator, worker, other]) {
    await expect.poll(() => readTabId(id)).toBeTruthy()
    const tabId = await readTabId(id)
    if (!tabId) {
      throw new Error(`No rendered tab for fixture session ${id}`)
    }
    tabIds.set(id, tabId)
  }
  const tab = (id: string) =>
    page.locator(`[data-testid="sortable-tab"][data-tab-id="${tabIds.get(id)}"]`)
  const chat = chatView(page)
  const composer = chatComposer(chat)
  const band = chat.locator('[data-worker-approvals]')
  const card = band.getByRole('group', { name: 'Allow Bash?' })
  const send = async (id: string, text: string) => {
    await tab(id).click()
    await composer.press('End')
    await page.keyboard.insertText(text)
    await composer.press('Enter')
  }
  await send(coordinator, 'Start the inert coordinator')
  await expect(chat.getByText('Stub reply.')).toBeVisible({ timeout: 30_000 })
  const metadata = readMetadata(await electronApp.evaluate(({ app }) => app.getPath('userData')))
  const local = <T>(method: string, params: object, agentSessionId?: string) =>
    sendRequest<T>(metadata, method, params, 15_000, {
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: randomUUID(),
      ...(agentSessionId ? { orchestrationCompatibilityEvidence: { agentSessionId } } : {})
    })
  const asCoordinator = async <T>(method: string, params: object): Promise<T> => {
    const response = await local<T>(`orchestration.${method}`, params, coordinator)
    if (!response.ok) {
      throw new Error(`${method}: ${response.error.message}`)
    }
    return response.result
  }
  const { run } = await asCoordinator<{ run: { id: string } }>('runCreate', {
    objective: 'Review inert preflight'
  })
  const assign = async () => {
    const { task } = await asCoordinator<{ task: { id: string } }>('taskCreate', {
      run: run.id,
      spec: 'Review the worker fixture'
    })
    const { dispatch } = await asCoordinator<{ dispatch: { id: string } }>('dispatch', {
      run: run.id,
      task: task.id,
      to: `quirky_session_id:${worker}`
    })
    return dispatch.id
  }
  const list = async (sessionId: string) => {
    const result = await page.evaluate(
      (id) =>
        window.api.runtime.call({
          method: 'orchestration.approvalList',
          params: { sessionId: id }
        }),
      sessionId
    )
    if (!result.ok) {
      throw new Error(result.error.message)
    }
    return workerApprovalList.parse(result.result).approvals
  }
  const approval = async (dispatch: string) => {
    const found = (await list(coordinator)).find((row) => row.dispatchId === dispatch)
    if (!found) {
      throw new Error(`No live approval for ${dispatch}`)
    }
    return found
  }
  const answerParams = (row: WorkerApprovalPreview, sessionId = coordinator) => ({
    sessionId,
    dispatch: row.dispatchId,
    prompt: row.promptId,
    consumerGeneration: row.consumerGeneration,
    revision: row.revision,
    decision: 'deny'
  })
  const answerFromDesktop = (params: ReturnType<typeof answerParams>) =>
    page.evaluate(
      (input) =>
        window.api.runtime.call({ method: 'orchestration.approvalRespond', params: input }),
      params
    )

  const dispatch = await assign()
  await send(worker, PROMPT)
  await expect(chat.getByRole('button', { name: 'Allow for this session' })).toBeVisible()
  await expect(band).toHaveCount(0)
  await tab(other).click()
  expect(await list(other)).toEqual([])
  await expect(band).toHaveCount(0)
  await tab(coordinator).click()
  await expect
    .poll(() => list(coordinator), { message: 'host projection for the exact coordinator chat' })
    .toEqual([expect.objectContaining({ dispatchId: dispatch, canAllow: true, canDeny: true })])
  await expect(card).toContainText('printf preflight', { timeout: 30_000 })
  await expect(band.getByRole('button', { name: 'Allow for this session' })).toHaveCount(0)
  const bandBounds = await band.boundingBox()
  const composerBounds = await composer.boundingBox()
  if (!bandBounds || !composerBounds) {
    throw new Error('Coordinator request or composer has no rendered geometry')
  }
  expect(bandBounds.y + bandBounds.height).toBeLessThanOrEqual(composerBounds.y)
  const first = await approval(dispatch)
  expect(await answerFromDesktop(answerParams(first, other))).toMatchObject({ ok: false })
  expect(
    await local('orchestration.approvalRespond', answerParams(first), coordinator)
  ).toMatchObject({ ok: false })
  await card.getByRole('button', { name: 'Allow once' }).press('Enter')
  await expect(card).toHaveCount(0)
  expect(await answerFromDesktop(answerParams(first))).toMatchObject({ ok: false })
  await tab(worker).click()
  await expect(chat.getByText('Preflight approved.')).toBeVisible()

  await send(worker, PROMPT)
  await tab(coordinator).click()
  await expect(card).toBeVisible()
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
  try {
    const second = await approval(dispatch)
    const phoneList = await phone.call('orchestration.approvalList', { sessionId: coordinator })
    expect(workerApprovalList.parse(phoneList).approvals).toContainEqual(second)
    expect(
      await phone.request('orchestration.approvalRespond', answerParams(second))
    ).toMatchObject({
      ok: true,
      result: { outcome: 'delivered_not_confirmed_executed' }
    })
    await expect(card).toHaveCount(0)
    await tab(worker).click()
    await expect(chat.getByText('Preflight denied.')).toBeVisible()
  } finally {
    phone.dispose()
  }

  await send(worker, `${PROMPT}; withdraw when signaled`)
  await tab(coordinator).click()
  await expect(card).toBeVisible()
  const withdrawn = await approval(dispatch)
  await writeFile(join(dirname(claudeStub.launchLog), 'withdraw-preflight'), '')
  await expect(card).toHaveCount(0)
  expect(await answerFromDesktop(answerParams(withdrawn))).toMatchObject({ ok: false })
  await tab(worker).click()
  await expect(chat.getByText('The provider withdrew the preflight request.')).toBeVisible()

  await send(worker, PROMPT)
  await tab(coordinator).click()
  await expect(card).toBeVisible()
  const beforeReuse = await approval(dispatch)
  await asCoordinator('workerAbandon', { dispatch })
  const nextDispatch = await assign()
  expect(nextDispatch).not.toBe(dispatch)
  await expect(card).toHaveCount(0)
  expect(await list(coordinator)).toEqual([])
  expect(
    await answerFromDesktop({ ...answerParams(beforeReuse), dispatch: nextDispatch })
  ).toMatchObject({ ok: false })
  await tab(worker).click()
  await expect(chat.getByRole('button', { name: 'Allow for this session' })).toBeVisible()
  await chat.getByRole('button', { name: 'Deny', exact: true }).press('Enter')
  await expect(chat.getByText('Preflight denied.')).toHaveCount(2)

  await send(worker, PROMPT)
  await tab(coordinator).click()
  await expect(card).toBeVisible()
  const closed = await approval(nextDispatch)
  const close = await page.evaluate(
    ({ id, worktree }) =>
      window.api.runtime.call({
        method: 'session.tabs.close',
        params: { worktree: `id:${worktree}`, tabId: `agent-session:${id}`, reason: 'user' }
      }),
    { id: worker, worktree: worktreeId }
  )
  expect(close).toMatchObject({ ok: true })
  await expect(tab(worker)).toHaveCount(0)
  await expect(card).toHaveCount(0)
  expect(await answerFromDesktop(answerParams(closed))).toMatchObject({ ok: false })
})
