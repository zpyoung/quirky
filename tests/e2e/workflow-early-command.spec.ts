import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkflowRoute } from '../../src/shared/rpc-contract/agent-session-workflow-params'
import { createStructuredAgentSessionId } from '../../src/shared/structured-agent-session-create'
import { holdWorkflowCatalog, releaseWorkflowCatalog } from './helpers/hold-workflow-catalog'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { test } from './helpers/structured-claude-stub'
import { approveWorkflow, configureWorkflowStub, openWorkflowChat } from './helpers/workflow-chat'
import { linkWorkflowPanel } from './helpers/workflow-delivery'

test.use({
  profileSetup: {
    prepare: async (dir) => {
      const path = join(dir, 'quirky-data.json')
      const profile = JSON.parse(await readFile(path, 'utf8'))
      profile.settings.pluginSystemEnabled = true
      await writeFile(path, JSON.stringify(profile))
    }
  }
})

const projects: string[] = JSON.parse(readFileSync('config/plugin-projects.json', 'utf8'))
for (const name of projects.filter((name) => existsSync(join('plugins', name, 'fixture.json')))) {
  test(`a command sent before the chat knows its workflows still starts one · ${name}`, async ({
    electronApp,
    quirkyPage: page,
    claudeStub
  }, info) => {
    test.setTimeout(180000)
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    const linked = await linkWorkflowPanel(name, page)
    const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
    try {
      const spec = JSON.parse(readFileSync(join('plugins', name, 'fixture.json'), 'utf8'))
      await configureWorkflowStub(page, claudeStub, { ...spec, sequence: [[]] })
      await approveWorkflow(page, linked.key)
      const catalog = () => phone.call<WorkflowRoute[]>('plugins.workflowCatalog', {})
      await expect.poll(async () => (await catalog()).map((r) => r.pluginKey)).toContain(linked.key)
      const route = (await catalog()).find((r) => r.pluginKey === linked.key)!

      await holdWorkflowCatalog(electronApp)
      const sessionId = createStructuredAgentSessionId('claude', randomUUID)
      const chat = await openWorkflowChat(page, phone, route, worktreeId, sessionId)
      await expect(chat.getByText('Waiting for the chat to load before sending…')).toBeVisible()
      await expect(chat.getByRole('button', { name: 'Cancel send', exact: true })).toBeVisible()
      const dir = info.outputPath('appearance-screenshots')
      await mkdir(dir, { recursive: true })
      await page.screenshot({ path: join(dir, 'workflow-command-waiting.png') })
      await releaseWorkflowCatalog(electronApp)

      const card = chat.locator('iframe[data-workflow-panel="transcript"]').first().contentFrame()
      await expect(card.getByRole('radio', { name: spec.answer, exact: true })).toBeVisible({
        timeout: 45000
      })
      await expect(chat.getByText('Waiting for the chat to load before sending…')).toHaveCount(0)
    } finally {
      await releaseWorkflowCatalog(electronApp)
      phone.dispose()
      await linked.close()
    }
  })
}
