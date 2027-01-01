// Candidate checkpoints over a real folder, a real git repository and the real journal database.

import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from 'vitest'
import type { PiCandidateVerification } from '../../../../shared/pi-candidate-checkpoint'
import { EditVersions } from '../../../pi/harness-bridge/edit-versions'
import { sourceRootIdentity } from '../../../plugins/plugin-source-capture'
import { openTestJournalHostDatabase } from '../../agent-session-journal/journal-host-database-test-support'
import { PiCandidateCheckpointRecords } from './pi-candidate-checkpoint-records'
import { PiCandidateCheckpoints } from './pi-candidate-checkpoints'

export async function createCandidateFolder(): Promise<string> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'quirky-candidates-folder-')))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  await writeFile(join(folder, 'a.txt'), 'a start\n')
  await writeFile(join(folder, 'b.txt'), 'b start\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'start')
  return folder
}

export type CandidateHostOptions = {
  folder: string
  state: string
  unsaved?: boolean
  onFenceEntry?: () => Promise<void>
}

export function startCandidateHost({
  folder,
  state,
  unsaved = false,
  onFenceEntry
}: CandidateHostOptions) {
  const database = () => openTestJournalHostDatabase(state)
  const versions = new EditVersions(database)
  const records = new PiCandidateCheckpointRecords(database)
  const owed: [string, string, readonly string[]][] = []
  const proof: { current: (input: string) => PiCandidateVerification | null } = {
    current: (input) => ({ ref: 'check-1', status: 'passed', input, at: Date.now() })
  }
  const candidates = new PiCandidateCheckpoints({
    records,
    versions,
    workspace: async () => ({ id: 'workspace', folder }),
    gateway: () => ({
      collect: async ({ paths }: { paths: string[] }) => ({
        texts: unsaved ? paths.map((path) => ({ clientId: 'c1', path, text: 'held' })) : [],
        silentPaths: [],
        combinedDiffPaths: [],
        release: async () => undefined
      })
    }),
    fence: async (_session, _folder, task) => {
      await onFenceEntry?.()
      return task()
    },
    owe: (sessionId, operationId, paths) => owed.push([sessionId, operationId, paths]),
    proofFor: async (_sessionId, { input }) => proof.current(input),
    logger: { warn: () => undefined }
  })
  return { versions, records, candidates, owed, proof }
}

/** A Pi edit Quirky can prove: the file really holds `after` afterwards. */
export async function provePiEdit({
  folder,
  versions,
  path,
  before,
  after
}: {
  folder: string
  versions: EditVersions
  path: string
  /** Null when Pi makes the file. */
  before: string | null
  after: string
}): Promise<void> {
  const workspace = { id: 'workspace', root: await sourceRootIdentity(folder) }
  await writeFile(join(folder, path), after)
  const row = versions.started('chat', {
    callId: path,
    turnId: 'turn',
    tool: 'edit',
    workspace,
    path
  })
  expect(row).not.toBeNull()
  expect(
    versions.proven('chat', [
      { row, before: before === null ? null : Buffer.from(before), after: Buffer.from(after) }
    ])
  ).toBe(true)
}
