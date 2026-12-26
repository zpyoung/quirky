import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import type { WorkflowRoute } from '../../../src/shared/rpc-contract/agent-session-workflow-params'
import { structuredAgentSessionCreateParams } from '../../../src/shared/structured-agent-session-create'
import { buildFakeAgentCommandOverride } from './fake-agent-command-override'
import { chatComposer, chatView } from './native-chat-view'
import type { PairedMobileClient } from './paired-mobile-client'
import { expect } from './quirky-app'
import type { ClaudeStub } from './structured-claude-stub'

export async function configureWorkflowStub(page: Page, stub: ClaudeStub, scenario: object) {
  await writeFile(
    join(dirname(stub.launchLog), 'workflow.json'),
    JSON.stringify({ ...scenario, cli: resolve('out/cli/index.js') })
  )
  await page.evaluate(
    (command) =>
      window.__store?.getState().updateSettings({ agentCmdOverrides: { claude: command } }),
    buildFakeAgentCommandOverride(stub.command)
  )
}

export async function approveWorkflow(page: Page, pluginKey: string) {
  await expect
    .poll(
      () =>
        page.evaluate(
          async (key) =>
            (await window.api.plugins.list()).find((p) => p.pluginKey === key)?.consentFingerprint,
          pluginKey
        ),
      { timeout: 30000 }
    )
    .toBeTruthy()
  await page.evaluate(async (key) => {
    const row = (await window.api.plugins.list()).find((p) => p.pluginKey === key)
    if (!row?.consentFingerprint) {
      throw new Error(`Missing approval for ${key}`)
    }
    await window.api.plugins.consent({
      pluginKey: key,
      reviewedFingerprint: row.consentFingerprint,
      decision: 'approve'
    })
  }, pluginKey)
}

/** A new chat on screen, with its composer focused. */
export async function showWorkflowChat(
  page: Page,
  phone: PairedMobileClient,
  worktreeId: string,
  sessionId: string
) {
  expect(
    await phone.request(
      'agentSession.create',
      structuredAgentSessionCreateParams({
        sessionId,
        worktree: `id:${worktreeId}`,
        agent: 'claude',
        randomUuid: randomUUID
      })
    )
  ).toMatchObject({ ok: true, result: { ok: true } })
  const readTab = () =>
    page.evaluate(
      ({ sessionId, worktreeId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((t) => t.entityId === sessionId)?.id,
      { sessionId, worktreeId }
    )
  await expect.poll(readTab, { timeout: 30000 }).toBeTruthy()
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTab()}"]`).click()
  const chat = chatView(page)
  await chatComposer(chat).first().click()
  return chat
}

export async function openWorkflowChat(
  page: Page,
  phone: PairedMobileClient,
  route: WorkflowRoute,
  worktreeId: string,
  sessionId: string
) {
  const chat = await showWorkflowChat(page, phone, worktreeId, sessionId)
  await page.keyboard.type(`/${route.workflow.slashCommand} Export a table`)
  await page.keyboard.press('Enter')
  return chat
}
