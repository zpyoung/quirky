import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { SUPPORTED, test } from './helpers/structured-claude-stub'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

test('runs a saved Chat automation in a native tab and collects its answer', async ({
  quirkyPage: page,
  claudeStub
}) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const command = buildFakeAgentCommandOverride(claudeStub.command)
  const automationId = await page.evaluate(
    async ({ command, worktreeId }) => {
      const state = window.__store?.getState()
      if (!state) {
        throw new Error('Missing renderer store')
      }
      await state.updateSettings({ agentCmdOverrides: { claude: command } })
      const reply = await window.api.runtime.call({
        method: 'automation.create',
        params: {
          name: 'Native automation fixture',
          prompt: 'Reply with the fixture text.',
          agentId: 'claude',
          launchSurface: 'chat',
          launchOverrides: {
            model: 'sonnet',
            optionValues: { effort: 'high', permissionMode: 'ask' }
          },
          workspaceMode: 'existing',
          workspace: `id:${worktreeId}`,
          timezone: 'UTC',
          rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
          dtstart: Date.now(),
          enabled: false
        }
      })
      if (!reply.ok) {
        throw new Error(reply.error.message)
      }
      const result = reply.result
      if (
        !result ||
        typeof result !== 'object' ||
        !('automation' in result) ||
        !result.automation ||
        typeof result.automation !== 'object' ||
        !('id' in result.automation) ||
        typeof result.automation.id !== 'string'
      ) {
        throw new Error('Automation create returned no id')
      }
      const id = result.automation.id
      const run = await window.api.runtime.call({ method: 'automation.runNow', params: { id } })
      if (!run.ok) {
        throw new Error(run.error.message)
      }
      return id
    },
    { command, worktreeId }
  )

  await expect
    .poll(
      async () =>
        page.evaluate(
          async ({ automationId, worktreeId }) => {
            const reply = await window.api.runtime.call({
              method: 'automation.runs',
              params: { automationId }
            })
            if (
              !reply.ok ||
              !reply.result ||
              typeof reply.result !== 'object' ||
              !('runs' in reply.result) ||
              !Array.isArray(reply.result.runs)
            ) {
              return null
            }
            const run: unknown = reply.result.runs[0]
            const chatId =
              run && typeof run === 'object' && 'chatSessionId' in run ? run.chatSessionId : null
            const chatOpen = Boolean(
              chatId &&
              window.__store
                ?.getState()
                .unifiedTabsByWorktree[worktreeId]?.some(
                  (tab) => tab.contentType === 'agent-session' && tab.entityId === chatId
                )
            )
            return { run, chatOpen }
          },
          { automationId, worktreeId }
        ),
      { timeout: 30_000 }
    )
    .toMatchObject({
      chatOpen: true,
      run: {
        status: 'completed',
        sessionKind: 'chat',
        terminalSessionId: null,
        launchSettings: {
          options: {
            model: { value: 'sonnet' },
            effort: { value: 'high' },
            permissionMode: { value: 'ask' }
          }
        },
        outputSnapshot: { content: 'Stub reply.' }
      }
    })
})
