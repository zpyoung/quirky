import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { chooseFullWidth, estimateFullWidths, resolveFullShardCount } from './ci-unit-fanout.mjs'

const workMs = 12_100_000
const directories = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function shareFile(contents) {
  const directory = mkdtempSync(join(tmpdir(), 'quirky-unit-fanout-'))
  directories.push(directory)
  const path = join(directory, 'share.json')
  writeFileSync(path, contents)
  return path
}

it.each([
  [40, 24],
  [26, 24],
  [20, 14],
  [13, 10],
  [10, 10],
  [8, 8]
])('with %i free slots plans %i shards', (slots, count) => {
  expect(chooseFullWidth(estimateFullWidths(workMs, slots))).toBe(count)
})

it('estimates the shard and runner time that full PR runs showed', () => {
  const estimate = (count) =>
    estimateFullWidths(workMs, 40).find((candidate) => candidate.count === count)
  // Observed medians: 496 s and 91 min at 14 shards, 332 s and 108 min at 24.
  expect(Math.abs(estimate(14).finishMs - 496_000)).toBeLessThan(25_000)
  expect(Math.abs(estimate(14).runnerMs - 5_460_000)).toBeLessThan(300_000)
  expect(Math.abs(estimate(24).finishMs - 332_000)).toBeLessThan(25_000)
  expect(Math.abs(estimate(24).runnerMs - 6_492_000)).toBeLessThan(300_000)
})

it('keeps an explicit width whatever the demand', () => {
  const sharePath = shareFile('{"slots":8}')
  expect(resolveFullShardCount({ requested: '24', workMs, sharePath })).toEqual({
    count: 24,
    source: 'pinned'
  })
  expect(resolveFullShardCount({ requested: 'auto', workMs, sharePath })).toMatchObject({
    count: 8,
    source: 'demand'
  })
})

it.each([undefined, '', 'not json', '{"slots":0}', '{"slots":"9"}'])(
  'uses the default width when demand is %s',
  (contents) => {
    const sharePath = contents === undefined ? undefined : shareFile(contents)
    expect(resolveFullShardCount({ requested: 'auto', workMs, sharePath })).toMatchObject({
      count: 14,
      source: 'fallback'
    })
  }
)
