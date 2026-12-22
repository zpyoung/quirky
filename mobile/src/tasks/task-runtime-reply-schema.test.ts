import { describe, expect, it } from 'vitest'
import {
  taskLinearStatusSchema,
  taskPreferenceWriteSchema,
  taskPreflightSchema,
  taskRuntimeStatusSchema,
  taskUiStateSchema
} from './task-runtime-reply-schema'
import { reads, refuses } from './reply-schema-parse.test-fixture'

describe('the runtime status', () => {
  it('reads the recorded capability lists', () => {
    for (const capabilities of [['mobile.tasks.v1'], ['files.mutation-ownership.v1']]) {
      expect(reads(taskRuntimeStatusSchema, { capabilities })).toMatchObject({ capabilities })
    }
  })

  it('requires the container main read `.capabilities` off', () => {
    expect(refuses(taskRuntimeStatusSchema, null)).toBe(true)
    expect(refuses(taskRuntimeStatusSchema, 'ok')).toBe(true)
    expect(refuses(taskRuntimeStatusSchema, {})).toBe(false)
  })

  it('drops a non-string capability, which `includes` could never have matched', () => {
    const reply = { capabilities: ['push.v1', 7] }
    expect(reads(taskRuntimeStatusSchema, reply)).toMatchObject({ capabilities: ['push.v1'] })
  })

  it('leaves worktreeCreateIdempotency untouched in all four states the probe triages', () => {
    for (const advertised of [undefined, null, 'nonsense', { dedupeTtlMs: 45_000 }]) {
      const data = reads(taskRuntimeStatusSchema, { worktreeCreateIdempotency: advertised })
      expect(data.worktreeCreateIdempotency).toEqual(advertised)
    }
  })
})

describe('the persisted UI state', () => {
  it('answers the `ui` member, which is what the member reader it replaces did', () => {
    const ui = { sortBy: 'name', trustedQuirkyHooks: { 'repo-1': { all: { approvedAt: 1 } } } }
    expect(reads(taskUiStateSchema, { ui })).toMatchObject(ui)
  })

  it('reads the recorded empty ui as an empty record, not as absent', () => {
    expect(reads(taskUiStateSchema, { ui: {} })).toEqual({})
  })

  it('answers undefined for a payload with no ui, where main read undefined off the object', () => {
    expect(reads(taskUiStateSchema, {})).toBeUndefined()
  })

  it.each([null, undefined, 'ok', 7, [], true])(
    'answers undefined for %j, so the other hydration legs survive an unreadable ui reply',
    (payload) => {
      expect(reads(taskUiStateSchema, payload)).toBeUndefined()
    }
  )
})

describe('the two advisory probes', () => {
  it('reads the recorded preflight and linear replies', () => {
    expect(refuses(taskPreflightSchema, { glab: { installed: false } })).toBe(false)
    expect(refuses(taskLinearStatusSchema, { connected: false })).toBe(false)
  })

  it('requires nothing, because every consumer compares the leaf to `true`', () => {
    expect(refuses(taskPreflightSchema, {})).toBe(false)
    expect(refuses(taskLinearStatusSchema, {})).toBe(false)
  })

  it('drops a malformed glab rather than reading it as installed', () => {
    expect(reads(taskPreflightSchema, { glab: 'yes' }).glab).toBeUndefined()
  })

  it('passes a host member no mobile consumer reads straight through', () => {
    const reply = { gh: { installed: true, authenticated: true } }
    expect(reads(taskPreflightSchema, reply)).toMatchObject(reply)
  })

  // `success-result-or-skip` accepts an envelope with no `result` and then decodes it, so a refusal
  // here would throw out of the caller's whole hydration.
  it.each([
    ['absent', undefined],
    ['null', null],
    ['a bare string', 'preflight'],
    ['an array', []]
  ])('reads a %s payload as "nothing advertised" rather than refusing it', (_label, reply) => {
    expect(reads(taskPreflightSchema, reply).glab?.installed).toBeUndefined()
    expect(reads(taskLinearStatusSchema, reply).connected).toBeUndefined()
  })
})

describe('the three preference writes', () => {
  it('accept every payload, because no call site reads their body', () => {
    for (const reply of [null, undefined, 0, 'written', { ok: true }, []]) {
      expect(refuses(taskPreferenceWriteSchema, reply)).toBe(false)
    }
  })
})
