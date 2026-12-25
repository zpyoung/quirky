import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test, expect } from './helpers/quirky-app'
import {
  captureScreenshot,
  pinNeedsYouItem,
  unpinNeedsYouItem
} from './helpers/needs-you-pinned-item'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { holdForYou } from '../../src/main/avatar/avatar-floor-hold'
import { AskDb } from '../../src/main/fork-ask-question-tool/ask-db'
import { AskRegistry } from '../../src/main/fork-ask-question-tool/ask-registry'
import { setNeedsYouLedger } from '../../src/main/needs-you/needs-you-ledger'
import { trackApprovalAsks } from '../../src/main/needs-you/sources/approval'
import { sourceTestLedger } from '../../src/main/needs-you/sources/source-test-ledger.test-fixture'
import { prepareDefinitionChange } from '../../plugins/pipelines/src/library/definition-change'
import { DefinitionLibrary } from '../../plugins/pipelines/src/library/definition-library'
import { PipelinesDb } from '../../plugins/pipelines/src/store/pipelines-db'

const PROJECT = 'project:shop'
const SUMMARY = 'Edit pipeline “Feature” in Shop'

test('a pipeline edit shows its YAML, command and default changes before Approve', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const directory = mkdtempSync(path.join(tmpdir(), 'pipeline-change-card-'))
  const pipelines = new PipelinesDb(directory)
  const library = new DefinitionLibrary(pipelines)
  const feature = library.list(PROJECT).find(({ id }) => id === 'feature')
  if (!feature) {
    throw new Error('The Feature starter is missing')
  }
  const { lines } = prepareDefinitionChange(library, PROJECT, 'definitions_save', {
    id: 'feature',
    expectedRevision: feature.revision,
    yaml: feature.rawYaml
      .replace('check: tests-pass', 'check: tests-pass\n      command: pnpm test --run')
      .replace(/defaultFor:\n( {2}- .*\n)+/, 'defaultFor: []\n')
  })
  // the library's own preview, through the real floor hold, registry, approval source and ledger
  const db = new AskDb(':memory:')
  const registry = new AskRegistry(db)
  const host = sourceTestLedger()
  setNeedsYouLedger(host.ledger)
  const stopTracking = trackApprovalAsks(registry, (askId) => db.getAsk(askId)?.request_id ?? null)
  const holding = holdForYou(registry, {
    sessionId: 'pipeline-change',
    reasons: ['reviewed-change'],
    summary: SUMMARY,
    commands: [],
    prompts: [],
    originalText: null,
    worktreeId,
    verified: { display: lines },
    review: { pluginKey: 'quirky.pipelines', projectKey: PROJECT, recordId: 'feature' }
  })
  try {
    await expect.poll(() => host.ledger.snapshot().length).toBe(1)
    const [item] = host.ledger.snapshot()
    if (!item) {
      throw new Error('The pipeline change did not reach Needs you')
    }
    await pinNeedsYouItem(page, item)
    await page.locator('[data-rail-tool="needs-you"]').click()
    const row = page
      .getByTestId('needs-you-panel')
      .locator('[data-needs-you-row]')
      .filter({ hasText: SUMMARY })
    const approve = row.getByRole('button', { name: 'Approve', exact: true })
    await expect(approve).toHaveCount(0)
    await row.getByRole('button', { name: 'Review before deciding', exact: true }).click()
    const change = row.locator('p.whitespace-pre-wrap')
    await expect(change).toContainText(lines.join('\n'))
    await expect(change).toContainText('+      command: pnpm test --run')
    await expect(change).toContainText('"feature" stops being the default')
    await expect(approve).toBeVisible()
    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate(
        (theme) => window.__store?.getState().updateSettingsOrThrow({ theme }),
        theme
      )
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
      await change.evaluate((element) => element.scrollIntoView({ block: 'start' }))
      await captureScreenshot(
        page,
        testInfo.outputPath('appearance-screenshots', `pipeline-change-${theme}.png`)
      )
      await approve.scrollIntoViewIfNeeded()
      await captureScreenshot(
        page,
        testInfo.outputPath('appearance-screenshots', `pipeline-change-approve-${theme}.png`)
      )
    }
  } finally {
    await unpinNeedsYouItem(page)
    const [pending] = db.listPending()
    if (pending) {
      registry.cancel(pending.ask_id, 'user')
    }
    await holding
    stopTracking()
    setNeedsYouLedger(null)
    host.dispose()
    db.close()
    pipelines.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
