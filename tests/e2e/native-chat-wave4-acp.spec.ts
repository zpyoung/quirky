import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { expect, test as base } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatView } from './helpers/native-chat-view'

const cases = [
  { agent: 'kimi', label: 'Kimi', ask: 'default' },
  { agent: 'copilot', label: 'GitHub Copilot', ask: 'off' },
  { agent: 'cursor', label: 'Cursor', ask: 'ask' },
  { agent: 'hermes', label: 'Hermes', ask: 'ask' },
  { agent: 'antigravity', label: 'Antigravity', ask: 'default' }
] as const

const test = base.extend<{ acpCommands: Record<(typeof cases)[number]['agent'], string> }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks destructure the inputs.
  acpCommands: async ({}, provideFixture) => {
    const dir = await mkdtemp(join(tmpdir(), 'quirky-wave4-acp-'))
    const command = {
      kimi: join(dir, 'kimi'),
      copilot: join(dir, 'copilot'),
      cursor: join(dir, 'cursor-agent'),
      hermes: join(dir, 'hermes'),
      antigravity: join(dir, 'agy')
    }
    const quote = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`
    const script = quote(resolve('tests/e2e/fixtures/wave4-acp-stub.cjs'))
    try {
      for (const { agent } of cases) {
        await writeFile(
          command[agent],
          `#!/bin/sh\nexec ${quote(process.execPath)} ${script} ${agent} "$@"\n`,
          { mode: 0o700 }
        )
      }
      await provideFixture(command)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
  launchEnv: async ({ acpCommands }, provideFixture) => {
    await provideFixture({ PATH: [dirname(acpCommands.kimi), '/usr/bin', '/bin'].join(delimiter) })
  }
})

for (const { agent, label, ask } of cases) {
  test(`${label} opens from Chat and answers without inheriting Full access`, async ({
    quirkyPage: page,
    acpCommands,
    electronApp
  }) => {
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    if (agent === 'antigravity') {
      const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
      const legacy = join(userData, 'antigravity-chat', 'antigravity-acp')
      await mkdir(legacy, { recursive: true, mode: 0o700 })
      await writeFile(join(legacy, 'antigravity-oauth-token'), 'scripted-e2e-login', {
        mode: 0o600
      })
    }
    await page.evaluate(
      async ({ agent, command }) => {
        await window.__store?.getState().updateSettings({
          defaultTuiAgent: agent,
          newChatEngine: { agent },
          nativeChatPermissionMode: 'full-access',
          agentCmdOverrides: { [agent]: command }
        })
      },
      { agent, command: buildFakeAgentCommandOverride(acpCommands[agent]) }
    )

    await page.getByRole('button', { name: 'New tab' }).click({ force: true })
    await page.getByRole('menuitem', { name: 'New agent', exact: true }).click()
    const picker = page.locator('[data-agent-launch-picker]')
    await picker.getByRole('button', { name: 'Chat', exact: true }).click()
    const engine = picker.getByLabel('Chat engine').getByText(label, { exact: true })
    await engine.click()
    await picker.getByRole('button', { name: 'Done', exact: true }).click()
    const chat = chatView(page)
    await chatComposer(chat).click()
    await page.keyboard.type('Reply from this ACP session')
    await chatSendButton(chat).click()
    await expect(chat.getByText(`${agent} replied with permission ${ask}.`)).toBeVisible({
      timeout: 30_000
    })
  })
}
