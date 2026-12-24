// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { providerStart } from './provider-start.js'

it('approves the same Workstreams start again after a lost reply, without planning another', async () => {
  const planned: unknown[] = []
  const approved: unknown[] = []
  const started = new Set<unknown>()
  const call = vi.fn(async (name: string, input?: Record<string, unknown>) => {
    if (name === 'start.options') {
      return {}
    }
    if (name === 'start.plan') {
      planned.push(input)
      return {
        digest: `digest-${String(input?.operationId)}`,
        expiresAt: Date.now() + 60_000,
        request: {
          provider: input?.provider,
          workspace: input?.workspace,
          tracker: { id: 'WRK-1' },
          brief: 'Do the work'
        }
      }
    }
    approved.push(input)
    started.add(input?.digest)
    if (approved.length === 1) {
      throw new Error('The request timed out')
    }
    return { status: 'applied' }
  })
  const render = vi.fn()
  // mirrors the tracker, which reports a failed action and leaves the view as it was
  let work: Promise<unknown> = Promise.resolve()
  const perform = (action: () => Promise<unknown>) => {
    work = action().catch(() => undefined)
  }
  const view = providerStart(
    {
      call,
      perform,
      render,
      id: 'WRK-1',
      project: { name: 'Notes', workspaces: ['folder:/notes'] }
    },
    { uid: 'uid-1', revision: 1 }
  )
  document.body.replaceChildren(view.node)
  await view.load()
  const press = async (label: string) => {
    const found = [...view.node.querySelectorAll('button')].find(
      (node) => node.textContent === label
    )
    expect(found).toBeDefined()
    found?.click()
    await work
  }

  await press('Review start')
  await press('Approve start')
  await press('Approve start')

  expect(planned).toEqual([expect.objectContaining({ provider: 'quirky.workstreams' })])
  expect(approved).toEqual([approved[0], approved[0]])
  expect(started.size).toBe(1)
  expect(render).toHaveBeenCalledWith('Detail', 'WRK-1')
})
