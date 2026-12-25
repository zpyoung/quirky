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

it.each([
  { workstreams: null, pipelines: null, offers: ['Workstream', 'Pipeline'], says: [] },
  {
    workstreams: null,
    pipelines: 'incompatible',
    offers: [],
    says: ['Pipelines unavailable. Update Pipelines to start with the full issue instructions.']
  },
  {
    workstreams: 'not_enabled',
    pipelines: null,
    offers: [],
    says: ['Workstreams unavailable. Enable the provider on this host.']
  },
  {
    workstreams: 'not_enabled',
    pipelines: 'workstreams_required',
    offers: [],
    says: [
      'Workstreams unavailable. Enable the provider on this host.',
      'Pipelines unavailable. Enable Workstreams on this host.'
    ]
  }
])(
  'offers what the host reports: Workstreams $workstreams, Pipelines $pipelines',
  async ({ workstreams, pipelines, offers, says }) => {
    const view = providerStart(
      {
        call: async (name: string) =>
          name === 'start.options'
            ? { workstreams, pipelines }
            : { items: [], cursor: null, blocked: [] },
        perform: vi.fn(),
        message: vi.fn(),
        project: { name: 'Notes', workspaces: ['folder:/notes'] }
      },
      { uid: 'uid-1', revision: 1 }
    )
    await view.load()
    const text = view.node.textContent ?? ''

    expect(
      [...view.node.querySelectorAll('select[name="provider"] option')].map(
        (option) => option.textContent
      )
    ).toEqual(offers)
    expect([...view.node.querySelectorAll('p')].map((node) => node.textContent)).toEqual(
      expect.arrayContaining(says)
    )
    expect(text.includes('Review start')).toBe(!workstreams || !pipelines)
  }
)

it('can review the listed pipeline at once when Workstreams is not offered', async () => {
  const pipeline = { id: 'fix', title: 'Fix', revision: 1, digest: 'a'.repeat(64) }
  const view = providerStart(
    {
      call: async (name: string) =>
        name === 'start.options'
          ? { workstreams: 'not_enabled', pipelines: null }
          : { items: [pipeline], cursor: null, blocked: [] },
      perform: vi.fn(),
      message: vi.fn(),
      project: { name: 'Notes', workspaces: ['folder:/notes'] }
    },
    { uid: 'uid-1', revision: 1 }
  )
  await view.load()

  await vi.waitFor(() =>
    expect(view.node.querySelector<HTMLButtonElement>('button.primary')?.disabled).toBe(false)
  )
})
