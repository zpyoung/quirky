import { expect, it } from 'vitest'
import { WorkFocus } from '../../../../plugins/pi-bolt/src/extension/work-focus'

const written = (content: string): string[] => {
  const focus = new WorkFocus()
  focus.changed('write', { path: 'src/retry.ts', content })
  return focus.report().symbols
}

it('names what a reader would search for, and no plain word or keyword', () => {
  expect(
    written('if (ready) { return retryImport + load_settings(plain) } // open  (now) $x9Y')
  ).toEqual(['retryImport', 'load_settings', 'open', '$x9Y'])
})

it('leaves out a name that is too long to send, and keeps the ones after it', () => {
  expect(written(`${'aB'.repeat(65)} retryImport`)).toEqual(['retryImport'])
})

it.each([
  ['letters', 'abcdefghij'],
  ['hex digits', 'a1b2c3d4e5'],
  ['spaces', '          ']
])('takes one long run of %s without holding up the chat', (_what, part) => {
  const run = part.repeat(20_000)
  const focus = new WorkFocus()
  focus.asked(`retryImport ${run}`)
  expect(focus.report().words).toContain('retryImport')
  expect(written(`retryImport ${run}`)).toEqual(['retryImport'])
})
