import { createElement, useLayoutEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import {
  DictationChunk,
  DictationHandle,
  DictationStart
} from '../../../src/shared/rpc-contract/speech/speech-params'
import { createFakeRpcClient, rpcSuccess } from '../mobile-web-shell/bridge-host-test-fakes'
import type {
  DictationCapture,
  DictationCaptureChunk
} from '../platform/audio-capture/dictation-capture-contract'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { ConnectionState } from '../transport/types'
import { useMobileDictation, type UseMobileDictationResult } from './use-mobile-dictation'

const microphone = vi.hoisted(() => ({
  recording: false,
  tail: [] as number[],
  listeners: new Set<(chunk: DictationCaptureChunk) => void>()
}))

vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) }
}))

vi.mock('../platform/audio-capture/dictation-capture', () => {
  const capture: DictationCapture = {
    open: async () => ({ ok: true }),
    begin: () => {
      microphone.recording = true
      return true
    },
    end: async () => {
      if (microphone.tail.length > 0) {
        emitAudio(...microphone.tail)
        microphone.tail.length = 0
      }
      microphone.recording = false
    },
    release: () => {
      microphone.recording = false
    },
    onChunk: (listener) => {
      microphone.listeners.add(listener)
      return { remove: () => microphone.listeners.delete(listener) }
    },
    onInterruption: () => ({ remove: () => {} })
  }
  return { useDictationCapture: () => capture }
})

function emitAudio(...bytes: number[]): void {
  if (!microphone.recording) {
    return
  }
  const chunk = { data: Uint8Array.from(bytes), droppedBytes: 0 }
  for (const listener of microphone.listeners) {
    listener(chunk)
  }
}

describe('mobile dictation across a connection drop', () => {
  it('resends unacknowledged audio and continues the same recording after reconnecting', async ({
    onTestFinished
  }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    let state: ConnectionState = 'connected'
    const rpc = createFakeRpcClient({ getState: () => state })
    const setConnection = (next: ConnectionState) => {
      state = next
      rpc.pushState(next)
    }
    let requestIndex = 0
    const takeRequest = (method: string) => {
      const request = rpc.requests[requestIndex]
      if (!request || request.method !== method) {
        throw new Error(`Expected ${method}, got ${request?.method ?? 'no request'}`)
      }
      requestIndex += 1
      return request
    }
    const mounted: { tree?: ReactTestRenderer; dictation?: UseMobileDictationResult } = {}
    const transcripts: string[] = []
    const errors: Error[] = []
    function Probe(): null {
      const dictation = useMobileDictation({
        client: rpc,
        enabled: true,
        onTranscript: (text) => transcripts.push(text),
        onError: (err) => errors.push(err)
      })
      useLayoutEffect(() => {
        mounted.dictation = dictation
      }, [dictation])
      return null
    }
    function current(): UseMobileDictationResult {
      if (!mounted.dictation) {
        throw new Error('Dictation hook was not mounted')
      }
      return mounted.dictation
    }
    onTestFinished(async () => {
      try {
        microphone.tail.length = 0
        act(() => mounted.tree?.unmount())
        await act(async () => {
          setConnection('connected')
          for (const request of rpc.requests) {
            request.resolve(rpcSuccess('cleanup', {}))
          }
        })
      } finally {
        vi.useRealTimers()
      }
    })
    act(() => {
      mounted.tree = create(createElement(Probe))
    })

    let starting = Promise.resolve()
    await act(async () => {
      starting = current().start()
    })
    const start = takeRequest('speech.dictation.start')
    const { dictationId } = DictationStart.parse(start.args[1])
    await act(async () => {
      start.resolve(
        rpcSuccess('start', { dictationId, modelId: 'speech-model', dedupesResentChunks: true })
      )
      await starting
    })

    act(() => emitAudio(1, 2))
    const first = takeRequest('speech.dictation.chunk')
    expect(DictationChunk.parse(first.args[1])).toMatchObject({
      dictationId,
      seq: 0,
      audioBase64: 'AQI='
    })
    await act(async () => {
      first.resolve(rpcSuccess('first', { dictationId, text: 'Keep', revision: 1 }))
    })

    act(() => emitAudio(3, 4))
    const unanswered = takeRequest('speech.dictation.chunk')
    const chunk = DictationChunk.parse(unanswered.args[1])
    expect(chunk).toMatchObject({ dictationId, seq: 1, audioBase64: 'AwQ=' })
    await act(async () => {
      setConnection('reconnecting')
      unanswered.reject(markRpcDeliveryUnknown(new Error('Connection interrupted')))
    })
    expect(current()).toMatchObject({ status: 'recording', transcriptSoFar: 'Keep' })
    expect(rpc.requests).toHaveLength(requestIndex)

    await act(async () => setConnection('connected'))
    const replay = takeRequest('speech.dictation.chunk')
    expect(DictationChunk.parse(replay.args[1])).toEqual(chunk)
    await act(async () => {
      replay.resolve(rpcSuccess('replay', { dictationId, text: 'Keep on', revision: 2 }))
    })
    expect(current().transcriptSoFar).toBe('Keep on')

    act(() => emitAudio(5, 6))
    const next = takeRequest('speech.dictation.chunk')
    expect(DictationChunk.parse(next.args[1])).toMatchObject({
      dictationId,
      seq: 2,
      audioBase64: 'BQY='
    })
    await act(async () => {
      next.resolve(rpcSuccess('next', { dictationId, text: 'Keep on talking', revision: 3 }))
    })
    expect(current().transcriptSoFar).toBe('Keep on talking')

    microphone.tail.push(7, 8)
    let stopping = Promise.resolve()
    await act(async () => {
      stopping = current().stop()
    })
    const tail = takeRequest('speech.dictation.chunk')
    expect(DictationChunk.parse(tail.args[1])).toMatchObject({
      dictationId,
      seq: 3,
      audioBase64: 'Bwg='
    })
    expect(rpc.requests.slice(requestIndex)).toEqual([])
    await act(async () => {
      tail.resolve(rpcSuccess('tail', { dictationId, text: 'Keep on talking now', revision: 4 }))
    })
    const finish = takeRequest('speech.dictation.finish')
    expect(DictationHandle.parse(finish.args[1]).dictationId).toBe(dictationId)
    await act(async () => {
      finish.resolve(rpcSuccess('finish', { dictationId, text: 'Keep on talking now.' }))
      await stopping
    })
    expect(transcripts).toEqual(['Keep on talking now.'])
    expect(errors).toEqual([])
    expect(current().status).toBe('idle')
    expect(rpc.requests).toHaveLength(requestIndex)
  })
})
