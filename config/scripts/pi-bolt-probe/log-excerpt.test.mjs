import { expect, it } from 'vitest'
import { logExcerpt, printsLog } from '../../../plugins/pi-bolt/src/extension/log-excerpt'

it.each([
  'npm test',
  'cd app && CI=1 pnpm run build:web 2>&1 | tail -n 200',
  'npx tsc --noEmit > /dev/null; echo done',
  'timeout 60 ./node_modules/.bin/vitest run',
  'cargo build --release',
  './gradlew assemble'
])('knows that `%s` prints a log', (command) => {
  expect(printsLog(command)).toBe(true)
})

it.each([
  'cat build.log',
  'npm test && cat coverage.txt',
  'npm test | grep failed',
  'npm test > out.txt; cat out.txt',
  'git diff',
  'npm run print-config',
  'npm view react',
  'echo $(npm test)',
  'constructor test',
  'cd app'
])('doesn’t take what `%s` prints for a log', (command) => {
  expect(printsLog(command)).toBe(false)
})

const step = (at) => `compiled module ${at}`
const steps = (from, to) => Array.from({ length: to - from + 1 }, (_, at) => step(from + at))

/** Puts an excerpt back over the log it came from. Throws when a line or a gap is wrong. */
function linesShown(excerpt, log) {
  const whole = log.split('\n')
  const shown = []
  let at = 0
  for (const line of excerpt.split('\n')) {
    const gap = /^\[lines (\d+)-(\d+) left out\]$/.exec(line)
    if (gap) {
      expect(Number(gap[1])).toBe(at + 1)
      at = Number(gap[2])
    } else {
      expect(line).toBe(whole[at])
      at += 1
      shown.push(at)
    }
  }
  expect(at).toBe(whole.length)
  return shown
}

it('keeps every error, the place it names and the exit status of a failed build', () => {
  const log = [
    ...steps(1, 300),
    'error[E0308]: mismatched types',
    '  --> src/orders.rs:42:7',
    ...steps(303, 600),
    'src/stock.ts(9,1): error TS1005: expected a comma',
    ...steps(602, 900),
    '',
    'Command exited with code 101'
  ].join('\n')
  const excerpt = logExcerpt(log, true)
  const shown = linesShown(excerpt, log)
  expect(shown).toEqual(expect.arrayContaining([1, 301, 302, 601, 900, 902]))
  expect(shown).not.toContain(150)
  expect(excerpt.length).toBeLessThan(log.length / 4)
})

it('has room for the errors however long the end of a log is', () => {
  const tail = Array.from({ length: 60 }, (_, at) => `${step(at)} ${'x'.repeat(380)}`)
  const log = [...steps(1, 200), 'src/a.ts:3 TypeError: x is not a function', ...tail].join('\n')
  const shown = linesShown(logExcerpt(log, true), log)
  expect(shown).toContain(201)
  expect(shown).toContain(261)
})

it('keeps the first errors when there are more than fit', () => {
  const errors = Array.from({ length: 2000 }, (_, at) => `src/a.ts:${at}: error: no such name`)
  const log = [...steps(1, 100), ...errors].join('\n')
  const shown = linesShown(logExcerpt(log, true), log)
  expect(shown).toEqual(expect.arrayContaining([101, 102, 103]))
  expect(shown.length).toBeLessThan(500)
})

it('shows a problem a successful command printed, and no count of none', () => {
  const log = [
    ...steps(1, 200),
    'worker 3 failed, trying again',
    ...steps(202, 300),
    'Found 0 errors.',
    ...steps(302, 500)
  ].join('\n')
  const shown = linesShown(logExcerpt(log, false), log)
  expect(shown).toContain(201)
  expect(shown).not.toContain(301)
})
