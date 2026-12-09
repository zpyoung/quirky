import { describe, expect, it } from 'vitest'
import { MobileDictationChunkOrder } from './mobile-dictation-chunk-order'

const first = { audioBase64: 'AQI=', sampleRate: 16_000 }
const second = { audioBase64: 'AwQ=', sampleRate: 16_000 }
const third = { audioBase64: 'BQY=', sampleRate: 16_000 }

describe('mobile dictation chunk order', () => {
  it('holds out-of-order audio until the missing chunks arrive', () => {
    const order = new MobileDictationChunkOrder()

    expect(order.accept(2, third)).toEqual([])
    expect(order.accept(1, second)).toEqual([])
    expect(order.accept(0, first)).toEqual([first, second, third])
  })

  it('feeds each sequence once, even if the duplicate arrives before release', () => {
    const order = new MobileDictationChunkOrder()

    expect(order.accept(1, second)).toEqual([])
    expect(order.accept(1, third)).toEqual([])
    expect(order.accept(0, first)).toEqual([first, second])
    expect(order.accept(1, second)).toEqual([])
  })

  it('releases later audio when the missing chunk is resent after a drop', () => {
    const order = new MobileDictationChunkOrder()

    expect(order.accept(0, first)).toEqual([first])
    // New audio overtakes the resends: one lost only its reply, the other never arrived.
    expect(order.accept(2, third)).toEqual([])
    expect(order.accept(0, first)).toEqual([])
    expect(order.accept(1, second)).toEqual([second, third])
  })
})
