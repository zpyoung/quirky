import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { QuirkydMigrationBlobDescriptor } from '../shared/quirkyd-migration/quirkyd-migration-blob-transfer'
import type { QuirkydMigrationManifest } from '../shared/quirkyd-migration/quirkyd-migration-manifest'
import { folderWorkspaceKey } from '../shared/workspace-scope'
import { getQuirkydMigrationReceivedBlobPath } from './persistence/migrating-quirkyd-catalog/quirkyd-migration-blob-staging'
import { commitStagedQuirkydMigrationCatalogDurably } from './runtime/quirkyd-migration-catalog-import'
import { getHistoryRoot } from './terminal-history-paths'
import { hashWorktreeId } from './terminal-history-id'
import { FOLDER_WORKSPACE } from './persistence-quirkyd-migration-catalog-fixture'
import { testState, type createStore } from './persistence-test-harness'

type Store = ReturnType<typeof createStore>
export type EncodedBlob = { descriptor: QuirkydMigrationBlobDescriptor; bytes: Buffer }

export const FOLDER_KEY = folderWorkspaceKey(FOLDER_WORKSPACE.id)
export const ZSH = ': 1700000000:0;make test\n'
export const BASH = 'git status\n'

export function rawBlob(key: string, bytes: Buffer): EncodedBlob {
  return {
    bytes,
    descriptor: {
      blobKind: 'shell-history',
      key,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      byteLength: bytes.length
    }
  }
}

export function shellHistoryHeader(
  worktreeId: string,
  options: { loginShell?: boolean } = {}
): Buffer {
  const header = { version: 1, worktreeId, ...(options.loginShell ? { loginShell: true } : {}) }
  return Buffer.from(`${JSON.stringify(header)}\n`)
}

// One blob per worktree and shell, as a sender builds them; a lone bash file is flagged `loginShell`.
export function encodedHistories(
  files: { worktreeId: string; file: string; content: string }[]
): EncodedBlob[] {
  return files.map(({ worktreeId, file, content }) => {
    const shell = file.replace('_history', '')
    const loginShell =
      shell === 'bash' &&
      !files.some((other) => other.worktreeId === worktreeId && other.file === 'zsh_history')
    return rawBlob(
      `${hashWorktreeId(worktreeId)}-${shell}`,
      Buffer.concat([shellHistoryHeader(worktreeId, { loginShell }), Buffer.from(content)])
    )
  })
}

export function stage(store: Store, input: QuirkydMigrationManifest, blobs: EncodedBlob[]): void {
  store.stageQuirkydMigrationCatalog(input)
  for (const blob of blobs) {
    store.stageQuirkydMigrationBlobChunk({
      migrationId: input.migrationId,
      manifestSha256: input.manifestSha256,
      blob: blob.descriptor,
      offset: 0,
      bytesBase64: blob.bytes.toString('base64')
    })
  }
}

export function receivedPath(input: QuirkydMigrationManifest, key: string): string {
  return getQuirkydMigrationReceivedBlobPath(
    join(testState.dir, 'quirkyd-migration-blobs'),
    input,
    {
      blobKind: 'shell-history',
      key
    }
  )
}

export function hostHistoryDirectory(worktreeId: string): string {
  return join(getHistoryRoot(), hashWorktreeId(worktreeId))
}

export function hostHistory(worktreeId: string, file: string): string | null {
  const path = join(hostHistoryDirectory(worktreeId), file)
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

/** A runtime's live-shell check on a host where no shell runs. */
export const noLiveShells = (): boolean => false

export async function commitDurably(
  store: Store,
  input: QuirkydMigrationManifest
): Promise<string> {
  const result = await commitStagedQuirkydMigrationCatalogDurably({
    store,
    manifest: input,
    worktreeHasLiveShells: noLiveShells,
    onDurableCommit: () => {}
  })
  return result.state
}
