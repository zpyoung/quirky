import { expect, it } from 'vitest'
import {
  analyzeDictationAudioChunk,
  createDictationMeterAnalyzerState,
  DICTATION_METER_WINDOW_MS,
  toPublicDictationMeterState
} from './dictation-audio-meter'

it('keeps visible speech through a short gap but settles during silence', () => {
  const silence = new Float32Array(800)
  const spoken = analyzeDictationAudioChunk(
    new Float32Array(800).fill(0.25),
    0,
    createDictationMeterAnalyzerState()
  )
  let meter = analyzeDictationAudioChunk(silence, DICTATION_METER_WINDOW_MS, spoken)
  expect(toPublicDictationMeterState(spoken).isSpeaking).toBe(true)
  expect(toPublicDictationMeterState(meter).isSpeaking).toBe(true)
  for (let window = 2; window <= 20; window += 1) {
    meter = analyzeDictationAudioChunk(silence, window * DICTATION_METER_WINDOW_MS, meter)
  }
  expect(toPublicDictationMeterState(meter)).toEqual({
    level: 0,
    isSpeaking: false,
    isClipping: false
  })
})

it('shows a clipped sample even though the rest of the window is quiet', () => {
  const window = new Float32Array(800)
  window[200] = -1
  const clipped = analyzeDictationAudioChunk(window, 0, createDictationMeterAnalyzerState())
  window[200] = 0
  const held = analyzeDictationAudioChunk(window, 100, clipped)
  const released = analyzeDictationAudioChunk(window, 1_000, held)
  expect(toPublicDictationMeterState(clipped).isClipping).toBe(true)
  expect(toPublicDictationMeterState(held).isClipping).toBe(true)
  expect(toPublicDictationMeterState(released).isClipping).toBe(false)
})
