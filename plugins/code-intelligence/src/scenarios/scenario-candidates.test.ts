import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { indexedWorkspace } from '../fixtures/indexed-workspace'

const PLAN = readFileSync(join(import.meta.dirname, '../fixtures/undo-turn/scenarios.md'), 'utf8')

it('lists the scenarios of a file as text that nobody approved', async () => {
  const { host, call } = indexedWorkspace({ 'docs/plan.md': PLAN })
  const list = (path: string) => call('list_scenarios', { workspaceId: host.workspaceId, path })
  expect(await list('docs/plan.md')).toMatchObject({
    ok: true,
    value: {
      status: 'ok',
      scenarios: ['SC-1', 'SC-2', 'SC-3', 'SC-6', 'SC-13'].map((id) => ({ id, approval: 'none' })),
      total: 5,
      cursor: null,
      toApprove: 'quirky heimdall propose-requirements'
    }
  })
  expect(await list('docs/gone.md')).toMatchObject({
    value: { status: 'unavailable', reason: 'file_unavailable' }
  })
  expect(await list('src/a.ts')).toMatchObject({ ok: false, code: 'invalid_argument' })
})

it('pages a long file and stops when the file changed in between', async () => {
  const long = Array.from(
    { length: 30 },
    (_, at) => `- **SC-${at + 1}: Case** **Given** a, **when** b, **then** c${at}.`
  ).join('\n')
  const { host, call } = indexedWorkspace({ 'plan.md': long })
  const list = (cursor?: string) =>
    call('list_scenarios', {
      workspaceId: host.workspaceId,
      path: 'plan.md',
      ...(cursor ? { cursor } : {})
    })
  const first = z
    .object({ value: z.object({ scenarios: z.array(z.unknown()), cursor: z.string() }) })
    .parse(await list()).value
  expect(first.scenarios).toHaveLength(25)
  expect(await list(first.cursor)).toMatchObject({
    value: {
      scenarios: ['26', '27', '28', '29', '30'].map((n) => ({ id: `SC-${n}` })),
      cursor: null
    }
  })
  host.state.disk.set('plan.md', PLAN)
  expect(await list(first.cursor)).toMatchObject({
    value: { status: 'stale', reason: 'source_changed' }
  })
})
