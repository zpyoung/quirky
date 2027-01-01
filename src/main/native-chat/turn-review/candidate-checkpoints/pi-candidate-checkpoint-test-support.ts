// Candidate checkpoints over a real folder, a real git repository and the real journal database.

import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from 'vitest'
import {
  piCandidateObjectiveRevision,
  type PiCandidateVerification
} from '../../../../shared/pi-candidate-checkpoint'
import { EditVersions } from '../../../pi/harness-bridge/edit-versions'
import { sourceRootIdentity } from '../../../plugins/plugin-source-capture'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../agent-session-journal/journal-host-database-test-support'
import { sha256OfBackup } from '../revert/backed-up-changes'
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
  /** The folder the workspace covers, when the chat's is one inside it. */
  root?: string
  unsaved?: boolean
  onFenceEntry?: () => Promise<void>
  onOwe?: () => void
}

export function startCandidateHost({
  folder,
  state,
  root = folder,
  unsaved = false,
  onFenceEntry,
  onOwe
}: CandidateHostOptions) {
  const database = () => openTestJournalHostDatabase(state)
  const versions = new EditVersions(database)
  const records = new PiCandidateCheckpointRecords(database)
  const owed: [string, string, readonly string[]][] = []
  /** The files the windows were asked about, and then told of. */
  const named: { asked: string[]; told: string[] } = { asked: [], told: [] }
  const proof: { current: (input: string) => PiCandidateVerification | null } = {
    current: (input) => ({ ref: 'check-1', status: 'passed', input, at: Date.now() })
  }
  const candidates = new PiCandidateCheckpoints({
    records,
    versions,
    workspace: async () => ({ id: 'workspace', folder, root }),
    gateway: () => ({
      collect: async ({ paths }) => {
        named.asked.push(...paths)
        return {
          texts: unsaved ? paths.map((path) => ({ clientId: 'c1', path, text: 'held' })) : [],
          silentPaths: [],
          combinedDiffPaths: [],
          release: async (_updates, writes) => {
            named.told.push(...writes.map(({ path }) => path))
          }
        }
      }
    }),
    fence: async (_session, _folder, task) => {
      await onFenceEntry?.()
      return task()
    },
    owe: (sessionId, operationId, paths) => {
      onOwe?.()
      if (paths.length > 0) {
        owed.push([sessionId, operationId, paths])
      }
    },
    proofFor: async (_sessionId, { input }) => proof.current(input),
    logger: { warn: () => undefined }
  })
  return { versions, records, candidates, owed, named, proof }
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

/** Quirky stops right after a restore of `a.txt` to candidate 1 wrote the file. */
export async function interruptCandidateRestore({
  folder,
  state
}: Pick<CandidateHostOptions, 'folder' | 'state'>): Promise<void> {
  const { candidates, versions, records } = startCandidateHost({ folder, state })
  const objectiveRevision = piCandidateObjectiveRevision()
  await candidates.record('chat', { objectiveRevision })
  await provePiEdit({ folder, versions, path: 'a.txt', before: 'a start\n', after: 'a by pi\n' })
  const held = Buffer.from('a by pi\n')
  const wrote = Buffer.from('a start\n')
  records.beginRestore(
    {
      sessionId: 'chat',
      operationId: 'cut-short',
      previewId: 'preview-x',
      candidateSeq: 1,
      workspaceId: 'workspace',
      objectiveRevision,
      folder,
      changes: [
        {
          path: 'a.txt',
          before: { sha256: sha256OfBackup(held), mode: 0o644 },
          after: { sha256: sha256OfBackup(wrote), mode: 0o644 }
        }
      ],
      files: [{ path: 'a.txt', state: 'restored' }]
    },
    new Map([[sha256OfBackup(held), held]])
  )
  await writeFile(join(folder, 'a.txt'), wrote)
  closeTestJournalHostDatabases()
}
