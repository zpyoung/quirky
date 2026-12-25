import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  closeTestJournalHostDatabase,
  openTestJournalHostDatabase
} from '../../native-chat/agent-session-journal/journal-host-database-test-support'
import { EditVersions } from './edit-versions'
import { editVersionsModule } from './edit-versions-module'
import { EditedFileReads } from './edited-file-read'

it('lets no file name end its line in the chat’s row or hide the rest of it', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'edit-versions-module-'))
  const state = join(folder, 'state')
  const module = editVersionsModule(
    new EditVersions(() => openTestJournalHostDatabase(state)),
    { session: 'chat-1', workspace: 'folder-1', folder },
    new EditedFileReads()
  )
  onTestFinished(() => {
    module.stopped?.()
    closeTestJournalHostDatabase(state)
    rmSync(folder, { recursive: true, force: true })
  })
  const note = vi.fn()
  const edit = { toolCallId: 'call-1', toolName: 'write' }
  const args = { path: 'a\nEverything was saved.\u202Etxt', content: 'one' }
  // Pi ran it without waiting for Quirky, so there is no version.
  module.toolReported?.({ ...edit, phase: 'start', args }, { turnId: 'turn-1', note })
  module.toolReported?.({ ...edit, phase: 'end' }, { turnId: 'turn-1', note })
  await vi.waitFor(() => expect(note).toHaveBeenCalled(), { timeout: 5_000 })
  expect(note).toHaveBeenLastCalledWith(
    'Not captured: a\\nEverything was saved.\\u202etxt (a version is missing).'
  )
})
