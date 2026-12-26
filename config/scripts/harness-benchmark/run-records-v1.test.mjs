import { readFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { runCostSchema } from '../../../plugins/pipelines/src/contracts/pipelines-exports-v1.ts'
import { assembleArm, assembleRunRecords, verdict, verified } from './assembled-run-records.mjs'
import { readRunRecordsExport, recordDigestFor } from './run-records-v1.ts'
import { buildReport } from './run-report.mjs'
import { loadCorpus } from './task-corpus.mjs'

const readFixture = (name) =>
  readFileSync(path.join(import.meta.dirname, 'fixtures', 'pipeline-exercise', name), 'utf8')
const storedRecords = () => JSON.parse(readFixture('run-records.json'))

const assembled = () => assembleRunRecords([assembleArm('control', 'control', () => verified())])
const problemsOf = (value) => readRunRecordsExport(value).problems ?? []
const resealed = (record) => ({ ...record, recordDigest: recordDigestFor(record) })

describe('the stored pipeline exercise', () => {
  it('reproduces its report from the records alone', () => {
    const reading = readRunRecordsExport(storedRecords())
    expect(reading.problems).toBeUndefined()
    expect(buildReport(reading.export)).toEqual(JSON.parse(readFixture('report.json')))
  })

  it('ran the tasks that are pinned now', () => {
    const pinned = loadCorpus()
    expect(storedRecords().corpus).toMatchObject({
      corpusDigest: pinned.corpusDigest,
      tasks: pinned.tasks.map(({ taskId, snapshotDigest, taskDigest }) => ({
        taskId,
        snapshotDigest,
        taskDigest
      }))
    })
  })

  it('holds no prompt, hidden check, path or user name', () => {
    const text = readFixture('run-records.json')
    for (const { canary, prompt } of loadCorpus().tasks) {
      expect(text).not.toContain(canary)
      expect(text).not.toContain(prompt.slice(0, 40))
    }
    expect(text).not.toMatch(/\/(?:Users|home|root|tmp|private)\//)
    expect(text).not.toContain(`"${userInfo().username}"`)
  })

  it('reports costs that a Pipelines run summary would accept', () => {
    for (const { cost } of storedRecords().records) {
      expect(runCostSchema.parse(cost)).toEqual(cost)
    }
  })
})

describe('reading an export', () => {
  it('accepts a consistent one', () => {
    expect(readRunRecordsExport(assembled()).ok).toBe(true)
  })
  it('refuses scored live evidence in a run that was not live', () => {
    const value = assembled()
    value.run.live = false
    expect(problemsOf(value)).toEqual([
      expect.stringContaining('scored as live evidence in a run that was not live'),
      expect.stringContaining('scored as live evidence in a run that was not live')
    ])
  })

  it('accepts scored synthetic evidence in a run that was not live', () => {
    const value = assembleRunRecords([
      assembleArm('control', 'control', () => verified(), { evidence: 'synthetic' })
    ])
    value.run.live = false
    expect(readRunRecordsExport(value).ok).toBe(true)
  })

  it('refuses a version it does not know', () => {
    expect(problemsOf({ ...assembled(), version: 2 })).toEqual(['version 2 is not supported'])
  })

  it('refuses a result that was changed after the run', () => {
    const value = assembled()
    value.records[0].interventions.followUps = 3
    expect(problemsOf(value)).toEqual([expect.stringContaining('does not match its digest')])
  })

  it('refuses a record of another snapshot, even with a matching digest', () => {
    const value = assembled()
    value.records[0] = resealed({ ...value.records[0], snapshotDigest: 'b'.repeat(64) })
    expect(problemsOf(value)).toEqual([
      expect.stringContaining('does not match its identity'),
      expect.stringContaining('ran a snapshot its corpus does not list')
    ])
  })

  it('refuses a configuration that was changed after the run', () => {
    const value = assembled()
    value.arms[0].configuration.effort = 'low'
    expect(problemsOf(value)).toEqual(['the configuration of control does not match its digest'])
  })

  it('refuses a missing attempt, which would shrink a denominator', () => {
    const value = assembled()
    value.records.pop()
    expect(problemsOf(value)).toEqual(['1 records for 2 planned attempts'])
  })

  it('refuses the same attempt twice', () => {
    const value = assembled()
    value.records[1] = value.records[0]
    expect(problemsOf(value)).toEqual(
      expect.arrayContaining([expect.stringContaining('appears twice')])
    )
  })

  it('refuses failed work that claims to have no reason', () => {
    const value = assembled()
    value.records[0] = resealed({ ...value.records[0], final: verdict({ acceptance: 1 }) })
    expect(problemsOf(value)).toEqual([expect.stringContaining('contradicts its check')])
  })

  it('refuses text that has no place in a record', () => {
    const value = assembled()
    value.records[0].prompt = 'the raw prompt'
    expect(problemsOf(value)).toEqual([expect.stringContaining('prompt')])
  })
})

it('gives equal attempts equal digests whenever they ran', () => {
  const [record] = assembled().records
  const later = { startedAt: '2026-02-02T00:00:00.000Z', elapsedMs: 5 }
  expect(recordDigestFor({ ...record, observation: later })).toBe(record.recordDigest)
  expect(recordDigestFor({ ...record, modelsServed: ['model-b'] })).not.toBe(record.recordDigest)
})
