// The checklist a chat draws from its repository's own checks: a check left running in the
// background, its failure, a pass, and that pass going out of date, as desktop and a phone get them.

import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { AgentSessionHistoryResult } from '../../src/shared/agent-session-wire'
import type { VerificationChecklist } from '../../src/shared/verification-checklist'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { getActiveWorktreeContext } from './helpers/markdown-editor-fixture'
import { chatView } from './helpers/native-chat-view'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient, type PairedMobileClient } from './helpers/paired-mobile-client'
import { captureThemes, expectIdle, readChatTab, send } from './helpers/plugin-agent-chat-steps'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

const CHECKS = `checks:
  - id: retry-tests
    title: Retry tests
    kind: tests
    paths: ['src/**']
    run: pnpm retry-tests {files}
  - id: rendered
    title: Rendered UI
    kind: ui
    paths: ['src/**']
    ci: ['ui']
`

async function phoneChecklist(
  phone: PairedMobileClient,
  sessionId: string
): Promise<VerificationChecklist | undefined> {
  const history = await phone.call<AgentSessionHistoryResult>('agentSession.history', {
    sessionId,
    direction: 'tail'
  })
  return history.ok
    ? history.page.items
        .flatMap(({ body }) => (body.kind === 'status' && body.checklist ? [body.checklist] : []))
        .find(({ superseded }) => !superseded)
    : undefined
}

test('a check is shown as it really is, and an edit reopens it on desktop and phone', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  test.setTimeout(180_000)
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  const { worktreeId, rootPath } = await getActiveWorktreeContext(page)
  const listed = path.join(rootPath, 'quirky.yaml')
  const source = path.join(rootPath, 'src', 'retry.ts')
  let phone: PairedMobileClient | undefined
  try {
    writeFileSync(listed, CHECKS)
    writeFileSync(source, 'start\n')
    await page.evaluate(
      (command) =>
        window.__store?.getState().updateSettings({ agentCmdOverrides: { claude: command } }),
      buildFakeAgentCommandOverride(claudeStub.command)
    )
    const sessionId = await createChatOnHost(page, worktreeId)
    await expect
      .poll(async () => (await readChatTab(page, worktreeId))?.entityId, { timeout: 30_000 })
      .toBe(sessionId)
    const tab = await readChatTab(page, worktreeId)
    await page.locator(`[data-testid="sortable-tab"][data-tab-id="${tab?.id}"]`).click()
    const paired = pairMobileClient(await createDesktopMobilePairingOffer(page))
    phone = paired
    const chat = chatView(page)
    const card = chat.getByRole('article', { name: /^Checks: \d+ of 2 passed$/ }).last()
    const tests = card.locator('[data-check="check:retry-tests"]')
    const shows = async (status: string, words: string): Promise<void> => {
      await expect(tests).toHaveAttribute('data-check-status', status, { timeout: 30_000 })
      await expect(tests).toContainText(words)
      await expect(card.locator('[data-check="check:rendered"]')).toContainText('Not verified')
      await expect
        .poll(async () =>
          (await phoneChecklist(paired, sessionId))?.items.map(({ id, status }) => [id, status])
        )
        .toEqual([
          ['check:retry-tests', status],
          ['check:rendered', 'unverified']
        ])
    }
    /** What stands between the finished turn and this check, on both. */
    const warns = async (kind: string | null): Promise<void> => {
      const warning = tests.locator('[data-claim-warning]')
      await (kind === null
        ? expect(warning).toHaveCount(0)
        : expect(warning).toHaveAttribute('data-claim-warning', kind, { timeout: 30_000 }))
      await expect
        .poll(
          async () =>
            (await phoneChecklist(paired, sessionId))?.claim?.warnings.find(
              ({ item }) => item === 'check:retry-tests'
            )?.kind ?? null
        )
        .toBe(kind)
    }

    await send(page, chat, 'Run the retry check in the background')
    await shows('pending', 'Running')
    await expectIdle(chat)
    await warns('pending')
    await captureThemes(page, testInfo, 'checklist-running-in-background', card)

    await send(page, chat, 'Wait for the retry check')
    await shows('failed', 'Failed')
    await expectIdle(chat)
    await warns('contradicted')
    await captureThemes(page, testInfo, 'checklist-failed', card)

    await send(page, chat, 'Run the retry check')
    await shows('passed', 'An earlier run failed before the change')
    await expectIdle(chat)
    await warns(null)
    await captureThemes(page, testInfo, 'checklist-passed', card)

    writeFileSync(source, 'fixed, and edited by hand\n')
    await send(page, chat, 'Is it still fine?')
    await shows('stale', 'Files changed since it ran')
    await expectIdle(chat)
    await expect(chat.getByText('Replaced by a later turn')).not.toHaveCount(0)
    await warns('stale')
    await captureThemes(page, testInfo, 'checklist-out-of-date', card)
  } finally {
    phone?.dispose()
    rmSync(listed, { force: true })
    rmSync(source, { force: true })
  }
})
