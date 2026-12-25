import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  countAnswers,
  expectedMatches,
  observedAnswers,
  plantedCounts
} from './observed-answers.mjs'
import { pinsOf } from './observed-part-pins.mjs'
import { readObservedPart } from './observed-corpus.mjs'

const readPinned = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'))
const pinnedMatches = readPinned('./expected-matches.json')
const pinnedShapes = readPinned('./observed-shapes.json')

describe.each(['tuning', 'heldOut'])('the %s part', (part) => {
  const projects = observedAnswers(part)

  it('gives the pinned match IDs and has the pinned shape', () => {
    expect(expectedMatches(part)).toEqual(pinnedMatches[part])
    const { projects: held } = readObservedPart(part)
    expect(held.map((project) => pinsOf(project, project.heldBytes))).toEqual(
      pinnedShapes[part].projects
    )
  })

  it('holds what the chat scripts made happen, counted without the reference', () => {
    for (const project of projects) {
      const counted = countAnswers(project)
      expect(counted).toEqual(plantedCounts(project, Object.keys(counted)))
    }
  })

  it('tells a retry from the same tool that succeeded right after with other arguments', () => {
    const [{ matches }] = projects
    const retries = new Set(matches.retriedToSuccess.map(({ nodes }) => nodes.join()))
    const others = matches.bashSuccessNext.filter(({ nodes }) => !retries.has(nodes.join()))
    expect(retries.size).toBeGreaterThan(0)
    expect(others.length).toBeGreaterThan(0)
  })
})
