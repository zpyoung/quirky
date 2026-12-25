import { afterEach, expect, it } from 'vitest'
import { notesProject, REPO } from '../notes-project-fixture'
import type { Note } from '../store/ownership-records'
import { domainNotes } from './owner-briefing'

const project = notesProject()
afterEach(() => project.db.close())

it('keeps an invariant however many constraints later answers add', () => {
  const note = (id: string, kind: Note['kind']): Note => ({
    id,
    domain: 'notes',
    kind,
    text: id,
    basis: null,
    sourceRevision: null,
    consultationId: null,
    author: 'claude',
    at: 0
  })
  project.ledger.notes.put('invariant', note('invariant', 'invariant'))
  for (let index = 0; index < 150; index += 1) {
    project.ledger.notes.put(`constraint-${index}`, note(`constraint-${index}`, 'constraint'))
  }
  const kept = domainNotes(project.ledger, 'notes', REPO).map(({ id }) => id)
  expect(kept).toContain('invariant')
  expect(kept).toContain('constraint-149')
})
