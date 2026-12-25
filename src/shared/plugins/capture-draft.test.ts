import { expect, it } from 'vitest'
import {
  CAPTURE_LIMITS,
  captureExcerpt,
  capturePageAddress,
  captureTitle,
  plainCaptureText
} from './capture-draft'

it('keeps what terminal output says and drops everything that steers a terminal', () => {
  expect(
    plainCaptureText('\u001b[1;32m$ pnpm lint\u001b[0m\r\n\tok  \r\n\u001b]0;title\u0007')
  ).toBe('$ pnpm lint\n\tok')
  // A right-to-left override would show this command as a different one.
  expect(plainCaptureText('rm \u202egnp.exe\u200b')).toBe('rm gnp.exe')
})

it('shortens long text to whole characters and says that it did', () => {
  const long = `${'a'.repeat(CAPTURE_LIMITS.excerpt - 1)}😀`
  expect(captureExcerpt(long)).toEqual({
    text: 'a'.repeat(CAPTURE_LIMITS.excerpt - 1),
    shortened: true
  })
  expect(captureExcerpt('one line')).toEqual({ text: 'one line', shortened: false })
  expect(captureExcerpt(' \n\u001b[0m')).toBeNull()
})

it('names a pick with its first line, or with the given name when it has none', () => {
  expect(captureTitle('\n  Rate   limits\nsecond line', 'Chat')).toBe('Rate limits')
  expect(captureTitle('\u001b[0m', 'Chat')).toBe('Chat')
})

it('keeps no text and no title that looks like it holds a password or key', () => {
  const key = `npm_${'a1'.repeat(18)}`
  for (const secret of ['export DB_PASSWORD=hunter2hunter2', key, 'curl --token abc123def456']) {
    expect(captureExcerpt(`pnpm lint\n${secret}`)).toBeNull()
    expect(captureTitle(secret, 'Chat')).toBe('Chat')
  }
  // Shortened first, the part that is left of the key would pass.
  expect(captureExcerpt(`${'a '.repeat(CAPTURE_LIMITS.excerpt / 2 - 5)}${key}`)).toBeNull()
  expect(captureExcerpt('tokenLimit = 200000')).toMatchObject({ text: 'tokenLimit = 200000' })
})

it('takes web addresses only, without the sign-in details in them', () => {
  expect(capturePageAddress('https://me:secret@example.com/a?b=1#c')).toBe(
    'https://example.com/a?b=1#c'
  )
  for (const address of ['file:///etc/hosts', 'javascript:alert(1)', 'about:blank', 'not a url']) {
    expect(capturePageAddress(address)).toBeNull()
  }
})
