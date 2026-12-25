import { expect, it } from 'vitest'
import { scenariosAcross } from '../../packages/plugin-sdk/scenario-text'
import { readRequirementSourceItems } from './requirement-source-items'

const RULE = 'Never delete the backup'
const SOURCE = [
  '- SC-1: Given a, when b, then c',
  `- ${RULE}`,
  '- SC-2: Later',
  '- Given the export is on',
  '- When it ends, then log it',
  '',
  '### Scenario: Export',
  'Given d',
  'When e',
  'Then f',
  '',
  '### Rules',
  '- Document it'
].join('\n')

/** What the approved text says as scenarios, and what it says next to them. */
function readBack(source: string, limit?: number) {
  const texts = readRequirementSourceItems(source, limit).items.map(({ text }) => text)
  const found = scenariosAcross(texts)
  return {
    requirements: texts.length,
    scenarios: found.flat().map(({ range: _range, ...content }) => content),
    others: texts.flatMap((text, at) =>
      text
        .split('\n')
        .filter((_line, index) =>
          found[at]!.every(({ range }) => index + 1 < range.startLine || index + 1 > range.endLine)
        )
        .filter((line) => line !== '' && line !== '---')
    )
  }
}

it('never makes an item part of the scenario that it shares a requirement with', () => {
  const apart = readBack(SOURCE)
  expect(apart).toMatchObject({
    requirements: 7,
    scenarios: [
      { id: 'SC-1', outcome: 'c', complete: true },
      { title: 'Export', outcome: 'f', complete: true }
    ],
    others: [
      RULE,
      'SC-2: Later',
      'Given the export is on',
      'When it ends, then log it',
      'Document it'
    ]
  })
  for (const limit of [1, 2, 3, 4]) {
    expect(readBack(SOURCE, limit)).toEqual({ ...apart, requirements: limit })
  }
  const edited = readBack(SOURCE.replace(RULE, 'Keep three backups'), 2)
  expect(edited.scenarios).toEqual(apart.scenarios)
})
