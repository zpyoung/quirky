import { expect, test } from 'vitest'
import { createOutputSink } from '../../bounded-output-sink'

test('default head capture fills the byte cap and preserves the first bytes', () => {
  const sink = createOutputSink(4)

  expect(sink.buffer()).toEqual(Buffer.alloc(0))
  expect(sink.text()).toBe('')
  expect(sink.truncated()).toBe(false)

  sink.write('ab')
  expect(sink.text()).toBe('ab')
  expect(sink.truncated()).toBe(false)

  sink.write(Buffer.from([0, 0x63]))
  expect(sink.buffer()).toBeInstanceOf(Buffer)
  expect(sink.buffer()).toEqual(Buffer.from([0x61, 0x62, 0, 0x63]))
  expect(sink.text()).toBe('ab\0c')
  expect(sink.truncated()).toBe(false)

  sink.write('')
  expect(sink.truncated()).toBe(false)

  sink.write('de')
  sink.write(Buffer.from('f'))
  expect(sink.buffer()).toEqual(Buffer.from([0x61, 0x62, 0, 0x63]))
  expect(sink.text()).toBe('ab\0c')
  expect(sink.truncated()).toBe(true)
})

test('tail capture keeps the newest bytes across short, exact-cap, and oversized writes', () => {
  const sink = createOutputSink(4, 'tail')

  sink.write('a')
  expect(sink.text()).toBe('a')
  expect(sink.truncated()).toBe(false)

  sink.write(Buffer.from('bcd'))
  expect(sink.text()).toBe('abcd')
  expect(sink.truncated()).toBe(false)

  sink.write('ef')
  expect(sink.text()).toBe('cdef')
  expect(sink.truncated()).toBe(true)

  sink.write('wxyz')
  expect(sink.buffer()).toEqual(Buffer.from('wxyz'))

  sink.write(Buffer.from('12345'))
  expect(sink.buffer()).toBeInstanceOf(Buffer)
  expect(sink.buffer()).toEqual(Buffer.from('2345'))

  sink.write('!')
  expect(sink.buffer()).toEqual(Buffer.from('345!'))
  expect(sink.text()).toBe('345!')
  expect(sink.truncated()).toBe(true)
})

test('head and tail decode the retained bytes when a UTF-8 character spans writes', () => {
  const head = createOutputSink(3, 'head')
  const tail = createOutputSink(3, 'tail')
  const first = Buffer.from([0x61, 0xe2])
  const second = Buffer.from([0x82, 0xac])

  head.write(first)
  tail.write(first)
  expect(head.text()).toBe('a\uFFFD')
  expect(tail.text()).toBe('a\uFFFD')

  head.write(second)
  tail.write(second)
  expect(head.buffer()).toEqual(Buffer.from([0x61, 0xe2, 0x82]))
  expect(head.text()).toBe('a\uFFFD')
  expect(head.truncated()).toBe(true)
  expect(tail.buffer()).toEqual(Buffer.from([0xe2, 0x82, 0xac]))
  expect(tail.text()).toBe('€')
  expect(tail.truncated()).toBe(true)
})

test('tail capture counts the encoded bytes in a string write', () => {
  const sink = createOutputSink(2, 'tail')

  sink.write('é')
  expect(sink.buffer()).toEqual(Buffer.from([0xc3, 0xa9]))
  expect(sink.text()).toBe('é')
  expect(sink.truncated()).toBe(false)

  sink.write('!')
  expect(sink.buffer()).toEqual(Buffer.from([0xa9, 0x21]))
  expect(sink.text()).toBe('\uFFFD!')
  expect(sink.truncated()).toBe(true)
})

test.each(['head', 'tail'] as const)(
  '%s capture with a zero-byte cap flags only nonempty output',
  (mode) => {
    const sink = createOutputSink(0, mode)

    sink.write('')
    expect(sink.text()).toBe('')
    expect(sink.truncated()).toBe(false)

    sink.write(Buffer.from([0]))
    sink.write(Buffer.alloc(0))
    expect(sink.buffer()).toEqual(Buffer.alloc(0))
    expect(sink.text()).toBe('')
    expect(sink.truncated()).toBe(true)
  }
)

test('tail capture accepts the largest safe byte cap and rejects the next value', () => {
  const sink = createOutputSink(Number.MAX_SAFE_INTEGER, 'tail')
  sink.write('a')
  sink.write(Buffer.from('b'))
  expect(sink.buffer()).toEqual(Buffer.from('ab'))
  expect(sink.text()).toBe('ab')
  expect(sink.truncated()).toBe(false)

  expect(() => createOutputSink(Number.MAX_SAFE_INTEGER + 1, 'tail').write('a')).toThrow(
    expect.toSatisfy(
      (error: unknown) =>
        error instanceof RangeError &&
        error.message === 'Retained suffix limit must be a non-negative safe integer'
    )
  )
})
