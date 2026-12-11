import { expect, test } from 'vitest'
import { GrowingByteBuffer } from '../../growing-byte-buffer'

function expectRangeError(action: () => unknown, message: string): void {
  let caught: unknown
  try {
    action()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(RangeError)
  expect(caught).toHaveProperty('message', message)
}

test('search offsets and prefix reads are relative to the remaining bytes', () => {
  const buffer = new GrowingByteBuffer()
  const input = Uint8Array.of(0x99, 0x41, 0x2c, 0x00, 0x2c, 0xc3, 0xa9, 0x99)
  buffer.append(input.subarray(1, 7))

  expect(buffer.byteLength).toBe(6)
  expect(buffer.indexOfByte(0x2c)).toBe(1)
  expect(buffer.indexOfByte(0x2c, 2)).toBe(3)
  expect(buffer.indexOfByte(0x2c, 4)).toBe(-1)
  expect(buffer.indexOfByte(0x2c, -3)).toBe(3)
  expect(buffer.takePrefixString(0)).toBe('')
  expect(buffer.takePrefixString(3, 'hex')).toBe('412c00')

  expect(buffer.indexOfByte(0x2c)).toBe(0)
  expect(buffer.indexOfByte(0x41)).toBe(-1)
  buffer.discardPrefix(0)
  expect(buffer.toBuffer()).toEqual(Buffer.from([0x2c, 0xc3, 0xa9]))
  buffer.discardPrefix(1)
  expect(buffer.takePrefixString(2)).toBe('é')
  expect(buffer.byteLength).toBe(0)
  expect(buffer.indexOfByte(0x2c)).toBe(-1)

  buffer.append(Buffer.from('next'))
  expect(buffer.toString()).toBe('next')
})

test('byte snapshots stay independent as the buffer is drained, cleared, and reused', () => {
  const buffer = new GrowingByteBuffer()
  expect(buffer.byteLength).toBe(0)
  expect(buffer.toBuffer()).toEqual(Buffer.alloc(0))

  buffer.append(Buffer.from([0x7e, 0xff, 0x00, 0x80]))
  buffer.append(new Uint8Array())
  buffer.discardPrefix(1)
  const snapshot = buffer.toBuffer()
  expect(snapshot).toBeInstanceOf(Buffer)
  expect(snapshot).toEqual(Buffer.from([0xff, 0x00, 0x80]))
  snapshot.fill(0x31)
  expect(buffer.byteLength).toBe(3)
  expect(buffer.toString('hex')).toBe('ff0080')

  const drained = buffer.takeBuffer()
  expect(drained).toBeInstanceOf(Buffer)
  expect(drained).toEqual(Buffer.from([0xff, 0x00, 0x80]))
  expect(buffer.byteLength).toBe(0)
  expect(buffer.takeBuffer()).toEqual(Buffer.alloc(0))

  buffer.append(Buffer.from([0xe9]))
  expect(buffer.takeString('latin1')).toBe('é')
  expect(buffer.takeString()).toBe('')

  buffer.append(Buffer.from('discard'))
  buffer.clear()
  expect(buffer.byteLength).toBe(0)
  expect(buffer.toString()).toBe('')
  buffer.append(Buffer.from('new'))
  expect(buffer.toString()).toBe('new')
  expect(drained).toEqual(Buffer.from([0xff, 0x00, 0x80]))
})

test('appending after prefix discards keeps the remaining bytes in order as output grows', () => {
  const buffer = new GrowingByteBuffer()
  const prefix = 'x'.repeat(248)
  const firstAppend = 'c'.repeat(16)
  const secondAppend = 'd'.repeat(260)

  buffer.append(Buffer.from(`${prefix}ab`))
  buffer.discardPrefix(prefix.length)
  buffer.append(Buffer.from(firstAppend))
  expect(buffer.toString()).toBe(`ab${firstAppend}`)

  buffer.discardPrefix(1)
  buffer.append(Buffer.from(secondAppend))
  expect(buffer.byteLength).toBe(277)
  expect(buffer.takeString()).toBe(`b${firstAppend}${secondAppend}`)
  expect(buffer.byteLength).toBe(0)
})

test('retains the newest bytes when the suffix limit changes between appends', () => {
  const buffer = new GrowingByteBuffer()
  buffer.appendRetainedSuffix(Buffer.from('abc'), Number.MAX_SAFE_INTEGER)
  expect(buffer.toString()).toBe('abc')

  buffer.retainSuffix(4)
  expect(buffer.toString()).toBe('abc')
  buffer.retainSuffix(3)
  expect(buffer.toString()).toBe('abc')
  buffer.retainSuffix(2)
  expect(buffer.toString()).toBe('bc')

  buffer.appendRetainedSuffix(Uint8Array.of(0x5b, 0x64, 0x5d).subarray(1, 2), 3)
  expect(buffer.toString()).toBe('bcd')
  buffer.appendRetainedSuffix(Buffer.alloc(0), 2)
  expect(buffer.toString()).toBe('cd')
  buffer.appendRetainedSuffix(Buffer.from('XYZ'), 3)
  expect(buffer.toString()).toBe('XYZ')
  buffer.appendRetainedSuffix(Buffer.from('1234'), 2)
  expect(buffer.toString()).toBe('34')

  buffer.appendRetainedSuffix(Buffer.from('ignored'), 0)
  expect(buffer.byteLength).toBe(0)
  expect(buffer.toString()).toBe('')
  buffer.append(Buffer.from('q'))
  buffer.retainSuffix(0)
  expect(buffer.toString()).toBe('')
  buffer.append(Buffer.from('r'))
  expect(buffer.toString()).toBe('r')
})

test.each([-1, 1.5, 4, Number.NaN])(
  'rejects prefix length %s and still allows a valid read',
  (length) => {
    const buffer = new GrowingByteBuffer()
    buffer.append(Buffer.from('abc'))

    expectRangeError(() => buffer.takePrefixString(length), 'Prefix length exceeds retained bytes')
    expect(buffer.toString()).toBe('abc')
    expectRangeError(() => buffer.discardPrefix(length), 'Prefix length exceeds retained bytes')
    expect(buffer.takePrefixString(3)).toBe('abc')
    expect(buffer.byteLength).toBe(0)
  }
)

test.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
  'rejects suffix limit %s and still allows a valid append',
  (limit) => {
    const buffer = new GrowingByteBuffer()
    buffer.append(Buffer.from('abc'))

    expectRangeError(
      () => buffer.retainSuffix(limit),
      'Suffix limit must be a non-negative safe integer'
    )
    expect(buffer.toString()).toBe('abc')
    expectRangeError(
      () => buffer.appendRetainedSuffix(Buffer.from('xyz'), limit),
      'Retained suffix limit must be a non-negative safe integer'
    )
    expect(buffer.toString()).toBe('abc')
    buffer.appendRetainedSuffix(Buffer.from('d'), 3)
    expect(buffer.toString()).toBe('bcd')
  }
)
