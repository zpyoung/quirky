import { describe, expect, it } from 'vitest'
import { MobileWebBundleRouteSchema } from '../../../../src/shared/mobile-web-bundle/manifest-contract'
import { MAX_DICTATION_AUDIO_CHUNK_BYTES } from '../../../../src/shared/rpc-contract/speech/speech-params'
import { BridgeNativeVerbRefusedError } from '../bridge-host-errors'
import {
  createNativeAudioCapture,
  type NativeAudioEngine
} from '../../platform/audio-capture/native-audio'
import {
  BRIDGE_AUDIO_READ_MAX_BASE64_CHARS,
  BRIDGE_AUDIO_RING_MAX_BYTES,
  audioReadParamsSchema,
  audioReadResultSchema,
  audioStartParamsSchema,
  audioStopParamsSchema,
  audioStopResultSchema
} from './bridge-audio-verbs'
import { BRIDGE_NATIVE_VERB_NAMES, BRIDGE_NATIVE_VERBS } from './bridge-native-verbs'

const AUDIO_VERBS = ['native.audio.start', 'native.audio.read', 'native.audio.stop'] as const

function createTestEngine(
  overrides: Partial<{
    permission: NativeAudioEngine['requestPermission']
    open: NativeAudioEngine['open']
    begin: NativeAudioEngine['begin']
  }> = {}
) {
  const microphone: ((bytes: Uint8Array) => void)[] = []
  const interruptions: ((kind: 'began' | 'ended' | 'blocked') => void)[] = []
  const log: string[] = []
  const screen: string[] = []
  const engine: NativeAudioEngine = {
    requestPermission: overrides.permission ?? (async () => 'granted'),
    open: overrides.open ?? (async (sampleRate) => ({ opened: true, sampleRate })),
    begin: overrides.begin ?? (() => true),
    end: () => {
      log.push('end')
    },
    screenLock: {
      hold: () => screen.push('+'),
      release: () => screen.push('-')
    },
    onMicrophoneData: (handler) => {
      microphone.push(handler)
      return {
        remove: () => {
          microphone.splice(microphone.indexOf(handler), 1)
          log.push('microphone-off')
        }
      }
    },
    feedSpeech: () => {},
    onInterruption: (handler) => {
      interruptions.push(handler)
      return {
        remove: () => {
          interruptions.splice(interruptions.indexOf(handler), 1)
        }
      }
    }
  }
  return {
    engine,
    log,
    screen,
    liveListeners: () => ({ microphone: microphone.length, interruptions: interruptions.length }),
    emit: (bytes: Uint8Array) => {
      for (const handler of microphone) {
        handler(bytes)
      }
    },
    interrupt: (kind: 'began' | 'ended' | 'blocked') => {
      for (const handler of interruptions) {
        handler(kind)
      }
    }
  }
}

function pcm(byteLength: number, seed = 0): Uint8Array {
  const bytes = new Uint8Array(byteLength)
  for (let index = 0; index < byteLength; index += 1) {
    bytes[index] = (index * 31 + seed) % 251
  }
  return bytes
}

