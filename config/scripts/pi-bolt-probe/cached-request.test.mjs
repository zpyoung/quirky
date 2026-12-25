import { expect, it } from 'vitest'
import {
  cachedParts,
  hasCacheMarks,
  worthShortening
} from '../../../plugins/pi-bolt/src/extension/cached-request'

const HEAD = 'h'.repeat(100)
const parts = (...lengths) => [HEAD, ...lengths.map((length, at) => `${at}`.repeat(length))]
const old = { message: 0, saved: 900 }

it('shortens output no request has carried yet', () => {
  const request = parts(10, 1000)
  const added = { message: 1, saved: 900 }
  const last = { sent: request.slice(0, 2), hasMarks: true }
  expect(worthShortening([added], request, last, null)).toEqual([added])
})

it.each([
  ['little follows it', 200, [old]],
  ['much follows it', 5000, []]
])('weighs output the provider has cached when %s', (_case, after, expected) => {
  const sent = parts(1000, after)
  expect(worthShortening([old], [...sent, 'new'], { sent, hasMarks: false }, null)).toEqual(
    expected
  )
})

it('counts what comes before a change as well when the cache needs marks', () => {
  const sent = parts(5000, 1000, 200)
  const later = { message: 1, saved: 900 }
  expect(worthShortening([later], sent, { sent, hasMarks: false }, null)).toEqual([later])
  expect(worthShortening([later], sent, { sent, hasMarks: true }, null)).toEqual([])
})

it('leaves the oldest output when only what is near the end pays off', () => {
  const sent = parts(1000, 9000, 1000, 100)
  const near = { message: 2, saved: 900 }
  expect(worthShortening([old, near], sent, { sent, hasMarks: false }, null)).toEqual([near])
})

it('makes room in a window that is half full, whatever the cache holds', () => {
  const sent = parts(1000, 5000)
  const last = { sent, hasMarks: false }
  expect(worthShortening([old], sent, last, 20_000)).toEqual([])
  expect(worthShortening([old], sent, last, 10_000)).toEqual([old])
})

it('costs nothing once something earlier has changed anyway', () => {
  const sent = parts(1000, 5000)
  const last = { sent: ['another prompt', ...sent.slice(1)], hasMarks: true }
  expect(worthShortening([old], sent, last, null)).toEqual([old])
})

it('sees the same request when only its cache marks moved', () => {
  const body = (marked) => ({
    system: [{ type: 'text', text: 'rules' }],
    messages: ['one', 'two'].map((text) => ({
      role: 'user',
      content: [
        { type: 'text', text, ...(text === marked ? { cache_control: { type: 'ephemeral' } } : {}) }
      ]
    }))
  })
  expect(cachedParts(body('one'))).toEqual(cachedParts(body('two')))
  expect(hasCacheMarks(body('one'))).toBe(true)
  expect(hasCacheMarks(body('none'))).toBe(false)
})
