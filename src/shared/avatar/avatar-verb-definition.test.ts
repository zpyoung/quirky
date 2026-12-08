import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { inHostVerb, rpcVerb, type AvatarRpcVerb } from './avatar-verb-definition'

const argsSchema = z.object({ op: z.enum(['a', 'b', 'bad']), id: z.string() })

const routed = rpcVerb({
  name: 'thing.update',
  summary: 'update a thing',
  effect: 'mutate',
  args: argsSchema,
  methods: ['thing.a', 'thing.b'],
  routes: (args) => ({
    method: args.op === 'a' ? 'thing.a' : args.op === 'b' ? 'thing.b' : 'thing.rogue',
    params: { id: args.id }
  })
})

const single = rpcVerb({
  name: 'thing.get',
  summary: 'get a thing',
  effect: 'read',
  method: 'thing.get',
  args: z.object({ id: z.string(), extra: z.string().optional() }),
  toParams: (args) => ({ id: args.id, extra: args.extra })
})

function call(verb: AvatarRpcVerb, args: unknown) {
  const prepared = verb.prepare(args, 'host-a')
  if (!prepared.ok) {
    throw new Error('expected ok')
  }
  return prepared.call
}

describe('rpcVerb', () => {
  it('keeps a single-method verb as it was, with new fields defaulted', () => {
    expect(single.method).toBe('thing.get')
    expect(single.methods).toEqual(['thing.get'])
    expect(single.destructive).toBe(false)
    expect(single.authority).toBe('scoped')
    expect(single.tier).toBe('found')
    expect(single.keywords).toEqual([])
    expect(call(single, { id: 'x' }).method).toBe('thing.get')
  })

  it('carries tier, keywords, destructive and authority from the spec', () => {
    const verb = rpcVerb({
      name: 'thing.rm',
      summary: 's',
      effect: 'mutate',
      tier: 'core',
      keywords: ['delete'],
      destructive: true,
      authority: 'free',
      method: 'thing.rm',
      args: z.object({}),
      toParams: () => ({})
    })
    expect(verb).toMatchObject({
      tier: 'core',
      keywords: ['delete'],
      destructive: true,
      authority: 'free'
    })
  })

  it('exposes every routed method, with the first as `method`', () => {
    expect(routed.methods).toEqual(['thing.a', 'thing.b'])
    expect(routed.method).toBe('thing.a')
  })

  it('records the route chosen on the prepared call', () => {
    expect(call(routed, { op: 'b', id: '1' }).method).toBe('thing.b')
    expect(call(routed, { op: 'a', id: '1' }).params).toEqual({ id: '1' })
  })

  it('refuses a route outside its declared methods', () => {
    const prepared = routed.prepare({ op: 'bad', id: '1' }, 'host-a')
    expect(prepared.ok).toBe(false)
    if (!prepared.ok) {
      expect(prepared.error).toBeInstanceOf(z.ZodError)
    }
  })

  it('still refuses bad args with the schema error', () => {
    expect(routed.prepare({ op: 'a' }, 'host-a').ok).toBe(false)
  })

  it('digests the same request identically whatever the key order', () => {
    const first = call(routed, { op: 'a', id: '1' }).requestDigest
    const reordered = rpcVerb({
      name: 'thing.order',
      summary: 's',
      effect: 'mutate',
      args: z.object({ id: z.string() }),
      methods: ['thing.a'],
      routes: (args) => ({
        method: 'thing.a',
        params: { nested: { z: 1, a: [{ y: 2, b: 3 }] }, id: args.id }
      })
    })
    const other = rpcVerb({
      name: 'thing.order',
      summary: 's',
      effect: 'mutate',
      args: z.object({ id: z.string() }),
      methods: ['thing.a'],
      routes: (args) => ({
        method: 'thing.a',
        params: { id: args.id, nested: { a: [{ b: 3, y: 2 }], z: 1 } }
      })
    })
    expect(call(reordered, { id: '1' }).requestDigest).toBe(call(other, { id: '1' }).requestDigest)
    expect(first).toBe(call(routed, { op: 'a', id: '1' }).requestDigest)
  })

  it('digests different params and different methods differently', () => {
    const a = call(routed, { op: 'a', id: '1' }).requestDigest
    expect(call(routed, { op: 'a', id: '2' }).requestDigest).not.toBe(a)
    expect(call(routed, { op: 'b', id: '1' }).requestDigest).not.toBe(a)
  })

  it('ignores undefined params when digesting', () => {
    expect(call(single, { id: 'x' }).requestDigest).toBe(
      call(single, { id: 'x', extra: undefined }).requestDigest
    )
  })

  it('uses the spec digest when one is given', () => {
    const verb = rpcVerb({
      name: 'thing.digest',
      summary: 's',
      effect: 'mutate',
      method: 'thing.a',
      args: z.object({ id: z.string() }),
      toParams: (args) => args,
      requestDigest: (params) => `custom:${params.id}`
    })
    expect(call(verb, { id: '9' }).requestDigest).toBe('custom:9')
  })
})

describe('per-call flags', () => {
  const flagged = rpcVerb({
    name: 'thing.flagged',
    summary: 's',
    effect: 'mutate',
    args: argsSchema,
    methods: ['thing.a', 'thing.b'],
    routes: (args) => ({
      method: args.op === 'a' ? 'thing.a' : 'thing.b',
      params: { id: args.id, op: args.op }
    }),
    destructive: (params) => params.op === 'a',
    startsWork: (params, method) => method === 'thing.b' && params.id !== 'idle'
  })

  it('evaluates destructive and startsWork per call', () => {
    expect(call(flagged, { op: 'a', id: '1' })).toMatchObject({
      destructive: true,
      startsWork: false
    })
    expect(call(flagged, { op: 'b', id: '1' })).toMatchObject({
      destructive: false,
      startsWork: true
    })
    expect(call(flagged, { op: 'b', id: 'idle' }).startsWork).toBe(false)
  })

  it('marks a verb with a per-call flag as possibly destructive and possibly starting work', () => {
    expect(flagged.destructive).toBe(true)
    expect(flagged.startsWork).toBe(true)
  })

  it('keeps static flags as they were', () => {
    const staticVerb = rpcVerb({
      name: 'thing.static',
      summary: 's',
      effect: 'mutate',
      destructive: true,
      startsWork: true,
      method: 'thing.a',
      args: z.object({}),
      toParams: () => ({})
    })
    expect(staticVerb).toMatchObject({ destructive: true, startsWork: true })
    expect(call(staticVerb, {})).toMatchObject({ destructive: true, startsWork: true })
    expect(call(single, { id: 'x' })).toMatchObject({ destructive: false, startsWork: false })
    expect(single.startsWork).toBeUndefined()
  })
})

describe('inHostVerb', () => {
  it('defaults tier, keywords and authority', () => {
    const verb = inHostVerb({
      name: 'verbs.find',
      summary: 's',
      effect: 'read',
      args: z.object({})
    })
    expect(verb).toMatchObject({ tier: 'found', keywords: [], authority: 'scoped', method: null })
  })
})
