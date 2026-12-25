import { expect, it } from 'vitest'
import { failureExcerpt } from './failure-excerpt'

const WORKSPACE = '/work/app'

const VITEST = `
 RUN  v4.0.0 /work/app

stderr | src/queue.test.ts > drops a broken job
Error: a passing test logs this
    at drop (/work/app/src/queue.ts:31:9)

 ❯ src/retry.test.ts (2 tests | 1 failed) 6ms
   ✓ retry > adds 1ms
   × retry > doubles 4ms
     → expected 2 to be 4 // Object.is equality

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/retry.test.ts > retry > doubles
AssertionError: expected 2 to be 4 // Object.is equality

- Expected
+ Received

- 4
+ 2

 ❯ src/retry.test.ts:7:27
      6|     // twice
      7|     expect(double(1)).toBe(4)
       |                       ^

 Test Files  1 failed (1)
      Tests  1 failed | 1 passed (2)
   Start at  10:00:00
   Duration  300ms

Command exited with code 1`

const NODE_SPEC = `✖ retries twice (1.1ms)
ℹ tests 1
ℹ suites 0
ℹ pass 0
ℹ fail 1
ℹ duration_ms 49.2

✖ failing tests:

test at retry.test.mjs:5:1
✖ retries twice (1.1ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:

  'broken' !== 'fixed'

      at TestContext.<anonymous> (file:///work/app/retry.test.mjs:6:10)
      at Test.run (node:internal/test_runner/test:1047:25) {
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: 'broken',
    expected: 'fixed',
    operator: 'strictEqual',
    diff: 'simple'
  }

Command exited with code 1`

const UNITTEST = `F
======================================================================
FAIL: test_retry (test_retry.Retry.test_retry)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/usr/lib/python3.12/unittest/mock.py", line 1396, in patched
    return func(*newargs, **newkeywargs)
  File "/work/app/test_retry.py", line 4, in test_retry
    self.assertEqual(read(), 'fixed')
AssertionError: 'broken' != 'fixed'

----------------------------------------------------------------------
Ran 1 test in 0.006s

FAILED (failures=1)`

it.each([
  ['vitest', VITEST, 'src/retry.test.ts:7:27', ['retry > doubles', 'expected 2 to be 4']],
  ['node', NODE_SPEC, 'retry.test.mjs:5:1', ['retries twice', "'broken' !== 'fixed'"]],
  ['unittest', UNITTEST, 'test_retry.py:4', ['test_retry', "'broken' != 'fixed'"]],
  [
    'go',
    '--- FAIL: TestRetry (0.00s)\n    retry_test.go:4: got 1\nFAIL\nFAIL\tapp\t0.002s\nFAIL',
    'retry_test.go:4',
    ['TestRetry', 'got 1']
  ],
  [
    'a compiler',
    'src/a.ts(5,3): error TS2322: Not a number.\n\nFound 1 error.',
    'src/a.ts:5:3',
    ['TS2322']
  ],
  [
    'a linter',
    '  × no-unused-vars: x is unused\n   ╭─[/work/app/src/a.ts:1:7]\n 1 │ const x\n   ╰────',
    'src/a.ts:1:7',
    ['x is unused']
  ]
])('quotes the failure and its line from %s', (_runner, output, location, said) => {
  const excerpt = failureExcerpt(output, WORKSPACE)
  expect(excerpt?.location).toBe(location)
  for (const text of said) {
    expect(excerpt?.text).toContain(text)
  }
  expect(excerpt?.text).not.toContain('a passing test logs this')
})

it('quotes the error without a place that isn’t in the workspace', () => {
  const output = `${'preparing\n'.repeat(50)}Error: no database\n    at open (/work/app/node_modules/db/open.js:3:4)\n${'cleaning up\n'.repeat(50)}`
  const excerpt = failureExcerpt(output, WORKSPACE)
  expect(excerpt?.location).toBeNull()
  expect(excerpt?.text).toContain('Error: no database')
})

it('keeps a far location with the failure it is about', () => {
  const diff = Array.from({ length: 14 }, (_, index) => `-   row ${index}`).join('\n')
  const excerpt = failureExcerpt(
    `FAIL src/a.test.ts > sorts\nAssertionError: rows differ\n${diff}\n ❯ src/a.test.ts:9:3\n`,
    WORKSPACE
  )
  expect(excerpt?.text.split('\n').at(0)).toBe('FAIL src/a.test.ts > sorts')
  expect(excerpt?.text).toMatch(/\n…\n.*row 13\n ❯ src\/a\.test\.ts:9:3$/)
})

it('falls back to the last lines, and says nothing about no output', () => {
  expect(failureExcerpt('one\ntwo\n', WORKSPACE)).toEqual({ text: 'one\ntwo', location: null })
  expect(failureExcerpt('\n', WORKSPACE)).toBeNull()
})

it('stays short whatever a check prints', () => {
  const excerpt = failureExcerpt(`Error: ${'x/'.repeat(400_000)}\n`.repeat(20), WORKSPACE)
  expect(excerpt?.text.length).toBeLessThanOrEqual(1200)
})
