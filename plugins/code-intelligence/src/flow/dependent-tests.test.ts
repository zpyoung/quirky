import { expect, it } from 'vitest'
import { z } from 'zod'
import { indexedWorkspace } from '../fixtures/indexed-workspace'
import { flowResult } from './flow-contract'

const answered = z.object({ ok: z.literal(true), value: flowResult })
const SHAPES = {
  'src/shape.ts': 'export interface Shape { area(): number }\n',
  'src/box.ts': `import type { Shape } from './shape'
export const box: Shape = { area: () => 1 }
export function boxes() { return [box] }
`,
  'src/box.test.ts': `import { boxes } from './box'
it('has an area', () => { boxes() })
`,
  'src/clock.ts': 'export function now() { return 1 }\n',
  'src/clock.test.ts': `import { now } from './clock'
it('ticks', () => { now() })
`
}
const start = { path: 'src/shape.ts', symbol: 'Shape' }

it('names the test of a file that only implements a changed interface, and no other test', async () => {
  const { call, refresh } = indexedWorkspace(SHAPES)
  const index = { generationId: await refresh() }
  const { value } = answered.parse(
    await call('change_impact', { index, start, relatedTests: true })
  )
  expect(value.steps.flatMap(({ from }) => from?.path ?? [])).toEqual(['src/box.ts'])
  expect(value.relatedTests).toEqual({
    items: [
      {
        from: expect.objectContaining({ path: 'src/box.test.ts', test: true }),
        uses: 'src/box.ts',
        status: 'candidate',
        reason: 'tests_dependent_file',
        citations: [expect.objectContaining({ role: 'site', path: 'src/box.test.ts' })]
      }
    ],
    omitted: 0
  })
})

it('gives a client that does not ask for related tests the answer it always got', async () => {
  const { call, refresh } = indexedWorkspace(SHAPES)
  const index = { generationId: await refresh() }
  const asked = answered.parse(await call('change_impact', { index, start, relatedTests: true }))
  const plain = answered.parse(await call('change_impact', { index, start }))
  const { relatedTests: _tests, ...rest } = asked.value
  expect(plain.value).toEqual(rest)
  expect(plain.value).not.toHaveProperty('relatedTests')
  expect(await call('trace_flow', { index, start, relatedTests: true })).toMatchObject({
    ok: false,
    code: 'invalid_argument'
  })
})

it('says what else an ambiguous caller may call', async () => {
  const { call, refresh } = indexedWorkspace({
    'src/local.ts': 'export function save() {}\n',
    'src/remote.ts': 'export function save() {}\n',
    'src/stores.ts': `export * from './local'\nexport * from './remote'\n`,
    'src/editor.ts': `import { save } from './stores'\nexport function close() { save() }\n`
  })
  const { value } = answered.parse(
    await call('change_impact', {
      index: { generationId: await refresh() },
      start: { path: 'src/local.ts', symbol: 'save' }
    })
  )
  expect(value.steps[1]).toMatchObject({
    status: 'ambiguous',
    from: { path: 'src/editor.ts', symbol: 'close' },
    citations: [{ role: 'site', path: 'src/editor.ts' }],
    candidates: [{ path: 'src/remote.ts', symbol: 'save' }]
  })
})
