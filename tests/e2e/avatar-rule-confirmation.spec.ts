import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { AvatarDatabase } from '../../src/main/avatar/avatar-database'
import { AvatarRuleStore } from '../../src/main/avatar/avatar-rule-store'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../src/shared/quirky-profiles'
import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { waitForSessionReady } from './helpers/store'
import { captureAvatarWorkspace, openAvatarWorkspace, test } from './helpers/avatar-workspace'

const texts = [
  'Start the digest service the normal way, never with HOME= set in front of the command. Tell any agent that will start or restart it. Proposed after reading the pending questions.',
  "When the agent and I (the avatar) agree on a small detail, go with it and tell the user afterwards. Only ask the user when it changes what they get, costs money or can't be undone."
]

test.use({
  profileSetup: {
    prepare: async (directory) => {
      const database = new AvatarDatabase(
        getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, directory)
      )
      try {
        const rules = new AvatarRuleStore(database, () => Date.now() - 30 * 60_000)
        for (const text of texts) {
          rules.add(
            {
              text,
              kind: 'judgment',
              action: null,
              scope: { kind: 'global', id: null },
              coversKinds: ['ask']
            },
            'avatar'
          )
        }
      } finally {
        database.close()
      }
    }
  }
})

test('keeps old proposals after the latest chat yes until the user clicks confirmation', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  const reply = 'Use the Make it a rule button below to confirm it yourself.'
  await writeFile(
    path.join(path.dirname(claudeStub.launchLog), 'avatar-refresh.json'),
    JSON.stringify({
      question: 'unused-refresh-trigger',
      answer: reply,
      refreshReply: reply,
      otherReply: reply
    })
  )
  const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`
  await writeFile(
    claudeStub.command,
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(process.cwd(), 'tests/e2e/fixtures/avatar-refresh-claude-stub.cjs'))} ${quote(claudeStub.launchLog)} "$@"\n`
  )
  await waitForSessionReady(page)
  await page.evaluate(async (command) => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('Quirky store is unavailable')
    }
    await state.updateSettingsOrThrow({
      agentCmdOverrides: { claude: command },
      tabAutoGenerateTitle: false,
      avatar: { enabled: false, engine: { agent: 'claude', model: null }, fallback: null }
    })
    const enabled = await window.api.runtime.call({
      method: 'avatar.setEnabled',
      params: { enabled: true }
    })
    if (!enabled.ok) {
      throw new Error(JSON.stringify(enabled))
    }
  }, buildFakeAgentCommandOverride(claudeStub.command))
  await openAvatarWorkspace(page)
  const pane = page.getByTestId('avatar-pane')
  const composer = pane.getByRole('textbox', { name: 'Message', exact: true })
  // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
  await expect(composer).toBeEnabled({ timeout: 60_000 })
  // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
  await expect(pane.getByText('Ready to watch your jobs.', { exact: true })).toBeVisible({
    timeout: 30_000
  })
  await composer.fill('Yes to the digest start rule')
  await composer.press('Enter')
  // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
  await expect(pane.getByText(reply, { exact: true })).toBeVisible({ timeout: 30_000 })

  for (const text of texts) {
    const card = pane.locator('[data-chat-row="avatar-rule-suggestion"]').filter({ hasText: text })
    // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
    await expect(card.getByRole('button', { name: 'Make it a rule', exact: true })).toBeVisible()
    // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
    expect(
      await card.evaluate((element) => {
        const latestUser = Array.from(
          document.querySelectorAll('[data-testid="avatar-pane"] [data-chat-row="user"]')
        ).at(-1)
        return (
          latestUser !== undefined &&
          Boolean(latestUser.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)
        )
      })
    ).toBe(true)
  }
  await captureAvatarWorkspace(page, testInfo, 'avatar-confirm-rule-in-chat')
  for (const text of texts) {
    const card = pane.locator('[data-chat-row="avatar-rule-suggestion"]').filter({ hasText: text })
    await card.getByRole('button', { name: 'Make it a rule', exact: true }).click()
    // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
    await expect(card).toHaveCount(0)
    // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
    await expect(
      pane.locator('[data-chat-row="avatar-rule-confirm"]').filter({ hasText: text })
    ).toContainText('Rule saved:')
  }
})
