import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { lineKindsIn, scenariosAcross, scenariosIn } from '../../packages/plugin-sdk/scenario-text'

const UNDO_TURN = readFileSync(
  join(process.cwd(), 'plugins/code-intelligence/src/fixtures/undo-turn/scenarios.md'),
  'utf8'
)

describe('scenarios in requirement text', () => {
  it('reads the numbered list of a real spec without its example data', () => {
    const scenarios = scenariosIn(UNDO_TURN)

    expect(scenarios.map(({ id, title, complete }) => [id, title, complete])).toEqual([
      ['SC-1', 'Undo a small fix', true],
      ['SC-2', 'Undo one file', true],
      ['SC-3', 'Keep a later edit on other lines', true],
      ['SC-6', 'A file changes while the confirmation is open', true],
      ['SC-13', 'A command changed files', true]
    ])
    expect(scenarios[2]).toMatchObject({
      given: 'you edited a different part of the file after Pi',
      when: 'you undo',
      outcome:
        "Pi's change is removed and yours stays. The confirmation says your later edit will be kept.",
      mustNot: []
    })
    expect(scenarios[3].mustNot).toEqual(["It never writes over a change it hasn't checked."])
    expect(scenarios[4]).toMatchObject({
      when: 'the turn ends',
      mustNot: ['the file is listed under "Changed during this turn", never as changed by Pi.']
    })
  })

  it('reads scenarios that start at a heading, up to the next one of that level', () => {
    const text = [
      '### Scenario: Undo one file',
      '- **Given** Pi edited several files',
      '- **When** you undo one',
      '- **Then** only that file changes',
      '### SC-2: Keep a later edit',
      'Given you edited it, when you undo, then yours stays.',
      '',
      '#### Limits',
      'It must not touch another file.',
      '',
      '## Other work',
      'Document it.'
    ].join('\n')

    expect(scenariosIn(text)).toMatchObject([
      {
        id: expect.stringMatching(/^scenario:[0-9a-f]{16}$/),
        title: 'Undo one file',
        given: 'Pi edited several files',
        when: 'you undo one',
        outcome: 'only that file changes',
        complete: true,
        range: { startLine: 1, endLine: 4 }
      },
      {
        id: 'SC-2',
        given: 'you edited it',
        when: 'you undo',
        mustNot: ['It must not touch another file.'],
        range: { startLine: 5, endLine: 9 }
      }
    ])
  })

  it('reads steps at the start of lines, and leaves the text after them out', () => {
    const text = [
      'Scenario: UTF-8 names',
      'Given a file named with accents',
      'And a folder',
      'When you export',
      'Then the name is kept',
      '',
      'Exports stay fast.'
    ].join('\n')

    expect(scenariosIn(text)).toMatchObject([
      {
        title: 'UTF-8 names',
        given: 'a file named with accents\nAnd a folder',
        outcome: 'the name is kept',
        range: { startLine: 1, endLine: 5 }
      }
    ])
  })

  it('reports a scenario with a missing step as incomplete, and an ordinary ID as none', () => {
    const text = [
      '- EXP-1: The export command writes a CSV file.',
      '- SC-4: Undo offline',
      '  - **Given** the computer is offline, **when** you undo',
      '- [ ] SC-5: Given a, when b, then c'
    ].join('\n')

    expect(scenariosIn(text)).toMatchObject([
      { id: 'SC-4', given: 'the computer is offline', outcome: '', complete: false },
      { id: 'SC-5', complete: true }
    ])
  })

  it('ignores scenarios in fenced code', () => {
    const text = ['```md', '### SC-1: Example', 'Given a, when b, then c', '```'].join('\n')
    expect(scenariosIn(text)).toEqual([])
  })

  it('names two scenarios that share an ID or a title by their wording, wherever they stand', () => {
    const first = '- SC-1: Undo\n  - Given a, when b, then c'
    const second = '- SC-1: Undo\n  - Given a, when b, then d'
    const ids = scenariosIn(`${first}\n${second}`).map(({ id }) => id)

    expect(ids).toEqual([
      expect.stringMatching(/^scenario:[0-9a-f]{16}$/),
      expect.stringMatching(/^scenario:[0-9a-f]{16}$/)
    ])
    expect(new Set(ids).size).toBe(2)
    expect(scenariosIn(`${second}\n${first}`).map(({ id }) => id)).toEqual(ids.toReversed())
    expect(
      scenariosAcross([first, second])
        .flat()
        .map(({ id }) => id)
    ).toEqual(ids)
    expect(scenariosAcross([first]).flat()).toMatchObject([{ id: 'SC-1' }])
  })

  it('tells the lines around scenarios apart, but not inside a code block', () => {
    const text = '# Undo\n\n---\nKeep edits\n```sh\n# not a title\n---\n\n```\n***'

    expect(lineKindsIn(text)).toEqual([
      'heading',
      'blank',
      'break',
      'text',
      'text',
      'text',
      'text',
      'blank',
      'text',
      'break'
    ])
  })

  it('gives a scenario the same content when its list is renumbered', () => {
    const entry = (mark: string, indent: string) =>
      [
        `${mark} **SC-5: Unsaved text**`,
        `${indent}- **Given** a, **when** b, **then**:`,
        `${indent}  - one`,
        `${indent}  - two`
      ].join('\n')
    const [before] = scenariosIn(entry('9.', '   '))
    const [after] = scenariosIn(entry('10.', '    '))

    expect(before).toMatchObject({ outcome: '- one\n- two' })
    expect(after).toEqual(before)
  })
})
