import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createFolderSetupRunner,
  removeFolderWorkspaceSetupRunner,
  sweepAbandonedFolderSetupRunners
} from './folder-workspace-hooks'

const departedPid = 2_000_000_001
const inaccessiblePid = departedPid + 1
const ownerPid = process.pid
const signalProcess = process.kill.bind(process)
let scratch: string
let temp: string
let workspace: string

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'quirky-runner-fixture-'))
  temp = join(scratch, 'temp')
  vi.stubEnv('TMPDIR', temp)
  workspace = join(scratch, 'workspace')
  await mkdir(temp)
  await mkdir(workspace)
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (signal === 0 && (pid === departedPid || pid === inaccessiblePid)) {
      throw Object.assign(new Error('fixture process probe'), {
        code: pid === departedPid ? 'ESRCH' : 'EPERM'
      })
    }
    return signalProcess(pid, signal)
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(scratch, { recursive: true, force: true })
})

async function prepareRunner(id: string, pid = departedPid): Promise<string> {
  const original = Object.getOwnPropertyDescriptor(process, 'pid')
  if (!original) {
    throw new Error('Synthetic owner fixture requires process.pid')
  }
  Object.defineProperty(process, 'pid', { ...original, value: pid })
  try {
    const setup = await createFolderSetupRunner(workspace, { id, name: id, path: workspace }, ':')
    return setup.runnerScriptPath
  } finally {
    Object.defineProperty(process, 'pid', original)
  }
}

async function sweepAfterRecords(): Promise<void> {
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
  try {
    await sweepAbandonedFolderSetupRunners()
  } finally {
    now.mockRestore()
  }
}

describe('folder setup runner records', () => {
  it('reclaims only marked records of a departed owner, including interrupted self-cleanup', async () => {
    const abandoned = await prepareRunner('abandoned')
    const markerOnly = await prepareRunner('marker-only')
    await unlink(markerOnly)
    const unmarked = join(temp, `quirky-folder-setup-${departedPid}-Legacy`)
    await mkdir(unmarked, { mode: 0o700 })
    await writeFile(join(unmarked, 'setup.sh'), 'unrelated', { mode: 0o600 })
    const foreignContents = await prepareRunner('foreign-contents')
    const otherFile = join(dirname(foreignContents), 'user-file')
    await writeFile(otherFile, 'keep me')
    const workspaceFile = join(workspace, 'setup.sh')
    await writeFile(workspaceFile, 'user setup')

    await sweepAfterRecords()

    await expect(lstat(dirname(abandoned))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(dirname(markerOnly))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(unmarked, 'setup.sh'), 'utf8')).resolves.toBe('unrelated')
    await expect(readFile(otherFile, 'utf8')).resolves.toBe('keep me')
    await expect(lstat(foreignContents)).resolves.toBeDefined()
    await expect(readFile(workspaceFile, 'utf8')).resolves.toBe('user setup')
  })

  it('keeps current, live, paused, inaccessible and newer runner records', async () => {
    const current = await prepareRunner('current', ownerPid)
    const inaccessible = await prepareRunner('inaccessible', inaccessiblePid)
    const newer = await prepareRunner('newer')
    const cutoff = vi.spyOn(Date, 'now').mockReturnValue(Math.floor((await lstat(newer)).ctimeMs))
    try {
      await sweepAbandonedFolderSetupRunners()
      await expect(lstat(newer)).resolves.toBeDefined()
    } finally {
      cutoff.mockRestore()
    }
    const child = spawn(process.execPath, ['-'], { stdio: ['pipe', 'ignore', 'ignore'] })
    await once(child, 'spawn')
    const exited = once(child, 'exit')
    try {
      if (child.pid === undefined) {
        throw new Error('Synthetic owner did not start')
      }
      const live = await prepareRunner('live', child.pid)
      await sweepAfterRecords()
      await expect(lstat(live)).resolves.toBeDefined()
      expect(child.kill('SIGSTOP')).toBe(true)
      await sweepAfterRecords()
      await expect(lstat(live)).resolves.toBeDefined()
      await expect(lstat(current)).resolves.toBeDefined()
      await expect(lstat(inaccessible)).resolves.toBeDefined()
      await expect(lstat(dirname(newer))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      child.kill('SIGKILL')
      await exited
    }
  })

  it('keeps a symlinked candidate, a copied marker, and replaced or linked setup files', async () => {
    const replaced = await prepareRunner('replaced')
    await rename(replaced, join(scratch, 'original'))
    await writeFile(replaced, 'replacement', { mode: 0o600 })
    const linked = await prepareRunner('linked')
    await link(linked, join(workspace, 'hardlink'))
    const symlinked = await prepareRunner('linked-script')
    await unlink(symlinked)
    await symlink(replaced, symlinked)
    const moved = await prepareRunner('moved')
    const escaped = join(scratch, 'escaped')
    await rename(dirname(moved), escaped)
    await symlink(escaped, dirname(moved), 'dir')
    const copySource = await prepareRunner('copy-source')
    const copy = join(scratch, 'copy')
    await rename(dirname(copySource), copy)
    await mkdir(dirname(copySource), { mode: 0o700 })
    for (const name of await readdir(copy)) {
      await writeFile(join(dirname(copySource), name), await readFile(join(copy, name)), {
        mode: 0o600
      })
    }

    await sweepAfterRecords()

    await expect(readFile(replaced, 'utf8')).resolves.toBe('replacement')
    await expect(lstat(linked)).resolves.toMatchObject({ nlink: 2 })
    expect((await lstat(symlinked)).isSymbolicLink()).toBe(true)
    expect((await lstat(dirname(moved))).isSymbolicLink()).toBe(true)
    await expect(lstat(join(escaped, basename(moved)))).resolves.toBeDefined()
    await expect(lstat(copySource)).resolves.toBeDefined()
  })

  it('does not follow a symlink to another temporary root', async () => {
    const script = await prepareRunner('outside-root')
    const alias = join(scratch, 'alias')
    await symlink(temp, alias, 'dir')
    vi.stubEnv('TMPDIR', alias)

    await sweepAfterRecords()

    await expect(lstat(script)).resolves.toBeDefined()
  })

  it('discards a canceled runner without recursive removal of unrelated contents', async () => {
    const canceled = await prepareRunner('cancel', ownerPid)
    const touched = await prepareRunner('cancel-with-user-file', ownerPid)
    const userFile = join(dirname(touched), 'user-file')
    await writeFile(userFile, 'keep me')

    await removeFolderWorkspaceSetupRunner('cancel')
    await removeFolderWorkspaceSetupRunner('cancel-with-user-file')

    await expect(lstat(dirname(canceled))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(userFile, 'utf8')).resolves.toBe('keep me')
    await expect(lstat(touched)).resolves.toBeDefined()
  })
})
