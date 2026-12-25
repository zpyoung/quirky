/** The steps the decision card specs share, over the Claude stand-in and the built CLI. */

import { writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { Locator, Page } from '@stablyai/playwright-test'
import type { ViewSpec } from '../../../src/shared/view-spec/view-spec-types'
import { buildFakeAgentCommandOverride } from './fake-agent-command-override'
import { chatComposer, chatStopButton } from './native-chat-view'
import { expect } from './quirky-app'
import type { ClaudeStub } from './structured-claude-stub'

/** The stand-in and the plugin agent both publish this decision, under a title of their own. */
export const RELEASE_FORM: Omit<ViewSpec, 'title'> = {
  interaction: { version: 1, mode: 'form', text: 'Set the release channel and bake time.' },
  root: {
    type: 'stack',
    children: [
      {
        type: 'field',
        props: {
          question: {
            id: 'channel',
            type: 'select',
            question: 'Which channel?',
            required: true,
            options: [
              { value: 'stable', label: 'Stable' },
              { value: 'beta', label: 'Beta' }
            ]
          }
        }
      },
      {
        type: 'field',
        props: {
          question: {
            id: 'bake-days',
            type: 'number',
            question: 'Days to bake?',
            required: true,
            integer: true,
            min: 0,
            max: 30
          }
        }
      },
      { type: 'button', props: { label: 'Use this plan', action: 'save' } }
    ]
  }
}

/** Points new Claude chats at the stand-in, whose agent runs `quirky view` from the built CLI. */
export async function letStubPublishDecisions(
  page: Page,
  { command, launchLog }: ClaudeStub,
  form?: Omit<ViewSpec, 'title'>
): Promise<void> {
  await writeFile(join(dirname(launchLog), 'visual-cli'), resolve('out/cli/index.js'))
  if (form) {
    await writeFile(join(dirname(launchLog), 'decision-form.json'), JSON.stringify(form))
  }
  await page.evaluate(async (override) => {
    await window.__store?.getState().updateSettings({
      defaultTuiAgent: 'claude',
      agentCmdOverrides: { claude: override }
    })
  }, buildFakeAgentCommandOverride(command))
}

/** Lets the stand-in replace its first card with the "Latest plan". */
export function reviseDecision({ launchLog }: ClaudeStub): Promise<void> {
  return writeFile(join(dirname(launchLog), 'revise-decision-card'), '')
}

/** The turn that published the card is over, so an answer starts a turn of its own. */
export async function expectDecisionTurnDone(chat: Locator): Promise<void> {
  await expect(chat.getByText('The decision card is ready.')).toBeVisible({ timeout: 90_000 })
  await expect(chatStopButton(chat)).toHaveCount(0)
}

/** Brings the chat's tab forward and returns its view. */
export async function showChatTab(
  page: Page,
  worktreeId: string,
  sessionId: string
): Promise<Locator> {
  const readTabId = () =>
    page.evaluate(
      ({ worktreeId, sessionId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
      { worktreeId, sessionId }
    )
  await expect.poll(readTabId, { timeout: 60_000 }).toBeTruthy()
  const tabId = await readTabId()
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${tabId}"]`).click()
  // Every chat tab stays mounted while another is in front, so the root is this tab's own.
  const chat = page
    .locator(`[data-structured-agent-session-overlay-tab-id="${tabId}"]`)
    .locator('[data-native-chat-root="true"]')
  await expect(composerText(chat)).toBeVisible({ timeout: 60_000 })
  return chat
}

export async function askForDecision(page: Page, chat: Locator): Promise<void> {
  await chatComposer(chat).click()
  await page.keyboard.type('Publish a decision card')
  await page.keyboard.press('Enter')
}

/** The composer alone: a form in the chat has text boxes of its own. */
export const composerText = (chat: Locator): Locator => chat.locator('.cm-content[role="textbox"]')

export const answerRows = (chat: Locator): Locator =>
  chat.locator('[data-chat-row="user"]').filter({ hasText: 'My answer to' })

/** Presses Tab until `target` has the focus, as a person without a pointer would. */
export async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let presses = 0; presses < 20; presses += 1) {
    if (await target.evaluate((element) => element === element.ownerDocument.activeElement)) {
      return
    }
    await page.keyboard.press('Tab')
  }
  await expect(target).toBeFocused()
}
