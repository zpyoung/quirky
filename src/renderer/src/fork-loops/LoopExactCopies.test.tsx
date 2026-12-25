// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HandoffResourceRef } from '../../../packages/plugin-sdk/handoff'
import { LoopExactCopies } from './LoopExactCopies'

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.rpc }))

const PROVIDER = 'quirky.project-resources'
const listed = (id: string, origin: object = {}) => ({
  id,
  revision: `rev-${id}`,
  digest: id.padEnd(64, '0'),
  label: `${id}.ts`,
  origin: { kind: 'project-path', workspace: 'app', lines: null, uncommitted: null, ...origin },
  characters: 12_000,
  capturedAt: Date.UTC(2020, 0, 15, 12)
})
const page = (items: object[], nextCursor: string | null = null) => ({
  available: true,
  result: { ok: true, value: { items, total: items.length, nextCursor } }
})
const refTo = (id: string, required = true): HandoffResourceRef => ({
  provider: PROVIDER,
  id,
  revision: `rev-${id}`,
  digest: id.padEnd(64, '0'),
  required
})

let chosen: readonly HandoffResourceRef[]
function Picker({
  start,
  workspace
}: {
  start: HandoffResourceRef[]
  workspace: string | null
}): React.JSX.Element {
  const [current, setCurrent] = useState<readonly HandoffResourceRef[]>(start)
  chosen = current
  return (
    <LoopExactCopies
      chosen={current}
      workspace={workspace}
      isTooMany={false}
      onChange={setCurrent}
      idPrefix="loop"
    />
  )
}
const show = (start: HandoffResourceRef[] = [], workspace: string | null = 'folder:notes') =>
  render(<Picker start={start} workspace={workspace} />)

beforeEach(() => mocks.rpc.mockReset())
afterEach(cleanup)

it('offers every copy the project has, and requires a chosen one until told otherwise', async () => {
  mocks.rpc
    .mockResolvedValueOnce(
      page([listed('a', { lines: { start: 3, end: 9 }, uncommitted: true })], 'next')
    )
    .mockResolvedValueOnce(page([listed('b', { kind: 'snippet', workspace: null })]))
  show()
  const first = await screen.findByRole('checkbox', { name: 'a.ts' })
  expect(first).toHaveAccessibleDescription(
    /^Lines 3–9 · Working files in app, different from the last commit · Copied .*2020/
  )
  expect(screen.getByRole('checkbox', { name: 'b.ts' })).toHaveAccessibleDescription(
    /^Text snippet · Copied /
  )
  expect(mocks.rpc.mock.calls.map(([, , params]) => params)).toEqual(
    [{}, { cursor: 'next' }].map((input) => ({
      pluginKey: PROVIDER,
      workspace: 'folder:notes',
      name: 'inputs.list',
      version: 1,
      input
    }))
  )

  fireEvent.click(first)
  fireEvent.click(screen.getByRole('checkbox', { name: 'b.ts' }))
  expect(chosen).toEqual([refTo('a'), refTo('b')])
  expect(screen.getByRole('status')).toHaveTextContent('24,000 characters')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Required: a.ts' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'b.ts' }))
  expect(chosen).toEqual([refTo('a', false)])
})

it('gives back an optional copy as optional when it is unticked and ticked again', async () => {
  mocks.rpc.mockResolvedValueOnce(page([listed('a'), listed('b')]))
  show([refTo('a', false)])
  const [saved, added] = [
    await screen.findByRole('checkbox', { name: 'a.ts' }),
    screen.getByRole('checkbox', { name: 'b.ts' })
  ]
  fireEvent.click(added)
  fireEvent.click(screen.getByRole('checkbox', { name: 'Required: b.ts' }))
  for (const box of [saved, added, saved, added]) {
    fireEvent.click(box)
  }
  expect(chosen).toEqual([refTo('a', false), refTo('b', false)])
})

it('keeps a chosen copy that is no longer offered until the person removes it', async () => {
  mocks.rpc.mockResolvedValueOnce(page([listed('a')]))
  show([refTo('gone')])
  await screen.findByRole('checkbox', { name: 'a.ts' })
  const gone = screen.getByRole('checkbox', { name: 'Exact copy 1' })
  expect(gone).toHaveAccessibleDescription('Not available')
  expect(chosen).toEqual([refTo('gone')])
  fireEvent.click(gone)
  expect(chosen).toEqual([])
})

it.each([
  [page([]), 'No exact copies yet. Save one from Project Resources.'],
  [
    { available: false, reason: 'not_enabled' },
    'Turn on Project Resources to choose exact copies.'
  ],
  [{ available: false, reason: 'incompatible' }, 'Update Project Resources to choose exact copies.']
])('says why there is nothing to choose: %j', async (answer, text) => {
  mocks.rpc.mockResolvedValueOnce(answer)
  show()
  expect(await screen.findByText(text)).toBeInTheDocument()
})

it('tells a refused project from a failed read, which can be tried again', async () => {
  mocks.rpc.mockRejectedValueOnce(
    Object.assign(new Error('scope_denied'), { code: 'scope_denied' })
  )
  show()
  expect(await screen.findByText(/^Choose this project for Project Resources/)).toBeInTheDocument()
  cleanup()

  mocks.rpc
    .mockRejectedValueOnce(new Error('worker stopped'))
    .mockResolvedValueOnce(page([listed('a')]))
  show([refTo('a', false)])
  const retry = await screen.findByRole('button', { name: 'Try again' })
  expect(screen.queryByText('Not available')).not.toBeInTheDocument()
  fireEvent.click(retry)
  expect(await screen.findByRole('checkbox', { name: 'a.ts' })).toBeChecked()
  expect(screen.getByRole('checkbox', { name: 'Required: a.ts' })).not.toBeChecked()
})

it('asks nobody when another computer has the project', () => {
  show([refTo('a')], null)
  expect(
    screen.getByText('Choose exact copies in Quirky on the computer that has this project.')
  ).toBeInTheDocument()
  expect(mocks.rpc).not.toHaveBeenCalled()
  expect(chosen).toEqual([refTo('a')])
})
