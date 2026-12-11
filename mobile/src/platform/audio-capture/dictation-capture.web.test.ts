import { expect, it, vi } from 'vitest'
import { createPageDictationCapture } from './dictation-capture.web'
import type { DictationCaptureChunk } from './dictation-capture-contract'
import type { NativeVerbs } from '../../mobile-web-shell/bridge/use-native-verbs'

const startAudio: NativeVerbs['startAudio'] = async (sampleRate) => ({
  sampleRate,
  started: true,
  permission: 'granted'
})

it('delivers the stop tail exactly once before either stop caller moves on', async ({
  onTestFinished
}) => {
  vi.useFakeTimers()
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const stopAudio = vi.fn<NativeVerbs['stopAudio']>(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 400))
    return { stopped: true, base64: 'AQI=', droppedBytes: 4 }
  })
  const readAudio = vi.fn<NativeVerbs['readAudio']>()
  const capture = createPageDictationCapture({ startAudio, stopAudio, readAudio })
  const chunks: DictationCaptureChunk[] = []
  capture.onChunk((chunk) => chunks.push(chunk))
  await capture.open()
  capture.begin()
  const observed = [capture.end(), capture.end()].map(async (stop) => {
    await stop
    return chunks.slice()
  })
  await vi.advanceTimersByTimeAsync(300)
  expect(readAudio).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(100)
  const tail = [{ data: Uint8Array.of(1, 2), droppedBytes: 4 }]
  expect(await Promise.all(observed)).toEqual([tail, tail])
  expect(stopAudio).toHaveBeenCalledOnce()
})

it('delivers buffered bytes and stops polling when the shell loses capture', async ({
  onTestFinished
}) => {
  vi.useFakeTimers()
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const readAudio = vi.fn<NativeVerbs['readAudio']>().mockResolvedValue({
    base64: 'AwQ=',
    droppedBytes: 0,
    recording: false,
    interruption: null
  })
  const capture = createPageDictationCapture({
    startAudio,
    readAudio,
    stopAudio: async () => ({ stopped: false, base64: '', droppedBytes: 0 })
  })
  const events: (Uint8Array | 'interrupted')[] = []
  capture.onChunk((chunk) => events.push(chunk.data))
  capture.onInterruption(() => events.push('interrupted'))
  await capture.open()
  capture.begin()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(events).toEqual([Uint8Array.of(3, 4), 'interrupted'])
  expect(readAudio).toHaveBeenCalledOnce()
})
