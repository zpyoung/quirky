import { expect, it } from 'vitest'
import { UNDO_OBJECTIVE } from '../fixtures/approved-undo-turn'
import { LATER_EDIT, UNDO_FILE, UNDO_LINES } from '../fixtures/mapped-workspace'
import { gapsAnswer, inShort, reviewedWorkspace } from '../fixtures/reviewed-workspace'
import { provideGaps } from '../gaps-provider'
import { openContext } from './review-context'

const OF = { objectiveId: UNDO_OBJECTIVE }

it('compares what a review handed over, and nothing in its place', async () => {
  const { link, edit, before, panel, host, directory, open } = await reviewedWorkspace()
  await link(UNDO_LINES, LATER_EDIT)
  const text = host.state.disk.get(UNDO_FILE.path)!
  const after = await edit({ [UNDO_FILE.path]: text.replace('merged === null', 'merged !== null') })
  const { resourceId } = await openContext(
    host.context(directory, 'desktop'),
    {
      kind: 'range',
      subject: 'before..after',
      index: { generationId: after },
      before: { generationId: before }
    },
    open
  )
  const asked = { contextId: resourceId.replace('context:', ''), of: OF }
  const { ask } = panel()
  const answer = gapsAnswer.parse(await ask('explorer.gaps', asked))
  expect(answer).toMatchObject({ generation: { id: after } })
  expect(inShort(answer)['SC-3']).toEqual([
    'stale: code_changed',
    'guard_inverted undoFile',
    'files_changed'
  ])
  const gone = { status: 'unavailable', reason: 'context_unavailable' }
  expect(await ask('explorer.gaps', { ...asked, contextId: '0'.repeat(32) })).toEqual(gone)
  await edit({ 'src/later.ts': 'export const later = 1\n' })
  expect(await ask('explorer.gaps', asked)).toEqual(gone)
  host.state.granted = false
  await expect(ask('explorer.gaps', asked)).rejects.toThrow('scope_denied')
})

it('lists for a person only what needs attention', async () => {
  const workspace = await reviewedWorkspace({ reviews: 'missingRun' })
  const { link, panel, host, approval, propose } = workspace
  await link(UNDO_LINES, LATER_EDIT)
  const { ask } = panel()
  const scenarios = async (show: 'all' | 'attention') => {
    const asked = { workspaceId: host.workspaceId, of: OF, show }
    return Object.keys(inShort(gapsAnswer.parse(await ask('explorer.gaps', asked))))
  }
  const all = ['R1', 'SC-1', 'SC-2', 'SC-3', 'SC-6', 'SC-13']
  const others = all.filter((id) => id !== 'SC-3')
  expect(await scenarios('all')).toEqual(all)
  // One sentence says for all of them that nobody reviewed anything.
  expect(await scenarios('attention')).toEqual(others)
  approval.state.reviews = 'partial'
  expect(await scenarios('attention')).toEqual(all)
  approval.state.reviews = 'met'
  expect(await scenarios('attention')).toEqual(others)
  // Nobody else would tell a person that a rule for recorded runs waits for them.
  await propose(UNDO_LINES, { ...LATER_EDIT, expects: { rule: 'once', environments: ['ci'] } })
  expect(await scenarios('attention')).toEqual(all)
})

it('leaves host paths out of what a paired device reads', async () => {
  const { approval, host, directory, open } = await reviewedWorkspace()
  approval.approve((text, id) =>
    id === 'R4' ? '**SC-3: See /Users/me/notes.txt** **Given** a, **when** b, **then** c.' : text
  )
  const input = { workspaceId: host.workspaceId, of: { ...OF, scenarioId: 'SC-3' } }
  const read = (kind: 'desktop' | 'paired-device') =>
    provideGaps(host.context(directory, kind), input, open)
  const titled = (title: string) => ({ obligations: [{ scenario: { title } }] })
  expect(await read('desktop')).toMatchObject(titled('See /Users/me/notes.txt'))
  expect(await read('paired-device')).toMatchObject(titled('See [redacted-path]'))
})
