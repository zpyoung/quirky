// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createPipelineRunClient } from '../../plugins/evaluations/src/pipeline-run-client'
import { stageMayBeTruncated } from '../../plugins/evaluations/src/store/run-observations'
import { runsGetResult } from '../../plugins/pipelines/src/contracts/pipelines-exports-v1'
import {
  artifactsGetResult,
  runsEvidenceResult,
  runsSnapshotResult
} from '../../plugins/pipelines/src/contracts/pipelines-exports-v2'
import type { EvidenceRecord } from '../../plugins/pipelines/src/contracts/replay-records-v2'
import {
  FIXTURE_PROJECT,
  TwoRepositoryRun
} from '../../plugins/pipelines/src/replay/two-repository-run-fixture'
import plugin from '../../plugins/pipelines/src/worker'
import { openPipelinesPanel } from './helpers/pipelines-panel-document'

const { contributes } = z
  .object({
    contributes: z.object({
      commands: z.array(z.object({ id: z.string() })),
      provides: z.array(
        z.object({
          name: z.string(),
          version: z.number(),
          handler: z.string(),
          consumers: z.array(z.string())
        })
      ),
      liveResources: z.array(z.object({ handler: z.string() }))
    })
  })
  .parse(JSON.parse(readFileSync('plugins/pipelines/quirky-plugin.json', 'utf8')))
const cleanups: (() => void)[] = []