function decode(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

const DRAIN = { maxBytes: BRIDGE_AUDIO_RING_MAX_BYTES }
const RATE = { sampleRate: 16_000 }
const EMPTY_STOP = { base64: '', droppedBytes: 0 }

function captureOf(overrides: Parameters<typeof createTestEngine>[0] = {}) {
  const test = createTestEngine(overrides)
  const capture = createNativeAudioCapture(test.engine)
  return {
    ...test,
    capture,
    start: () => capture.serve('native.audio.start', RATE),
    stop: () => capture.serve('native.audio.stop', {}),
    read: async (params = DRAIN) =>
      audioReadResultSchema.parse(await capture.serve('native.audio.read', params))
  }
}

async function capturing(overrides: Parameters<typeof createTestEngine>[0] = {}) {
  const test = captureOf(overrides)
  await test.start()
  return test
}

function started(sampleRate = 16_000) {
  return { started: true, sampleRate, permission: 'granted' }
}

const NOT_STARTED = { started: false, sampleRate: 16_000, permission: 'granted' }

async function expectReadRefused(capture: ReturnType<typeof captureOf>['capture']): Promise<void> {
  await expect(capture.serve('native.audio.read', { maxBytes: 1_024 })).rejects.toSatisfy(
    (error: unknown) =>
      error instanceof BridgeNativeVerbRefusedError && error.code === 'native_audio_not_capturing'
  )
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {}
  const promise = new Promise<void>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

/** A permission prompt that stays up until the case answers it. */
function heldPermission() {
  const prompt = deferred()
  const requesting = deferred()
  const permission: NativeAudioEngine['requestPermission'] = async () => {
    requesting.resolve()
    await prompt.promise
    return 'granted'
  }
  return { prompt, requesting, permission }
}

describe('the audio verbs in the table', () => {
  it('lists every audio verb the table holds, each under a name a manifest grant may carry', () => {
    expect(BRIDGE_NATIVE_VERB_NAMES.filter((name) => name.startsWith('native.audio.'))).toEqual([
      ...AUDIO_VERBS
    ])
    for (const verb of AUDIO_VERBS) {
      expect(BRIDGE_NATIVE_VERB_NAMES, verb).toContain(verb)
      expect(BRIDGE_NATIVE_VERBS[verb], verb).toBeDefined()
      expect(
        MobileWebBundleRouteSchema.safeParse({ pathname: '/h', grants: [verb] }).success,
        verb
      ).toBe(true)
    }
  })

  it('refuses the camel-cased spelling of the read, which is what makes the name load-bearing', () => {
    expect(
      MobileWebBundleRouteSchema.safeParse({ pathname: '/h', grants: ['native.audio.readChunk'] })
        .success
    ).toBe(false)
  })
})

describe('what the audio schemas refuse', () => {
  it.each([
    ['a start with no rate', audioStartParamsSchema, {}, false],
    ['a rate off the grid', audioStartParamsSchema, { sampleRate: 16_000.5 }, false],
    ['a rate over the grid', audioStartParamsSchema, { sampleRate: 96_000 }, false],
    ['a zero rate', audioStartParamsSchema, { sampleRate: 0 }, false],
    ['an unknown start param', audioStartParamsSchema, { ...RATE, channels: 1 }, false],
    ['a plain start', audioStartParamsSchema, RATE, true],
    ['an empty read', audioReadParamsSchema, { maxBytes: 0 }, false],
    [
      'a read past the ring',
      audioReadParamsSchema,
      { maxBytes: BRIDGE_AUDIO_RING_MAX_BYTES + 1 },
      false
    ],
    ['a read of the whole ring', audioReadParamsSchema, DRAIN, true],
    ['a stop carrying anything', audioStopParamsSchema, { why: 'done' }, false],
    ['a plain stop', audioStopParamsSchema, {}, true],
    [
      'a read reply past the drain budget',
      audioReadResultSchema,
      {
        base64: 'A'.repeat(BRIDGE_AUDIO_READ_MAX_BASE64_CHARS + 1),
        droppedBytes: 0,
        recording: true,
        interruption: null
      },
      false
    ],
    [
      'a tail past the drain budget',
      audioStopResultSchema,
      {
        stopped: true,
        base64: 'A'.repeat(BRIDGE_AUDIO_READ_MAX_BASE64_CHARS + 1),
        droppedBytes: 0
      },
      false
    ],
    [
      'a tail that is not base64',
      audioStopResultSchema,
      { stopped: true, base64: 'not base64!', droppedBytes: 0 },
      false
    ]
  ])('judges %s', (_name, schema, value, accepted) => {
    expect(schema.safeParse(value).success).toBe(accepted)
  })

  it('holds a read to the ring, which is the largest audio chunk the host takes', () => {
    expect(BRIDGE_AUDIO_RING_MAX_BYTES).toBe(MAX_DICTATION_AUDIO_CHUNK_BYTES)
    expect(BRIDGE_AUDIO_READ_MAX_BASE64_CHARS).toBe(Math.ceil(BRIDGE_AUDIO_RING_MAX_BYTES / 3) * 4)
  })

  // the page updates over the air and the shell does not: an older one answers `stopped` alone
  it('reads a reply from a shell too old to carry a tail', () => {
    expect(audioStopResultSchema.parse({ stopped: true })).toEqual({
      stopped: true,
      ...EMPTY_STOP
    })
  })
})

describe('the shell capture', () => {
  it('surfaces a denied microphone as data rather than as a throw', async () => {
    const test = captureOf({ permission: async () => 'denied' })
    await expect(test.start()).resolves.toEqual({
      started: false,
      sampleRate: 16_000,
      permission: 'denied'
    })
    expect(test.log).toEqual([])
  })

  it.each([
    [
      'surfaces an engine that would not open on a granted microphone',
      { opened: false, sampleRate: 16_000 },
      NOT_STARTED
    ],
    [
      'answers the rate the device opened at, not the one that was asked for',
      { opened: true, sampleRate: 48_000 },
      started(48_000)
    ]
  ])('%s', async (_name, opened, expected) => {
    const test = captureOf({ open: async () => opened })
    await expect(test.start()).resolves.toEqual(expected)
  })

  it('drains what the microphone produced, in order, and reports no drop', async () => {
    const test = await capturing()
    test.emit(pcm(1_024, 1))
    test.emit(pcm(1_024, 2))
    const read = await test.read()
    expect(read).toMatchObject({ droppedBytes: 0, recording: true, interruption: null })
    expect(Array.from(decode(read.base64))).toEqual([...pcm(1_024, 1), ...pcm(1_024, 2)])
  })

  it('serves a partial drain from the front and keeps the rest for the next read', async () => {
    const test = await capturing()
    test.emit(pcm(3_000, 5))
    const first = await test.read({ maxBytes: 1_200 })
    const second = await test.read()
    expect(decode(first.base64).byteLength).toBe(1_200)
    expect(decode(second.base64).byteLength).toBe(1_800)
    expect(Array.from(decode(second.base64))).toEqual(Array.from(pcm(3_000, 5).subarray(1_200)))
  })

  // the newcomer is dropped, so what the page drains is never a splice of two moments
  it('rings at the budget and answers what it could not hold', async () => {
    const test = await capturing()
    test.emit(pcm(BRIDGE_AUDIO_RING_MAX_BYTES - 1, 3))
    test.emit(pcm(64, 4))
    const read = await test.read()
    expect(decode(read.base64).byteLength).toBe(BRIDGE_AUDIO_RING_MAX_BYTES - 1)
    expect(read.droppedBytes).toBe(64)
    expect((await test.read()).droppedBytes).toBe(0)
  })

  it('never holds more than the ring however many chunks arrive', async () => {
    const test = await capturing()
    for (let index = 0; index < 400; index += 1) {
      test.emit(pcm(1_024, index))
    }
    const read = await test.read()
    expect(decode(read.base64).byteLength).toBeLessThanOrEqual(BRIDGE_AUDIO_RING_MAX_BYTES)
    expect(decode(read.base64).byteLength + read.droppedBytes).toBe(400 * 1_024)
  })

  it('carries an interruption on the next read and stops reporting it after', async () => {
    const test = await capturing()
    test.emit(pcm(256, 9))
    test.interrupt('began')
    const read = await test.read()
    expect(read.interruption).toBe('began')
    expect(read.recording).toBe(false)
    expect(decode(read.base64).byteLength).toBe(256)
    expect((await test.read()).interruption).toBeNull()
  })

  it('keeps a capture the OS handed back, and ends the two it took away', async () => {
    const test = await capturing()
    test.interrupt('ended')
    expect(await test.read()).toMatchObject({ interruption: 'ended', recording: true })
    test.interrupt('blocked')
    expect((await test.read()).recording).toBe(false)
  })

  it('refuses a read once the page has stopped', async () => {
    const test = await capturing()
    await expect(test.stop()).resolves.toEqual({ stopped: true, ...EMPTY_STOP })
    await expectReadRefused(test.capture)
    await expect(test.stop()).resolves.toEqual({ stopped: false, ...EMPTY_STOP })
  })

  it('refuses a read before any start', async () => {
    await expectReadRefused(captureOf().capture)
  })

  it('takes the microphone off the moment a capture ends', async () => {
    const test = await capturing()
    await test.stop()
    expect(test.log).toContain('end')
    expect(test.log).toContain('microphone-off')
    test.emit(pcm(1_024, 1))
    await test.start()
    expect((await test.read()).base64).toBe('')
  })

  // the page can navigate or fault mid-capture, and only the shell can notice
  it('replaces a capture a page left behind rather than refusing the new one', async () => {
    const test = await capturing()
    test.emit(pcm(2_048, 6))
    await expect(test.start()).resolves.toEqual(started())
    expect(test.log.filter((entry) => entry === 'end')).toHaveLength(1)
    expect((await test.read()).base64).toBe('')
  })

  // a reload under the OS prompt leaves two starts that both reach `listen()`
  it('leaves one capture behind when two starts race the permission prompt', async () => {
    const held = heldPermission()
    const test = captureOf({ permission: held.permission })
    const first = test.start()
    const second = test.start()
    held.prompt.resolve()
    await expect(first).resolves.toMatchObject({ started: true })
    await expect(second).resolves.toMatchObject({ started: true })
    expect(test.liveListeners()).toEqual({ microphone: 1, interruptions: 1 })
    test.capture.dispose()
    expect(test.liveListeners()).toEqual({ microphone: 0, interruptions: 0 })
    expect(test.log.filter((entry) => entry === 'end')).toHaveLength(2)
  })

  it('does not open a capture for a start that lands after the session ended', async () => {
    const held = heldPermission()
    let opened = false
    const test = captureOf({
      permission: held.permission,
      open: async (sampleRate) => {
        opened = true
        return { opened: true, sampleRate }
      }
    })
    const pending = test.start()
    await held.requesting.promise
    test.capture.dispose()
    held.prompt.resolve()
    await expect(pending).resolves.toMatchObject({ started: false })
    expect(test.liveListeners()).toEqual({ microphone: 0, interruptions: 0 })
    expect(opened).toBe(false)
    expect(test.log).not.toContain('end')
  })

  it('never opens the device for a start queued behind the session ending', async () => {
    let opens = 0
    const test = captureOf({
      open: async (sampleRate) => {
        opens += 1
        return { opened: true, sampleRate }
      }
    })
    const pending = test.start()
    test.capture.dispose()
    await expect(pending).resolves.toMatchObject({ started: false, sampleRate: 16_000 })
    expect(opens).toBe(0)
    expect(test.log).not.toContain('end')
    expect(test.liveListeners()).toEqual({ microphone: 0, interruptions: 0 })
  })

  it('tears the device down for a start that lost the race after opening', async () => {
    const prompt = deferred()
    const opening = deferred()
    const test = captureOf({
      open: async (sampleRate) => {
        opening.resolve()
        await prompt.promise
        return { opened: true, sampleRate }
      }
    })
    const pending = test.start()
    // starts queue behind the shared device, so dispose only once the open is under way
    await opening.promise
    test.capture.dispose()
    prompt.resolve()
    await expect(pending).resolves.toEqual(NOT_STARTED)
    expect(test.log.filter((entry) => entry === 'end')).toHaveLength(1)
    expect(test.liveListeners()).toEqual({ microphone: 0, interruptions: 0 })
  })

  it('ends a capture a stop asked for while its start was still opening', async () => {
    const held = heldPermission()
    const test = captureOf({ permission: held.permission })
    const pending = test.start()
    const stopped = test.stop()
    held.prompt.resolve()
    await pending
    await expect(stopped).resolves.toEqual({ stopped: true, ...EMPTY_STOP })
    expect(test.liveListeners()).toEqual({ microphone: 0, interruptions: 0 })
  })

  it('ends the capture when the page session does', async () => {
    const test = await capturing()
    test.capture.dispose()
    expect(test.log).toContain('end')
    await expect(test.capture.serve('native.audio.read', { maxBytes: 16 })).rejects.toBeInstanceOf(
      BridgeNativeVerbRefusedError
    )
  })
})

describe('the screen the shell holds awake while it is capturing', () => {
  it('takes the screen on a start and gives it back on a stop', async () => {
    const test = await capturing()
    expect(test.screen).toEqual(['+'])
    await test.stop()
    expect(test.screen).toEqual(['+', '-'])
  })

  it('gives it back when the page session ends with a capture still open', async () => {
    const test = await capturing()
    test.capture.dispose()
    expect(test.screen).toEqual(['+', '-'])
  })

  it('holds nothing for a start the device refused', async () => {
    expect((await capturing({ permission: async () => 'denied' })).screen).toEqual([])
  })

  it('gives it back when the engine throws after the capture is open', async () => {
    const test = captureOf({
      begin: () => {
        throw new Error('the audio engine would not start')
      }
    })
    await expect(test.start()).rejects.toThrow('would not start')
    expect(test.screen).toEqual(['+', '-'])
  })

  it('does not take it twice when a second start replaces the first', async () => {
    const test = await capturing()
    await test.start()
    expect(test.screen).toEqual(['+', '-', '+'])
    test.capture.dispose()
    expect(test.screen).toEqual(['+', '-', '+', '-'])
  })
})

describe('the tail the stop reply carries', () => {
  async function stopResult(test: ReturnType<typeof captureOf>) {
    return audioStopResultSchema.parse(await test.stop())
  }

  it('answers with everything the ring still held', async () => {
    const test = await capturing()
    const tail = pcm(12_288, 11)
    test.emit(tail)
    const stopped = await stopResult(test)
    expect(stopped.stopped).toBe(true)
    expect(Array.from(decode(stopped.base64))).toEqual(Array.from(tail))
    expect(stopped.droppedBytes).toBe(0)
  })

  it('hands a byte to the read or to the stop, never to both and never to neither', async () => {
    const test = await capturing()
    const spoken = pcm(2_048, 3)
    test.emit(spoken)
    const read = await test.read()
    const after = pcm(1_024, 7)
    test.emit(after)
    const stopped = await stopResult(test)
    expect(Array.from(decode(read.base64))).toEqual(Array.from(spoken))
    expect(Array.from(decode(stopped.base64))).toEqual(Array.from(after))
  })

  it('carries what the ring refused since the last read', async () => {
    const test = await capturing()
    test.emit(pcm(BRIDGE_AUDIO_RING_MAX_BYTES))
    test.emit(pcm(2_048))
    expect((await stopResult(test)).droppedBytes).toBe(2_048)
  })

  it('answers no tail for a session that was not capturing', async () => {
    expect(await stopResult(captureOf())).toEqual({ stopped: false, ...EMPTY_STOP })
  })

  it('leaves nothing behind for a second stop to answer with', async () => {
    const test = await capturing()
    test.emit(pcm(512, 5))
    await test.stop()
    expect(await stopResult(test)).toEqual({ stopped: false, ...EMPTY_STOP })
  })
})
