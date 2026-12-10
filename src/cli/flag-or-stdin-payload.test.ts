import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getFlagOrStdinPayload } from './flag-or-stdin-payload'

function pipe(chunks: string[]): void {
  const stream = Readable.from(chunks)
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(
    // SAFETY: the reader uses only async iteration and the optional isTTY property.
    stream as typeof process.stdin
  )
}

const fromStdin = new Map<string, string | boolean>([['value-stdin', true]])

afterEach(() => vi.restoreAllMocks())

describe('reading a browser fill value from stdin', () => {
  it('keeps spaces and embedded newlines while dropping one terminal CRLF', async () => {
    pipe(['  a\n', 'b ', '\r\n'])
    await expect(
      getFlagOrStdinPayload(fromStdin, 'value', { trimTrailingNewline: true })
    ).resolves.toBe('  a\nb ')
  })

  it('rejects an empty pipe instead of erasing the field', async () => {
    pipe(['\n'])
    await expect(
      getFlagOrStdinPayload(fromStdin, 'value', { trimTrailingNewline: true })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
  })

  it('rejects simultaneous literal and stdin values', async () => {
    const flags = new Map(fromStdin).set('value', 'argv')
    await expect(getFlagOrStdinPayload(flags, 'value')).rejects.toMatchObject({
      code: 'invalid_argument'
    })
  })
})