afterEach(() => {
  plugin.dispose?.()
  document.body.innerHTML = ''
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

/** The real worker over a finished run, reached through its declared routes. */
async function open(keepContent: boolean) {
  const run = new TwoRepositoryRun(keepContent)
  cleanups.push(() => run.dispose())
  await run.play()
  await run.readDiffs()
  const approved = [FIXTURE_PROJECT]
  const context = (kind: string, subject: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reads and settings used here need only these host capabilities.
    ({
      invocation: { kind, subject, projectKeys: [FIXTURE_PROJECT] },
      profile: {
        directory: async () => ({ path: join(run.directory, 'profile'), generation: 'current' })
      },
      projects: {
        catalog: async () => ({
          approved,
          projects: [{ id: 'shop', displayName: 'Shop' }],
          folders: []
        })
      },
      agentUsage: { changes: async () => ({ items: [], cursor: null }) },
      requests: { send: async () => ({ available: false, reason: 'not_enabled' }) }
    }) as unknown as Context
  const invoke = await preparePlugin(plugin, [
    ...contributes.commands.map(({ id }) => id),
    ...contributes.provides.map(({ handler }) => handler),
    ...contributes.liveResources.map(({ handler }) => handler)
  ])
  const send =
    (newest: 1 | 2): Context['requests']['send'] =>
    async ({ name, version, input }) => {
      const route = contributes.provides.find(
        (provided) =>
          provided.name === name &&
          provided.version === version &&
          version <= newest &&
          provided.consumers.includes('quirky.evaluations')
      )
      if (!route) {
        return { available: false, reason: 'incompatible' }
      }
      const result = await invoke(route.handler, context('plugin', 'quirky.evaluations'), input)
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(64 * 1024)
      return { available: true, result: z.record(z.string(), z.unknown()).parse(result) }
    }
  const read = async (name: string, input: Record<string, unknown>, version = 2) => {
    const answer = await send(2)({
      pluginKey: 'quirky.pipelines',
      name,
      version,
      projectKey: FIXTURE_PROJECT,
      input: z.record(z.string(), z.json()).parse(input)
    })
    return answer.available ? answer.result : answer
  }
  return {
    run,
    approved,
    read,
    client: (newest: 1 | 2) => createPipelineRunClient({ send: send(newest) }, Date.now() + 30_000),
    panel: (kind: string, input: unknown) => invoke('panel.action', context(kind, 'owner'), input),
    show: () =>
      openPipelinesPanel((name, input) => invoke(name, context('desktop', 'owner'), input))
  }
}

async function wholeEvidence(f: Awaited<ReturnType<typeof open>>) {
  const records: EvidenceRecord[] = []
  let cursor: string | null = null
  do {
    const page: z.infer<typeof runsEvidenceResult> = runsEvidenceResult.parse(
      await f.read('runs.evidence', {
        runId: f.run.runId,
        limit: 10,
        ...(cursor ? { cursor } : {})
      })
    )
    records.push(...page.records)
    cursor = page.cursor
  } while (cursor)
  return records
}

/** Repeats the last check until version 1 has to drop records and version 2 needs several pages. */
function repeatChecks({ runs, runId }: TwoRepositoryRun, times: number): number {
  const run = runs.getRun(FIXTURE_PROJECT, runId)
  const checks = run?.stages.build?.gateResults
  const last = checks?.at(-1)
  if (!run || !checks || !last) {
    throw new Error('Expected a checked stage')
  }
  checks.push(...Array.from({ length: times }, () => ({ ...last, diagnostic: 'x'.repeat(900) })))
  runs.commitRun(run)
  return checks.length
}

it('gives Evaluations every record and the purpose, and an older Pipelines version 1 as before', async () => {
  const f = await open(false)
  const total = repeatChecks(f.run, 90)

  const current = await f.client(2).detail(FIXTURE_PROJECT, f.run.runId)
  expect(current).toMatchObject({
    truncated: false,
    run: { purpose: 'replay', parentRunId: 'run_original' }
  })
  expect(current.stages.map(({ stageId }) => stageId)).toEqual(['build', 'review'])
  expect(current.stages[0]?.checks).toHaveLength(total)
  expect(current.stages.some(stageMayBeTruncated)).toBe(false)
  expect((await f.client(2).list(FIXTURE_PROJECT, null)).runs[0]).toMatchObject({
    runId: f.run.runId,
    purpose: 'replay'
  })

  const older = await f.client(1).detail(FIXTURE_PROJECT, f.run.runId)
  expect(older.run.purpose).toBeUndefined()
  expect(older.stages[0]?.checks).toHaveLength(50)
  expect(older.stages.some(stageMayBeTruncated)).toBe(true)
  const answered = runsGetResult.parse(await f.read('runs.get', { runId: f.run.runId }, 1))
  expect(answered.stages.map(({ checks }) => checks.length)).toEqual(
    older.stages.map(({ checks }) => checks.length)
  )
})

it('pages the evidence and its bodies, and stops both when the project grant is revoked', async () => {
  const f = await open(true)
  const records = await wholeEvidence(f)
  expect(records).toEqual(f.run.runs.replay.ledger.records(FIXTURE_PROJECT, f.run.runId))
  const snapshot = runsSnapshotResult.parse(await f.read('runs.snapshot', { runId: f.run.runId }))
  expect(snapshot.members.map(({ finalCommit }) => finalCommit)).toEqual([
    f.run.head('service'),
    f.run.head('web')
  ])
  const finding = records.find((record) => record.record === 'finding')
  if (finding?.record !== 'finding') {
    throw new Error('Expected a finding')
  }
  const body = () => f.read('artifacts.get', { artifactId: finding.detail.id })
  expect(artifactsGetResult.parse(await body())).toMatchObject({
    state: 'available',
    artifact: finding.detail,
    nextOffset: null
  })
  await expect(f.read('artifacts.get', { artifactId: 'art_unknown' })).rejects.toThrow('not_found')

  f.approved.length = 0
  await expect(body()).rejects.toThrow('scope_denied')
  await expect(f.read('runs.evidence', { runId: f.run.runId })).rejects.toThrow('scope_denied')
})

const card = () => document.querySelector<HTMLElement>('[aria-label="Run content"]')
const inCard = <Node extends Element>(selector: string, kind: new () => Node, text = '') => {
  const found = [...(card()?.querySelectorAll(selector) ?? [])].find(
    (node) => !text || node.textContent === text
  )
  if (!(found instanceof kind)) {
    throw new Error(`Missing ${selector} ${text}`)
  }
  return found
}
const press = (text: string) => inCard('button', HTMLButtonElement, text).click()

it('lets only the owner at the computer keep run content, for as long as they choose, and delete it', async () => {
  const f = await open(true)
  f.show()
  await vi.waitFor(() =>
    expect(document.getElementById('status-line')?.textContent).toMatch(/runs/)
  )
  document.querySelector<HTMLButtonElement>('[data-tab="settings"]')?.click()
  expect(card()?.textContent).toMatch(/\d+ KB kept for this project/)

  press('Delete kept content')
  press('Cancel')
  press('Delete kept content')
  press('Delete')
  await vi.waitFor(() =>
    expect(card()?.textContent).toContain('No run content is kept for this project.')
  )
  const finding = (await wholeEvidence(f)).find((record) => record.record === 'finding')
  expect(
    await f.read('artifacts.get', {
      artifactId: finding?.record === 'finding' ? finding.detail.id : ''
    })
  ).toMatchObject({ state: 'unavailable', reason: 'deleted' })

  const keep = inCard('[type="checkbox"]', HTMLInputElement)
  expect(keep.checked).toBe(true)
  keep.click()
  const days = inCard('[type="number"]', HTMLInputElement)
  days.value = '7'
  days.dispatchEvent(new Event('input'))
  press('Save')
  await vi.waitFor(() => expect(f.run.runs.replay.keepsContent(FIXTURE_PROJECT)).toBe(false))
  await vi.waitFor(() =>
    expect(inCard('[type="number"]', HTMLInputElement)).toMatchObject({
      value: '7',
      disabled: false
    })
  )
  await expect(
    f.panel('paired-device', {
      projectKey: FIXTURE_PROJECT,
      action: 'settings.changeReplayContent',
      payload: { change: 'settings', keepContent: true, retentionDays: 365 }
    })
  ).rejects.toThrow('scope_denied')
  expect(f.run.runs.replay.keepsContent(FIXTURE_PROJECT)).toBe(false)
})
