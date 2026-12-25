import { readFile } from 'node:fs/promises'
import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import type { pluginToolCaller } from './plugin-tool-call'
import { expect } from './quirky-app'

type CallTool = ReturnType<typeof pluginToolCaller>

const FIXTURES = 'plugins/code-intelligence/src/fixtures'
export const LOOP_STEPS_FILE = `${FIXTURES}/interrupted-loop/steps.json`

/** Runs of an interrupted Loop. Their READMEs say how each one was recorded. */
export const RECORDED_RUNS = {
  recovered: {
    file: `${FIXTURES}/interrupted-loop/recovered.json`,
    run: 'loop-send-before-writing',
    spans: 4
  },
  failed: {
    file: `${FIXTURES}/interrupted-loop/failed.json`,
    run: 'loop-send-after-writing',
    spans: 4
  },
  duplicated: {
    file: `${FIXTURES}/prompt-once/recovered-and-duplicated.json`,
    run: 'loop-recovered-and-duplicated',
    spans: 6
  }
} as const

type RecordedRun = { name: keyof typeof RECORDED_RUNS; commit: string }

const approvalsWithState = z.object({ approvals: z.array(z.object({ state: z.string() })) })

/** Whoever exported the run recorded the commit it was built from. Here that is the test's own. */
export async function importSpans(
  callTool: CallTool,
  approvalId: string,
  { name, commit }: RecordedRun
): Promise<unknown> {
  const exported = await readFile(RECORDED_RUNS[name].file, 'utf8')
  const text = exported.replaceAll('a'.repeat(40), commit)
  return callTool('import_observations', { approvalId, export: { text } })
}

/** Asks for one recorded run as an agent would, and answers as its owner in Needs you. */
export async function importRun(
  page: Page,
  callTool: CallTool,
  { workspaceId, ...recorded }: RecordedRun & { workspaceId: string }
): Promise<string> {
  const { run, spans } = RECORDED_RUNS[recorded.name]
  const { approvalId } = z.object({ approvalId: z.string() }).parse(
    await callTool('request_observations', {
      binding: {
        workspaceId,
        source: 'loop-recovery',
        environment: 'ci',
        run,
        build: { kind: 'commit', digest: recorded.commit }
      }
    })
  )
  const inbox = page.getByTestId('needs-you-panel')
  if (!(await inbox.isVisible())) {
    await page.locator('[data-rail-tool="needs-you"]').click()
  }
  const row = inbox.locator('[data-needs-you-row]').filter({ hasText: 'loop-recovery' })
  await row.getByRole('button', { name: 'Review before deciding', exact: true }).click()
  await inbox.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(row).toHaveCount(0, { timeout: 15_000 })
  await expect
    .poll(async () => {
      const status = await callTool('observation_status', { approvalId })
      return approvalsWithState.parse(status).approvals[0]?.state
    })
    .toBe('active')
  expect(await importSpans(callTool, approvalId, recorded)).toMatchObject({
    receipt: { accepted: spans, rejected: 0 }
  })
  return approvalId
}
