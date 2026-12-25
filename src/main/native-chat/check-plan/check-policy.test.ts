import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { readCheckPolicy } from './check-policy'

const check = (more: string) => `checks:
  - id: unit
    title: Unit tests
    kind: tests
    paths: ['src/**']
${more}`

it('lets this repository’s chats run only its two scoped checks on this machine', () => {
  const policy = readCheckPolicy(readFileSync('quirky.yaml', 'utf8'))
  expect(policy?.incomplete).toBe(false)
  expect(policy?.checks.flatMap(({ run }) => run ?? []).toSorted()).toEqual([
    'pnpm lint:files -- {files}',
    'pnpm typecheck:files -- {files}'
  ])
})

it('is null for a repository that lists none', () => {
  expect(readCheckPolicy('scripts:\n  setup: pnpm install\n')).toBeNull()
})

it.each([
  ['a second command', "    run: 'pnpm unit {files} && rm -rf out'"],
  ['files inside another word', "    run: 'pnpm unit --only={files}'"],
  ['two ways to run', "    run: pnpm unit\n    ci: ['unit']"],
  ['a field Quirky doesn’t know', '    run: pnpm unit\n    trusted: true'],
  ['an id already used', '    run: pnpm unit\n  - { id: unit, title: Again, kind: ui, paths: [a] }']
])('says the list is incomplete when an entry has %s', (_case, more) => {
  expect(readCheckPolicy(check(more))?.incomplete).toBe(true)
})

it('does not mistake a list it can’t read for none', () => {
  expect(readCheckPolicy('checks:\n  - id: [unclosed')).toMatchObject({
    checks: [],
    incomplete: true
  })
})
