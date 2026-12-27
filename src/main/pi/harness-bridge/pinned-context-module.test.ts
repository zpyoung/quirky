import { describe, expect, it, vi } from 'vitest'
import { ChatContext } from '../../native-chat/chat-context/chat-context'
import type { HostModuleCall } from './host-module'
import { pinnedContextModule } from './pinned-context-module'

const call = {
  scope: { host: 'local', workspace: 'repo::/work/app', session: 'session-1', generation: 'one' },
  note: vi.fn()
} as unknown as HostModuleCall

const available = {
  status: 'available' as const,
  items: [
    {
      resourceId: 'res_1',
      kind: 'snippet',
      policy: 'on-demand' as const,
      disposition: 'handle-offered' as const,
      revision: 1,
      bindingRevision: 1,
      deliveredBytes: 0,
      readCostBytes: 10,
      instructionAuthority: 'none' as const,
      handle: 'res-handle-abc'
    }
  ],
  unresolved: [],
  checkedAt: 123
}

// SAFETY: the manifest handler reads only scope fields, which the fake call provides.
const chatContext = () =>
  new ChatContext(() => {
    throw new Error('unused')
  })

describe('pinned-context manifest request', () => {
  it('asks the injected source and passes its answer through', async () => {
    const source = vi.fn(async () => available)
    const mod = pinnedContextModule(chatContext(), source)
    expect(await mod.requests.manifest?.({}, call)).toEqual(available)
    expect(source).toHaveBeenCalledOnce()
  })

  it('denies explicitly when no source is wired or the source fails', async () => {
    const bare = pinnedContextModule(chatContext())
    expect(await bare.requests.manifest?.({}, call)).toEqual({ status: 'unavailable' })
    const failing = pinnedContextModule(chatContext(), async () => {
      throw new Error('plugin off')
    })
    // Asked and unverifiable is a refusal, distinct from absent.
    expect(await failing.requests.manifest?.({}, call)).toEqual({ status: 'denied' })
  })

  it('notes only permitted items, never an exclusion count', async () => {
    const mod = pinnedContextModule(chatContext(), async () => available)
    const notes: (string | null)[] = []
    const noted = {
      ...call,
      note: (text: string | null) => notes.push(text)
    } as unknown as HostModuleCall
    mod.events.manifest?.stored(available, noted)
    expect(notes).toEqual([null])
    mod.events.manifest?.stored({ status: 'unavailable' }, noted)
    expect(notes.at(-1)).toBeNull()
    mod.events.manifest?.stored({ status: 'denied' }, noted)
    expect(notes.at(-1)).toContain('unavailable')
  })

  it('pluralizes the unresolved note for zero, one and many', () => {
    const mod = pinnedContextModule(chatContext(), async () => available)
    const notes: (string | null)[] = []
    const noted = {
      ...call,
      note: (text: string | null) => notes.push(text)
    } as unknown as HostModuleCall
    const answer = (offered: number, unresolved: number) => ({
      ...available,
      items: Array.from({ length: offered }, () => available.items).flat(),
      unresolved: Array.from({ length: unresolved }, () => ({
        resourceId: 'res_x',
        reason: 'missing' as const
      }))
    })
    mod.events.manifest?.stored(answer(1, 1), noted)
    expect(notes.at(-1)).toBe('Agent resources: 1 offered and 1 required input unresolved.')
    mod.events.manifest?.stored(answer(0, 1), noted)
    expect(notes.at(-1)).toBe('Agent resources: 0 offered and 1 required input unresolved.')
    mod.events.manifest?.stored(answer(2, 3), noted)
    expect(notes.at(-1)).toBe('Agent resources: 2 offered and 3 required inputs unresolved.')
  })
})
