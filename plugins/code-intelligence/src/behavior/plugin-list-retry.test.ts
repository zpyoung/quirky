import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { cited, comparedCommits } from '../fixtures/compared-sources'
import type { BehaviorResult } from './behavior-contract'

/** `plugin-panels.ts` before (a6470eca) and after (76e2985f) quirky#1319, byte for byte. */
const PATH = 'src/renderer/src/store/plugin-panels.ts'
const DIGESTS = {
  before: '758c5c7abbbd1e7cee8d5b6025abc62160f9db96b60cd1208844fad686432288',
  after: 'a5b64da2bc30ce78a33903b83f3ee3042cf9700b1bdf37a6018d56c45d5483ec'
}

const source = (side: keyof typeof DIGESTS) => ({
  [PATH]: readFileSync(
    new URL(`../fixtures/plugin-list-retry/${side}.ts.txt`, import.meta.url),
    'utf8'
  )
})

function retry(result: BehaviorResult, kind: string) {
  return result.changes.find(
    (one) => one.kind === kind && one.capability.symbol === 'schedulePluginListRetry'
  )
}

it('recovers the retry policy that quirky#1319 changed, and calls the risk conditional', async () => {
  const { result } = await comparedCommits(source('before'), source('after'))
  expect(result.status).toBe('ok')
  expect(result.changes.slice(0, 3).map(({ kind, materiality }) => [kind, materiality])).toEqual([
    ['retry_limit_changed', 'high'],
    ['retry_condition_changed', 'high'],
    ['retry_delay_changed', 'high']
  ])

  const limit = retry(result, 'retry_limit_changed')
  expect(limit?.before?.limit).toEqual({ value: 2, label: 'PLUGIN_LIST_MAX_RETRIES' })
  expect(limit?.after?.limit).toBeNull()
  expect(limit?.before?.citations.map(({ contentDigest }) => contentDigest)).toContain(
    DIGESTS.before
  )
  expect(cited(limit, 'before')).toEqual(
    expect.arrayContaining([
      ['value', PATH, 'PLUGIN_LIST_MAX_RETRIES = 2'],
      ['condition', PATH, 'pluginListRetryAttempt >= PLUGIN_LIST_MAX_RETRIES']
    ])
  )

  const delay = retry(result, 'retry_delay_changed')
  expect(delay?.before?.delay).toEqual({ kind: 'computed' })
  expect(delay?.after?.delay).toEqual({ kind: 'capped', ms: 5000 })
  expect(delay?.after?.citations[0]?.contentDigest).toBe(DIGESTS.after)
  expect(cited(delay, 'after')).toEqual(
    expect.arrayContaining([
      ['value', PATH, 'PLUGIN_LIST_MAX_RETRY_MS = 5000'],
      ['step', PATH, 'Math.min(delayMs * 2, PLUGIN_LIST_MAX_RETRY_MS)']
    ])
  )

  // An error of the whole list already caused a retry, so only the errored entry is new.
  const condition = retry(result, 'retry_condition_changed')
  expect(cited(condition, 'after').filter(([role]) => role === 'condition')).toEqual([
    ['condition', PATH, "plugin.status === 'errored'"]
  ])
  expect(cited(condition, 'before').filter(([role]) => role === 'condition')).toEqual([])

  const polling = {
    claim: 'sustained_polling',
    basis: 'conditional',
    assumptions: ['condition_keeps_holding', 'no_unmodeled_exit', 'target_matched_by_name'],
    delayMs: 5000
  }
  expect(limit?.inferred).toEqual([polling])
  expect(condition?.inferred).toEqual([polling])
  expect(result.checkOutcomes).toBe('unavailable')
  expect(result.equivalence).toBe('not_established')
})

it('names what starts the retries on each side', async () => {
  const { result } = await comparedCommits(source('before'), source('after'))
  const limit = retry(result, 'retry_limit_changed')
  for (const side of ['before', 'after'] as const) {
    expect(limit?.[side]?.path.map(({ symbol }) => symbol)).toContain('@call>@fetchPlugins')
  }
  expect(limit?.triggers.map(({ symbol }) => symbol)).toContain(
    'ensurePluginPanelsLoaded>@onChanged'
  )
})

it('gives the same change IDs for the same files in another index', async () => {
  const { result, compare, workspace } = await comparedCommits(source('before'), source('after'))
  const { host, refresh } = workspace
  host.state.disk.set('src/unrelated.ts', 'export const unrelated = 1')
  const later = await compare({ after: { generationId: await refresh() } })
  expect(later.after?.id).not.toBe(result.after?.id)
  expect(later.changes.map(({ id }) => id)).toEqual(
    expect.arrayContaining(result.changes.map(({ id }) => id))
  )
})
