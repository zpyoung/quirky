/**
 * What a project has learned, as a person meets it in a Pi-Bolt chat: an entry a phone adds waits
 * for a yes on the desktop, one goes stale when the code moves on, and a deleted one is gone after a
 * restart. The program is a stand-in that loads no extension, so nothing here is sent to a model.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import type {
  KnowledgeChangeResult,
  ProjectKnowledgeInspection
} from '../../src/shared/project-knowledge/project-knowledge'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient, type PairedMobileClient } from './helpers/paired-mobile-client'
import {
  allowAgent,
  capture,
  captureThemes,
  closeSettings,
  expectReply,
  linkPlugin,
  openNewChat,
  readChatTab,
  reviewModules,
  send,
  startQuirky,
  visibleChat,
  type Quirky
} from './helpers/plugin-agent-chat-steps'
import { createPiBoltStandIn } from './helpers/plugin-agent-stub'
import { expect, test } from './helpers/quirky-app'
import { createTurnChangesRepo, numberedLines } from './helpers/turn-changes-repo'

const LINKED = 'Imports take their limit from the settings.'
const OWN = 'retry01 stops the import after three tries.'

async function openKnowledge(page: Page): Promise<Locator> {
  await visibleChat(page).getByRole('button', { name: 'Context', exact: true }).click()
  const knowledge = page
    .getByRole('dialog', { name: 'Pinned context' })
    .getByRole('region', { name: 'Project knowledge' })
  await expect(knowledge).toContainText('What chats on')
  return knowledge
}

async function reopenKnowledge(page: Page): Promise<Locator> {
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Pinned context' })).toBeHidden()
  return openKnowledge(page)
}

const entryOf = (knowledge: Locator, text: string): Locator =>
  knowledge.locator('[data-knowledge-entry]').filter({ hasText: text })

/** Allows both modules, with a picture of where the dialog lists the newest ones. */
async function allowModules(page: Page, testInfo: TestInfo, pluginDir: string): Promise<void> {
  mkdirSync(path.join(pluginDir, 'extension'))
  writeFileSync(path.join(pluginDir, 'extension', 'index.mjs'), 'export default () => {}\n')
  await page.evaluate(() => window.api.plugins.refresh())
  const dialog = await reviewModules(page)
  await dialog.getByRole('checkbox', { name: /^Pinned context/ }).click()
  await expect(dialog.getByRole('checkbox', { name: /^Change impact/ })).toBeVisible()
  const knowledge = dialog.getByRole('checkbox', { name: /^Project knowledge/ })
  await knowledge.click()
  await captureThemes(page, testInfo, 'project-knowledge-approval', knowledge)
  await dialog.getByRole('checkbox', { name: /^Allow untested versions/ }).click()
  await dialog.getByRole('button', { name: 'Allow modules' }).click()
  await expect(dialog).toBeHidden()
}

// oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
test('decide what a project remembers, on the desktop and from a phone', async ({}, testInfo) => {
  test.setTimeout(240_000)
  const standIn = createPiBoltStandIn({ version: '1.99.0' })
  const repo = createTurnChangesRepo()
  let quirky: Quirky | undefined
  let phone: PairedMobileClient | undefined
  try {
    quirky = await startQuirky(testInfo, standIn, undefined, repo.path)
    let { page } = quirky
    await linkPlugin(page, standIn.pluginDir)
    await allowAgent(page, standIn)
    await allowModules(page, testInfo, standIn.pluginDir)
    await closeSettings(page)
    const chat = await openNewChat(page)
    await send(page, chat, 'hello from quirky')
    await expectReply(chat, 'Stand-in reply to: hello from quirky')
    await expect(chat.getByText(/off because Quirky hasn’t tested/).first()).toBeVisible({
      timeout: 30_000
    })
    const { worktreeId } = quirky
    const sessionId = (await readChatTab(page, worktreeId))?.entityId
    const paired = pairMobileClient(await createDesktopMobilePairingOffer(page))
    phone = paired
    const onPhone = async (): Promise<string[]> =>
      (
        await paired.call<ProjectKnowledgeInspection>('agentSession.knowledge', { sessionId })
      ).entries.map(({ text, use }) => `${use}: ${text}`)

    let knowledge = await openKnowledge(page)
    await expect(knowledge).toContainText('can’t run with this version of the agent')
    await expect(knowledge).toContainText('Nothing yet.')
    await knowledge.scrollIntoViewIfNeeded()
    await capture(page, testInfo, 'project-knowledge-empty')
    await expect(
      paired.call<KnowledgeChangeResult>('agentSession.knowledgeChange', {
        sessionId,
        change: {
          kind: 'add',
          id: 'kn_from-a-phone',
          entry: {
            kind: 'guidance',
            text: LINKED,
            confidence: 'medium',
            scope: { paths: [], symbols: [] },
            resource: {
              locator: 'resource:importer-guide',
              revision: 'r1',
              provenance: { label: 'Importer guide', url: 'https://example.com/guide' }
            }
          }
        }
      })
    ).resolves.toMatchObject({ ok: true })

    knowledge = await reopenKnowledge(page)
    const linked = entryOf(knowledge, LINKED)
    await expect(linked).toContainText('Waiting for you')
    await expect(linked).toContainText('From Importer guide, revision r1')
    await knowledge.getByRole('button', { name: 'Add an entry' }).click()
    const words = knowledge.getByLabel('What the project should remember')
    await expect(words).toBeFocused()
    await words.fill(`token ghp_${'a1B2'.repeat(9)}`)
    await knowledge.getByRole('button', { name: 'Save' }).click()
    await expect(knowledge.getByRole('alert')).toContainText('looks like a password or key')
    const paths = knowledge.getByLabel('Files or folders, separated by commas')
    await paths.fill('/src/retry.ts')
    await expect(paths).toHaveAccessibleDescription(/from the project’s own folder/)
    await captureThemes(page, testInfo, 'project-knowledge-form', words)
    await words.fill(OWN)
    await paths.fill('./src/retry.ts')
    await knowledge.getByLabel('Names in the code, separated by commas').fill('retry01')
    await knowledge.getByRole('button', { name: 'Save' }).click()
    const own = entryOf(knowledge, OWN)
    await expect(own).toContainText('Trusted while retry01 is in src/retry.ts')
    await captureThemes(page, testInfo, 'project-knowledge-waiting', linked)
    await linked.getByRole('button', { name: 'Approve' }).click()
    await expect(linked).toContainText('Not sent')
    await expect.poll(onPhone).toEqual([`off: ${LINKED}`, `off: ${OWN}`])

    repo.write('src/retry.ts', numberedLines('attempt'))
    knowledge = await reopenKnowledge(page)
    const stale = entryOf(knowledge, OWN)
    await expect(stale).toContainText('Held back')
    await expect(stale).toContainText('retry01 is no longer in src/retry.ts')
    await captureThemes(page, testInfo, 'project-knowledge-held', stale)
    await expect.poll(onPhone).toEqual([`off: ${LINKED}`, `held: ${OWN}`])
    await stale.getByRole('button', { name: 'Still true' }).click()
    await expect(stale).toBeFocused()
    await expect(stale).toContainText('Not sent')
    await stale.getByText('History', { exact: true }).click()
    await expect(stale).toContainText('You said it’s still true')
    await captureThemes(page, testInfo, 'project-knowledge-history', stale)

    await stale.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(stale).toContainText('Its words and history are removed')
    await stale.scrollIntoViewIfNeeded()
    await capture(page, testInfo, 'project-knowledge-delete')
    await stale.getByRole('button', { name: 'Delete for good' }).click()
    await expect(stale).toHaveCount(0)
    await expect.poll(onPhone).toEqual([`off: ${LINKED}`])

    paired.dispose()
    phone = undefined
    page = await quirky.restart()
    await expect
      .poll(async () => (await readChatTab(page, worktreeId))?.entityId, { timeout: 30_000 })
      .toBe(sessionId)
    const tab = await readChatTab(page, worktreeId)
    await page.locator(`[data-testid="sortable-tab"][data-tab-id="${tab?.id}"]`).click()
    knowledge = await openKnowledge(page)
    await expect(entryOf(knowledge, LINKED)).toBeVisible()
    await expect(knowledge.locator('[data-knowledge-entry]')).toHaveCount(1)
  } finally {
    phone?.dispose()
    await quirky?.dispose()
    repo.dispose()
    standIn.dispose()
  }
})
