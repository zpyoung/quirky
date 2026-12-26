import { describe, expect, it } from 'vitest'
import { pinnedContext } from '../../../../plugins/pi-bolt/src/extension/pinned-context'

const run = {
  workspace: '/work/app',
  windowTokens: 1000,
  conversationTokens: 100,
  messageWaiting: () => false
}
const pinMessage = { role: 'user', content: [{ type: 'text', text: 'PINNED-TEXT' }], timestamp: 0 }

function fakeBridge(answers: {
  effective: () => Promise<unknown>
  manifest: () => Promise<unknown>
}) {
  const hooks = new Map<string, (event: never, facts: never) => Promise<unknown>>()
  const bridge = {
    hooks,
    reports: [] as [string, unknown][],
    statuses: [] as (string | null)[],
    tools: [] as string[],
    onTurnedOff: () => {},
    hook: (name: string, handler: (event: never, facts: never) => Promise<unknown>) => {
      hooks.set(name, handler)
    },
    request: async (name: string) =>
      name === 'effective' ? answers.effective() : answers.manifest(),
    report: (name: string, payload: unknown) => {
      bridge.reports.push([name, payload])
    },
    showStatus: (text: string | null) => {
      bridge.statuses.push(text)
    },
    offerTool: (tool: { name: string }) => {
      bridge.tools.push(tool.name)
    }
  }
  // SAFETY: the fake implements only the bridge surface pinned-context uses.
  pinnedContext.start(bridge as never)
  return bridge
}

const contextOf = (bridge: ReturnType<typeof fakeBridge>) =>
  bridge.hooks.get('context') as unknown as (
    event: { messages: unknown[] },
    facts: typeof run
  ) => Promise<{ messages: unknown[] } | undefined>
const providerOf = (bridge: ReturnType<typeof fakeBridge>) =>
  bridge.hooks.get('before_provider_request') as unknown as (
    event: { payload: unknown },
    facts: typeof run
  ) => Promise<void>

const effective = async () => ({
  text: 'PINNED-TEXT',
  entries: [{ id: 'pin_1', revision: '1' }]
})
const available = async () => ({ status: 'available', items: [], unresolved: [], checkedAt: 1 })

describe('pinned-context hook enforcement', () => {
  it('injects the reviewed pins exactly once and reports what the provider payload held', async () => {
    const bridge = fakeBridge({ effective, manifest: available })
    const context = contextOf(bridge)
    const first = await context({ messages: ['orig'] }, run)
    expect(first?.messages).toEqual([pinMessage, 'orig'])
    // A repeat build signal before the provider request injects nothing again.
    expect(await context({ messages: ['orig'] }, run)).toBeUndefined()
    await providerOf(bridge)(
      { payload: { messages: [{ role: 'user', content: 'PINNED-TEXT and orig' }] } },
      run
    )
    const sent = bridge.reports.filter(([name]) => name === 'request-sent')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.[1]).toMatchObject({ copies: 1, entries: [{ id: 'pin_1' }] })
    expect(bridge.tools).toEqual([])
  })

  it('drops previous pins when the ask fails instead of sending them stale', async () => {
    let fail = false
    const bridge = fakeBridge({
      effective: async () => {
        if (fail) {
          throw new Error('unreachable')
        }
        return effective()
      },
      manifest: available
    })
    const context = contextOf(bridge)
    expect((await context({ messages: ['orig'] }, run))?.messages).toEqual([pinMessage, 'orig'])
    await providerOf(bridge)({ payload: { messages: [] } }, run)
    fail = true
    expect(await context({ messages: ['orig'] }, run)).toBeUndefined()
    expect(bridge.statuses.at(-1)).toContain('wasn’t added')
  })

  it('blocks the request when a required input is unresolved or access is denied', async () => {
    const unresolved = fakeBridge({
      effective,
      manifest: async () => ({
        status: 'available',
        items: [],
        unresolved: [{ resourceId: 'res_1', reason: 'over_budget' }],
        checkedAt: 1
      })
    })
    const blocked = await contextOf(unresolved)({ messages: ['orig'] }, run)
    expect(blocked?.messages).toHaveLength(1)
    expect(JSON.stringify(blocked)).not.toContain('orig')
    expect(JSON.stringify(blocked)).not.toContain('PINNED-TEXT')
    expect(JSON.stringify(blocked)).toContain('over_budget')

    const denied = fakeBridge({
      effective,
      manifest: async () => ({ status: 'denied' })
    })
    const refused = await contextOf(denied)({ messages: ['orig'] }, run)
    expect(refused?.messages).toHaveLength(1)
    expect(JSON.stringify(refused)).toContain('revoked')
    expect(JSON.stringify(refused)).not.toContain('orig')
  })

  it('keeps pins flowing when the manifest is unavailable, as older Quirky answered', async () => {
    const bridge = fakeBridge({
      effective,
      manifest: async () => {
        throw new Error('no such request')
      }
    })
    const result = await contextOf(bridge)({ messages: ['orig'] }, run)
    expect(result?.messages).toEqual([pinMessage, 'orig'])
    expect(bridge.reports).toContainEqual(['manifest', { status: 'unavailable' }])
  })
})
