import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAppEnvironment } from '../../shared/app-environment'
import { getWatcherProcessEntryPath } from '../ipc/parcel-watcher-entry-path'
import {
  AI_VAULT_SERVICE_ENTRY_FILENAME,
  getAiVaultServiceEntryPath
} from '../ai-vault/session-scanner-service-entry-path'
import {
  FOREIGN_SQLITE_READER_ENTRY_FILENAME,
  resolveForeignSqliteReaderEntryPath
} from '../foreign-sqlite-readers/foreign-sqlite-reader-entry-path'
import { currentWorkerEntryLayout } from '../worker-thread-entry-path'
import { installQuirkydHostAdapters } from './quirkyd-host-adapters'

/**
 * The composition, not the pieces: quirkyd's real host adapters against the real resolver
 * and a real deployment layout on disk. Both halves of this passed their own unit tests
 * while the running server forked a path that has never existed in an quirkyd deployment.
 */
describe('quirkyd forked-child paths', () => {
  let deployRoot: string
  let originalArgv: string[]

  beforeEach(() => {
    deployRoot = mkdtempSync(join(tmpdir(), 'quirkyd-deploy-'))
    // The layout build-quirkyd.mjs emits: the bundle and its children side by side.
    writeFileSync(join(deployRoot, 'quirkyd.js'), '')
    writeFileSync(join(deployRoot, 'parcel-watcher-process-entry.js'), '')
    writeFileSync(join(deployRoot, FOREIGN_SQLITE_READER_ENTRY_FILENAME), '')
    writeFileSync(join(deployRoot, AI_VAULT_SERVICE_ENTRY_FILENAME), '')
    originalArgv = process.argv
    process.argv = [process.execPath, join(deployRoot, 'quirkyd.js')]
    installQuirkydHostAdapters()
  })

  afterEach(() => {
    process.argv = originalArgv
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    rmSync(deployRoot, { recursive: true, force: true })
  })

  it('forks the watcher child shipped beside quirkyd.js', () => {
    expect(getWatcherProcessEntryPath()).toBe(join(deployRoot, 'parcel-watcher-process-entry.js'))
  })

  it('forks the session scanner child shipped beside quirkyd.js', () => {
    // quirkyd reports isPackaged with no asar, which used to send this lookup to out/main.
    expect(getAiVaultServiceEntryPath()).toBe(join(deployRoot, AI_VAULT_SERVICE_ENTRY_FILENAME))
  })

  it('starts the foreign SQLite reader worker shipped beside quirkyd.js', () => {
    // quirkyd.js is one bundle, so its __dirname is the deploy root.
    expect(resolveForeignSqliteReaderEntryPath(currentWorkerEntryLayout(deployRoot))).toBe(
      join(deployRoot, FOREIGN_SQLITE_READER_ENTRY_FILENAME)
    )
  })

  it.skipIf(process.platform === 'win32')(
    'resolves flat children from the real compiled executable, not the virtual entry or symlink',
    () => {
      const executable = join(deployRoot, 'quirkyd')
      const launcher = join(deployRoot, 'bin', 'quirkyd')
      writeFileSync(executable, '')
      mkdirSync(join(deployRoot, 'bin'))
      writeFileSync(join(deployRoot, '.version'), '2026.1208.0+aaaaaaaaaaaa\n')
      symlinkSync(executable, launcher)
      vi.spyOn(process, 'versions', 'get').mockReturnValue({ ...process.versions, bun: '1.3.0' })
      vi.spyOn(process, 'execPath', 'get').mockReturnValue(launcher)
      process.argv = [launcher, '/$bunfs/root/quirkyd-server.js']
      vi.stubEnv('QUIRKY_VERSION', undefined)
      installQuirkydHostAdapters()

      const slot = realpathSync(deployRoot)
      expect(getAppEnvironment().getAppPath()).toBe(slot)
      expect(getAppEnvironment().getVersion()).toBe('2026.1208.0+aaaaaaaaaaaa')
      expect(getAiVaultServiceEntryPath()).toBe(join(slot, AI_VAULT_SERVICE_ENTRY_FILENAME))
      expect(resolveForeignSqliteReaderEntryPath(currentWorkerEntryLayout('/$bunfs/root'))).toBe(
        join(slot, FOREIGN_SQLITE_READER_ENTRY_FILENAME)
      )
    }
  )

  it('ignores a decoy child under the working directory', () => {
    // A cwd-derived app root finds the real child only when the operator happens to
    // launch from the install directory, which a supervisor never does — and here it
    // would find someone else's build instead.
    const elsewhere = mkdtempSync(join(tmpdir(), 'quirkyd-cwd-'))
    mkdirSync(join(elsewhere, 'out', 'main'), { recursive: true })
    writeFileSync(join(elsewhere, 'out', 'main', 'parcel-watcher-process-entry.js'), '')
    writeFileSync(join(elsewhere, 'parcel-watcher-process-entry.js'), '')
    const originalCwd = process.cwd()
    process.chdir(elsewhere)
    try {
      expect(getWatcherProcessEntryPath()).toBe(join(deployRoot, 'parcel-watcher-process-entry.js'))
    } finally {
      process.chdir(originalCwd)
      rmSync(elsewhere, { recursive: true, force: true })
    }
  })

  it('reports the install root and the Node binary, not the data directory', () => {
    const environment = getAppEnvironment()
    expect(environment.getAppPath()).toBe(deployRoot)
    expect(environment.getPath('exe')).toBe(process.execPath)
    expect(environment.getPath('exe')).not.toBe(environment.getPath('userData'))
  })
})
