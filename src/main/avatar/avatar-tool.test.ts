import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AVATAR_VERBS } from '../../shared/avatar/avatar-verbs'
import { AvatarGateError, type AvatarGate } from './avatar-gate'
import { createAvatarToolServer } from './avatar-tool'

const ToolsList = z.object({
  tools: z.array(
    z.looseObject({
      name: z.string(),
      description: z.string().optional(),
      inputSchema: z.looseObject({
        type: z.literal('object'),
        properties: z.looseObject({ verb: z.looseObject({ enum: z.array(z.string()) }) })
      })
    })
  )
})
const ToolCallResult = z.object({
  content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
  isError: z.boolean().optional()
})

type RequestHandler = (
  request: { method: string; params: unknown },
  extra: unknown
) => Promise<unknown>

// the SDK server exposes no public dispatch, so tests reach the MCP request handlers it registered
function mcpHandler(
  server: ReturnType<typeof createAvatarToolServer>,
  method: string
): RequestHandler {
  const handlers: unknown = Reflect.get(
    Reflect.get(server.instance, 'server') ?? {},
    '_requestHandlers'
  )
  const handler = handlers instanceof Map ? handlers.get(method) : undefined
  if (typeof handler !== 'function') {
    throw new Error(`no MCP handler for ${method}`)
  }
  return (request, extra) => Promise.resolve(handler(request, extra))
}

function fakeGate(invoke: AvatarGate['invoke']): Pick<AvatarGate, 'invoke'> {
  return { invoke }
}

describe('createAvatarToolServer', () => {
  it('lists one tool whose verbs are exactly the catalog', async () => {
    const server = createAvatarToolServer('avatar-session', fakeGate(vi.fn()))
    const listed = ToolsList.parse(
      await mcpHandler(server, 'tools/list')({ method: 'tools/list', params: {} }, {})
    )
    expect(listed.tools.map((tool) => tool.name)).toEqual(['quirky'])
    expect(listed.tools[0]?.inputSchema.properties.verb.enum).toEqual(
      AVATAR_VERBS.map((verb) => verb.name)
    )
  })

  it('describes the core verbs only, and points to verbs.find for the rest', async () => {
    const server = createAvatarToolServer('avatar-session', fakeGate(vi.fn()))
    const listed = ToolsList.parse(
      await mcpHandler(server, 'tools/list')({ method: 'tools/list', params: {} }, {})
    )
    const description = String(listed.tools[0]?.description)
    for (const verb of AVATAR_VERBS) {
      expect(description.includes(`- ${verb.name}:`), verb.name).toBe(verb.tier === 'core')
    }
    expect(description).toContain('verbs.find')
  })

  it('passes a verb found with verbs.find through to the gate with its own args', async () => {
    const invoke = vi.fn(async () => ({ result: { renamed: true } }))
    const server = createAvatarToolServer('avatar-session', fakeGate(invoke))
    const args = { worktree: 'billing', displayName: 'Fix flaky check' }
    const result = ToolCallResult.parse(
      await mcpHandler(server, 'tools/call')(
        {
          method: 'tools/call',
          params: { name: 'quirky', arguments: { verb: 'worktree.set', args } }
        },
        {}
      )
    )
    expect(result.isError).toBeUndefined()
    expect(invoke).toHaveBeenCalledWith('avatar-session', { verb: 'worktree.set', args })
  })

  it('routes a call to the gate with the bound session and returns its result', async () => {
    const invoke = vi.fn(async () => ({ result: { worktrees: [] }, checkId: 'chk_1' }))
    const server = createAvatarToolServer('avatar-session', fakeGate(invoke))
    const result = ToolCallResult.parse(
      await mcpHandler(server, 'tools/call')(
        {
          method: 'tools/call',
          params: { name: 'quirky', arguments: { verb: 'worktree.list', args: {}, host: 'env-1' } }
        },
        {}
      )
    )
    expect(invoke).toHaveBeenCalledWith('avatar-session', {
      verb: 'worktree.list',
      args: {},
      host: 'env-1'
    })
    expect(JSON.parse(result.content[0]?.text ?? '')).toEqual({
      ok: true,
      result: { worktrees: [] },
      checkId: 'chk_1'
    })
  })

  it('carries MCP cancellation to an in-flight gate call', async () => {
    const controller = new AbortController()
    const invoke = vi.fn(async (_sessionId: string, _call: unknown, signal?: AbortSignal) => {
      controller.abort()
      if (signal?.aborted) {
        throw new AvatarGateError('avatar_floor_cancelled', 'Cleanup stopped.')
      }
      return { result: { removed: true } }
    })
    const server = createAvatarToolServer('avatar-session', fakeGate(invoke))
    const result = ToolCallResult.parse(
      await mcpHandler(server, 'tools/call')(
        {
          method: 'tools/call',
          params: {
            name: 'quirky',
            arguments: {
              verb: 'worktree.rmBatch',
              args: { worktrees: ['finished'] }
            }
          }
        },
        { signal: controller.signal }
      )
    )
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.content[0]?.text ?? '')).toMatchObject({
      ok: false,
      error: { code: 'avatar_floor_cancelled' }
    })
  })

  it('returns a gate refusal as an error result', async () => {
    const invoke = vi.fn(async () => {
      throw new AvatarGateError('avatar_merge_not_allowed', 'Merging needs a rule that allows it.')
    })
    const server = createAvatarToolServer('avatar-session', fakeGate(invoke))
    const result = ToolCallResult.parse(
      await mcpHandler(server, 'tools/call')(
        {
          method: 'tools/call',
          params: {
            name: 'quirky',
            arguments: { verb: 'hostedReview.merge', args: { worktree: 'w' } }
          }
        },
        {}
      )
    )
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.content[0]?.text ?? '')).toEqual({
      ok: false,
      error: { code: 'avatar_merge_not_allowed', message: 'Merging needs a rule that allows it.' }
    })
  })
})
