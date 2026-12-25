import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Locator } from '@stablyai/playwright-test'
import { EVALUATIONS, freezeBuiltInFamily, openEvaluationsPanel } from './helpers/evaluations-panel'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { ASYNC_REVIEWER, FAULTY_CHANGE, livePlan, STALE_FINDING } from './helpers/live-comparison'
import { expect } from './helpers/quirky-app'
import { test } from './helpers/structured-claude-stub'

const FAMILY = 'issue-1012-stale-completion'
// Quirky holds a chat to a cost only with a model whose price it knows.
const MODEL = 'claude-opus-4-5'
const base = livePlan()
const plan = livePlan({
  arms: base.arms.map((arm) => ({ ...arm, model: MODEL })),
  budget: { ...base.budget, maxReviews: 4, maxSpend: { currency: 'USD', micros: '4000000' } }
})
const report = (findings: object[]) => JSON.stringify({ version: 1, findings })

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({ [EVALUATIONS]: ['folder:evaluations-live'] })
  }
})

test('compares two reviewers in read-only chats, over the Claude stand-in', async ({
  quirkyPage: page,
  electronApp,
  claudeStub,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(420_000)
  const saveForStub = (name: string, value: unknown) =>
    writeFile(join(dirname(claudeStub.launchLog), name), JSON.stringify(value))
  // Quirky isolates no older Claude.
  await saveForStub('agent-version.json', '2.1.300')
  await saveForStub('turn-cost.json', { inputTokens: 100, outputTokens: 10, usd: 0.2 })
  await saveForStub('replies.json', {
    model: MODEL,
    replies: [
      { words: [ASYNC_REVIEWER, FAULTY_CHANGE], text: report([STALE_FINDING]) },
      { words: [], text: report([]) }
    ]
  })
  await page.evaluate(
    (claude) => window.__store?.getState().updateSettings({ agentCmdOverrides: { claude } }),
    buildFakeAgentCommandOverride(claudeStub.command)
  )

  const folder = await mkdtemp(join(tmpdir(), 'evaluations-live-'))
  registerPostElectronShutdownCleanup(() => rm(folder, { recursive: true, force: true }))
  const panel = await openEvaluationsPanel(page, electronApp, folder)
  const { frame, region, press } = panel
  const captureThemes = (name: string, from: Locator) =>
    panel.captureThemes(name, from, ['Reviewers', plan.name])
  try {
    await press('Datasets')
    await press('Add the built-in cases')
    await freezeBuiltInFamily(panel, FAMILY)

    await press('Reviewers')
    await expect(frame.getByText('No comparisons yet')).toBeVisible()
    await panel.chooseFile('Add a comparison…', plan)
    await expect(frame.getByText('Approving starts 4 reviews')).toBeVisible()
    await captureThemes('live-comparison-plan', region('Progress'))
    await press('Approve and start')

    await expect(frame.getByText('Reviews ended: 4/4')).toBeVisible({ timeout: 180_000 })
    const all = region('Results')
    await expect(all).toContainText('Known defects found0/1 (0%)1/1 (100%)')
    await expect(all).toContainText('Completed reviews2/22/2')
    await captureThemes('live-comparison-results', all)

    const launches = (await readFile(claudeStub.launchLog, 'utf8')).split('\n')
    const chats = launches.filter((line) => line.includes('--session-id'))
    expect(chats).toHaveLength(4)
    for (const chat of chats) {
      expect(chat).toContain(MODEL)
    }
  } finally {
    await panel.close()
  }
})
