import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import {
  compareGalleryCaptures,
  selectCaptureArtifacts,
  selectHistoricalCapture
} from './ui-audit-packet.mjs'

const gallery = 'tests/e2e/storybook-gallery.spec.ts'
const image = (name, channel, spec = gallery) => ({
  spec,
  name,
  data: PNG.sync.write({ width: 1, height: 1, data: Buffer.from([channel, 0, 0, 255]) })
})
const images = (...captures) =>
  new Map(captures.map((capture) => [`${capture.spec}:${capture.name}`, capture]))

describe('audit captures', () => {
  it('distinguishes new, removed, and changed gallery images from unchanged or unrelated ones', () => {
    const before = images(
      image('gallery-desktop-light-regular-long', 0),
      image('gallery-mobile-dark-narrow-long', 0),
      image('gallery-desktop-dark-regular-long', 0),
      image('bot-deliveries-held', 0, 'tests/e2e/bot-deliveries-settings.spec.ts')
    )
    const now = images(
      image('gallery-desktop-light-regular-long', 255),
      image('gallery-desktop-dark-regular-long', 0),
      image('gallery-mobile-light-narrow-long', 0)
    )
    const result = compareGalleryCaptures(now, before)
    expect([...result.changed.values()].map(({ name }) => name)).toEqual([
      'gallery-desktop-light-regular-long'
    ])
    expect(result.added).toEqual(['gallery-mobile-light-narrow-long'])
    expect(result.removed.map(({ name }) => name)).toEqual(['gallery-mobile-dark-narrow-long'])
  })

  const run = { id: 123, run_attempt: 2 }
  const job = {
    name: 'capture / changed e2e specs',
    run_id: 123,
    run_attempt: 2,
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-12-01T10:00:00Z',
    completed_at: '2026-12-01T10:10:00Z',
    steps: [{ name: 'Upload appearance screenshots', status: 'completed', conclusion: 'success' }]
  }
  const fresh = {
    name: 'appearance-screenshots-audit-attempt-2',
    created_at: '2026-12-01T10:09:59Z'
  }
  const stale = {
    name: 'appearance-screenshots-audit-attempt-1',
    created_at: '2026-12-01T08:10:00Z'
  }

  it('uses the latest verified packet attempt after a review-only rerun', () => {
    const historicalRun = { ...run, run_attempt: 3 }
    const packet = { name: 'ui-audit-2', created_at: '2026-12-01T10:11:59Z' }
    const compare = {
      ...job,
      name: 'compare',
      started_at: '2026-12-01T10:10:01Z',
      completed_at: '2026-12-01T10:12:00Z'
    }
    const review = { ...job, name: 'review', run_attempt: 3 }
    expect(
      selectHistoricalCapture(historicalRun, [fresh, packet, stale], (attempt) =>
        attempt === 3 ? [review] : [job, compare]
      )
    ).toEqual({ run: { ...historicalRun, run_attempt: 2 }, captures: [fresh] })
    expect(() => selectHistoricalCapture(historicalRun, [fresh], () => [job, compare])).toThrow(
      /packet-producing/
    )
  })

  it('requires new archives from the successful upload in the requested attempt', () => {
    expect(selectCaptureArtifacts(run, [job], [stale, fresh])).toEqual([fresh])
    expect(() => selectCaptureArtifacts(run, [job], [stale])).toThrow(/missing or ambiguous/)
    expect(() => selectCaptureArtifacts(run, [{ ...job, run_attempt: 1 }], [fresh])).toThrow(
      /passing capture/
    )
    expect(() =>
      selectCaptureArtifacts(run, [job], [{ ...fresh, created_at: stale.created_at }])
    ).toThrow(/outside/)
  })
})
