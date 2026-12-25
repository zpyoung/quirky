import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readObservedPart } from './observed-corpus.mjs'
import { pinDrift, pinsOf } from './observed-part-pins.mjs'

const { heldOut } = JSON.parse(
  readFileSync(new URL('./observed-shapes.json', import.meta.url), 'utf8')
)
const { projects } = readObservedPart('heldOut')

/** The drift of a capture in which `change` replaced each event, or took it out by returning null. */
function driftAfter(change, heldBytes = (bytes) => bytes) {
  const captured = projects.map((project) =>
    pinsOf(
      {
        ...project,
        batches: project.batches.map((batch) => batch.flatMap((event) => change(event) ?? []))
      },
      heldBytes(project.heldBytes)
    )
  )
  return pinDrift(heldOut.projects, captured)
}

/** Changes the first event that `wanted` picks, and leaves the rest alone. */
function onlyFirst(wanted, change) {
  let isDone = false
  return (event) => {
    if (isDone || !wanted(event)) {
      return event
    }
    isDone = true
    return change(event)
  }
}

const isFailedCall = ({ type, outcome }) => type === 'tool' && outcome === 'failure'

describe('the pins of an observed part', () => {
  it('let a reworded reason and a small new field pass', () => {
    const reworded = ({ retryOf, ...event }) => ({
      ...event,
      note: 'new',
      ...(retryOf === undefined ? {} : { retryOf: retryOf?.unknown ? { unknown: 'new' } : retryOf })
    })
    expect(driftAfter((event) => event)).toEqual([])
    expect(driftAfter(reworded)).toEqual([])
  })

  it('fail for one lost event', () => {
    const drift = driftAfter(
      onlyFirst(
        ({ type }) => type === 'compaction',
        () => null
      )
    )
    expect(drift).toContain('folder, chat troubled: 0 compaction success, pinned 1')
  })

  it('fail for one changed outcome', () => {
    const drift = driftAfter(onlyFirst(isFailedCall, (event) => ({ ...event, outcome: 'success' })))
    expect(drift).toContain('folder, answers: 65 failedCall, pinned 66')
  })

  it('fail for one lost retry link', () => {
    const drift = driftAfter(
      onlyFirst(
        ({ type, retryOf }) => type === 'tool' && typeof retryOf === 'string',
        (event) => ({ ...event, retryOf: null })
      )
    )
    expect(drift).toContain('folder, chat long: 30 tool started bash retry, pinned 31')
  })

  it('fail for work that moved to an attempt of its own', () => {
    const drift = driftAfter(
      onlyFirst(isFailedCall, (event) => ({
        ...event,
        scope: { ...event.scope, attempt: 'another' }
      }))
    )
    expect(drift).toContain('folder, chat shared-interface: 2 attempts, pinned 1')
  })

  it('fail when file reads, or one part of every request, lose their fingerprints', () => {
    const withoutReads = ({ context, ...event }) =>
      context?.result ? event : { ...event, ...(context ? { context } : {}) }
    expect(driftAfter(withoutReads)).toContain(
      'folder, chat long: 0 read revision fingerprint, pinned 151'
    )
    const withoutTools = (event) => {
      const { request } = event.context ?? {}
      const segments = request?.segments.filter(({ part }) => part !== 'tools')
      return request
        ? { ...event, context: { ...event.context, request: { ...request, segments } } }
        : event
    }
    expect(driftAfter(withoutTools)).toContain('folder, chat long: 0 tools fingerprint, pinned 337')
  })

  it('fail when tokens are no longer known, or Observe holds far more beside the events', () => {
    const withoutTokens = (event) =>
      event.type === 'usage'
        ? { ...event, tokens: { ...event.tokens, cacheRead: { unknown: 'not_reported' } } }
        : event
    expect(driftAfter(withoutTokens)).toContainEqual(
      expect.stringContaining('0 cacheReadTokens, pinned')
    )
    expect(
      driftAfter(
        (event) => event,
        (bytes) => bytes * 1.07
      )
    ).toEqual([expect.stringContaining('7.0%'), expect.stringContaining('7.0%')])
  })
})
