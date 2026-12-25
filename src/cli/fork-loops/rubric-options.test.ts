import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LoopRubric } from '../../shared/fork-loops/loop-rubric'
import { readRubricOption } from './rubric-options'

const RUBRIC: LoopRubric = {
  rubric: {
    version: 1,
    id: 'brief',
    revision: 1,
    criteria: [
      {
        id: 'sources',
        name: 'Every claim names a source',
        role: 'mandatory',
        anchors: [
          { score: 0, observable: 'No sources' },
          { score: 1, observable: 'A source for every claim' }
        ],
        passAt: 1,
        evidence: ['text']
      }
    ],
    minimumScored: 0
  },
  artifacts: [{ id: 'brief', kind: 'text', path: 'brief.md' }],
  maxSamples: 1,
  pairwise: false
}

let cwd = ''

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'quirky-rubric-cli-'))
})

afterEach(async () => {
  await rm(cwd, { recursive: true, force: true })
})

async function read(content: string) {
  await writeFile(join(cwd, 'rubric.json'), content)
  return readRubricOption(new Map([['rubric-file', 'rubric.json']]), cwd)
}

describe('readRubricOption', () => {
  it('reads a rubric relative to the working directory', async () => {
    expect(await read(JSON.stringify(RUBRIC, null, 2))).toEqual(RUBRIC)
  })

  it('tells removing the rubric from leaving it alone', async () => {
    expect(await readRubricOption(new Map([['no-rubric', true]]), cwd)).toBeNull()
    expect(await readRubricOption(new Map(), cwd)).toBeUndefined()
  })

  it.each<[string, string, string]>([
    [
      'a pass mark that is the lowest score',
      JSON.stringify({
        ...RUBRIC,
        rubric: {
          ...RUBRIC.rubric,
          criteria: RUBRIC.rubric.criteria.map((criterion) => ({ ...criterion, passAt: 0 }))
        }
      }),
      'rubric.criteria.0.passAt'
    ],
    ['a missing field', JSON.stringify({ ...RUBRIC, maxSamples: undefined }), 'maxSamples'],
    ['text that is not JSON', 'criteria: []', 'not valid JSON']
  ])('names the problem with %s', async (_name, content, expected) => {
    await expect(read(content)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining(expected)
    })
  })

  it.each<[string, [string, string | boolean][]]>([
    [
      'both flags',
      [
        ['rubric-file', 'rubric.json'],
        ['no-rubric', true]
      ]
    ],
    ['a value on the switch', [['no-rubric', 'false']]],
    ['a file that is not there', [['rubric-file', 'absent.json']]]
  ])('refuses %s', async (_name, flags) => {
    await expect(readRubricOption(new Map(flags), cwd)).rejects.toMatchObject({
      code: 'invalid_argument'
    })
  })
})
