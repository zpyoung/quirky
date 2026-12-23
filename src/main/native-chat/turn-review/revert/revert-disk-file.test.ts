// Another program acting between the steps of a change. Only the file calls are wrapped, so a hook
// runs before each one; everything they touch is real.

import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyDiskChange,
  readRevertFile,
  type DiskChange,
  type DiskChangeResult
} from './revert-disk-file'
import type { RevertLocation } from './revert-path-guard'

type Step = (call: { op: string; from: string; to: string }) => void

const hooks = vi.hoisted(() => ({ step: null as null | Step }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const stepped =
    <Args extends unknown[], Result>(op: string, run: (...args: Args) => Promise<Result>) =>
    async (...args: Args): Promise<Result> => {
      hooks.step?.({ op, from: String(args[0]), to: String(args[1]) })
      return run(...args)
    }
  return {
    ...actual,
    chmod: stepped('chmod', actual.chmod),
    link: stepped('link', actual.link),
    lstat: stepped('lstat', actual.lstat),
    mkdir: stepped('mkdir', actual.mkdir),
    open: stepped('open', actual.open),
    realpath: stepped('realpath', actual.realpath),
    rename: stepped('rename', actual.rename),
    rm: stepped('rm', actual.rm)
  }
})

const BEFORE = 'before\n'
const AFTER = 'after\n'
const THEIRS = 'theirs\n'
const NEWER = 'newer\n'

const temps: string[] = []

afterEach(() => {
  hooks.step = null
  temps.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-revert-disk-')))
  temps.push(dir)
  return dir
}

function located(folder: string, path: string): RevertLocation {
  return { folder, path, absolute: join(folder, path) }
}

type Kind = DiskChange['kind']

function scene(kind: Kind) {
  const folder = temp()
  const file = located(folder, 'a.txt')
  if (kind !== 'create') {
    writeFileSync(file.absolute, BEFORE, { mode: 0o644 })
  }
  const change: DiskChange =
    kind === 'replace'
      ? { kind, file, before: Buffer.from(BEFORE), after: Buffer.from(AFTER) }
      : kind === 'remove'
        ? { kind, file, before: Buffer.from(BEFORE), mode: 0o644 }
        : { kind, file, after: Buffer.from(AFTER), mode: 0o644, exactMode: false }
  return { folder, path: file.absolute, change }
}

type Scene = ReturnType<typeof scene>

const textAt = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

const texts = (folder: string): (string | null)[] =>
  readdirSync(folder).map((name) => textAt(join(folder, name)))

function saveAtomically(path: string, text: string): void {
  writeFileSync(`${path}.save`, text)
  renameSync(`${path}.save`, path)
}

type Outcome = { result: DiskChangeResult } | { error: unknown }

const run = (change: DiskChange): Promise<Outcome> =>
  applyDiskChange(change).then(
    (result) => ({ result }),
    (error: unknown) => ({ error })
  )

/** Runs the change once per step it takes, with `act` happening just before that step. */
async function atEveryStep(
  kind: Kind,
  act: (at: Scene) => void,
  check: (at: Scene, outcome: Outcome, step: string) => void
): Promise<void> {
  for (let target = 0; ; target += 1) {
    const at = scene(kind)
    let seen = 0
    let step = ''
    hooks.step = ({ op, from }) => {
      if (seen++ === target) {
        step = `step ${target}: ${op} ${basename(from)}`
        act(at)
      }
    }
    const outcome = await run(at.change)
    hooks.step = null
    if (step === '') {
      expect(target).toBeGreaterThan(3)
      return
    }
    check(at, outcome, step)
  }
}

const KINDS = ['replace', 'remove', 'create'] as const

describe.each(KINDS)('another program acting during a %s', (kind) => {
  it.each([
    ['saves atomically', (path: string) => saveAtomically(path, THEIRS)],
    ['writes in place', (path: string) => writeFileSync(path, THEIRS)],
    [
      'makes a new file',
      (path: string) => {
        if (textAt(path) === null) {
          writeFileSync(path, THEIRS)
        }
      }
    ]
  ])('keeps what it wrote when it %s', async (_name, write) => {
    let wrote = false
    await atEveryStep(
      kind,
      ({ path }) => {
        write(path)
        wrote = textAt(path) === THEIRS
      },
      ({ folder, path }, outcome, step) => {
        expect(outcome, step).toHaveProperty('result')
        if (wrote) {
          expect(texts(folder), step).toContain(THEIRS)
        }
        expect([BEFORE, AFTER, THEIRS, ...(kind === 'replace' ? [] : [null])], step).toContain(
          textAt(path)
        )
        expect(
          readdirSync(folder).filter((name) => name !== 'a.txt'),
          step
        ).toEqual([])
        wrote = false
      }
    )
  })

  it('leaves a whole version or nothing of its own when it deletes', async () => {
    await atEveryStep(
      kind,
      ({ path }) => rmSync(path, { force: true }),
      ({ folder, path }, outcome, step) => {
        expect(outcome, step).toHaveProperty('result')
        expect([BEFORE, AFTER, null], step).toContain(textAt(path))
        expect(
          readdirSync(folder).filter((name) => name !== 'a.txt'),
          step
        ).toEqual([])
      }
    )
  })

  it('still holds what it did, or says otherwise, when a step fails', async () => {
    await atEveryStep(
      kind,
      () => {
        throw Object.assign(new Error('disk'), { code: 'EIO' })
      },
      ({ path }, outcome, step) => {
        const held = kind === 'create' ? null : BEFORE
        const wanted = kind === 'replace' ? AFTER : kind === 'remove' ? null : AFTER
        const done = 'result' in outcome && outcome.result === 'done'
        expect(textAt(path), step).toBe(done ? wanted : held)
      }
    )
  })
})

describe('a replace that cannot be finished', () => {
  const failLink = (when: (from: string, to: string) => boolean, code: string): void => {
    hooks.step = ({ op, from, to }) => {
      if (op === 'link' && when(from, to)) {
        throw Object.assign(new Error('link'), { code })
      }
    }
  }

  it('never moves the file where nothing can be linked into place', async () => {
    const at = scene('replace')
    const inode = lstatSync(at.path).ino
    const moves: string[] = []
    failLink(() => true, 'ENOTSUP')
    const fail = hooks.step!
    hooks.step = (call) => {
      if (call.op === 'rename' && call.from === at.path) {
        moves.push(call.to)
      }
      fail(call)
    }

    await expect(applyDiskChange(at.change)).rejects.toThrow('link')

    expect(moves).toEqual([])
    expect(lstatSync(at.path).ino).toBe(inode)
    expect(readdirSync(at.folder)).toEqual(['a.txt'])
  })

  it('puts the old version back when the new one cannot be placed', async () => {
    const at = scene('replace')
    failLink((from, to) => to === at.path && !from.endsWith('-held'), 'ENOSPC')

    await expect(applyDiskChange(at.change)).rejects.toThrow('link')

    expect(textAt(at.path)).toBe(BEFORE)
    expect(readdirSync(at.folder)).toEqual(['a.txt'])
  })

  it('keeps a save it displaced beside a newer one, and names it', async () => {
    const at = scene('replace')
    let first = true
    let second = true
    hooks.step = ({ op, from, to }) => {
      if (first && op === 'rename' && from === at.path) {
        first = false
        saveAtomically(at.path, THEIRS)
      } else if (second && !first && op === 'link' && to === at.path) {
        second = false
        saveAtomically(at.path, NEWER)
      }
    }

    const result = await applyDiskChange(at.change)

    expect(textAt(at.path)).toBe(NEWER)
    expect(result).toEqual({ displaced: expect.stringContaining('.quirky-revert-') })
    expect(typeof result === 'object' && textAt(result.displaced)).toBe(THEIRS)
  })

  it('puts back a link that took the file’s place', async () => {
    const at = scene('replace')
    const other = join(temp(), 'other.txt')
    writeFileSync(other, THEIRS)
    let once = true
    hooks.step = ({ op, from }) => {
      if (once && op === 'rename' && from === at.path) {
        once = false
        rmSync(at.path)
        symlinkSync(other, at.path)
      }
    }

    const result = await applyDiskChange(at.change)

    expect(result).toBe('changed')
    expect(lstatSync(at.path).isSymbolicLink()).toBe(true)
    expect(readdirSync(at.folder)).toEqual(['a.txt'])
  })
})

describe('a private file', () => {
  it.each(['replace', 'create'] as const)(
    'is never open to more people under a temporary name during a %s',
    async (kind) => {
      const folder = temp()
      const file = located(folder, 'a.txt')
      const after = Buffer.from(AFTER)
      if (kind === 'replace') {
        writeFileSync(file.absolute, BEFORE, { mode: 0o600 })
      }
      const change: DiskChange =
        kind === 'replace'
          ? { kind, file, before: Buffer.from(BEFORE), after }
          : { kind, file, after, mode: 0o600, exactMode: true }
      const wider: string[] = []
      let looked = 0
      hooks.step = ({ op, from }) => {
        for (const name of readdirSync(folder)) {
          const mode = lstatSync(join(folder, name)).mode & 0o777
          looked += 1
          if (mode & ~0o600) {
            wider.push(`${name} ${mode.toString(8)} before ${op} ${basename(from)}`)
          }
        }
      }

      expect(await applyDiskChange(change)).toBe('done')

      expect(looked).toBeGreaterThan(0)
      expect(wider).toEqual([])
      expect(lstatSync(file.absolute).mode & 0o777).toBe(0o600)
    }
  )
})

describe('reading a file for a revert', () => {
  function nested() {
    const folder = join(temp(), 'root')
    mkdirSync(join(folder, 'src'), { recursive: true })
    writeFileSync(join(folder, 'src', 'a.txt'), BEFORE)
    const outside = temp()
    mkdirSync(join(outside, 'src'))
    writeFileSync(join(outside, 'src', 'a.txt'), THEIRS)
    const linkParent = () => {
      renameSync(join(folder, 'src'), join(folder, 'aside'))
      symlinkSync(join(outside, 'src'), join(folder, 'src'))
    }
    const restoreParent = () => {
      rmSync(join(folder, 'src'))
      renameSync(join(folder, 'aside'), join(folder, 'src'))
    }
    return { folder, outside, file: located(folder, 'src/a.txt'), linkParent, restoreParent }
  }

  it('reads nothing through a parent that became a link', async () => {
    const { file, linkParent } = nested()
    linkParent()

    expect(await readRevertFile(file)).toEqual({ kind: 'other' })
  })

  it('does not call a file missing on the other side of a link', async () => {
    const { file, outside, linkParent } = nested()
    rmSync(join(outside, 'src', 'a.txt'))
    linkParent()

    expect(await readRevertFile(file)).toEqual({ kind: 'other' })
  })

  it('reads nothing once the folder itself became a link', async () => {
    const { folder, outside, file } = nested()
    rmSync(folder, { recursive: true })
    symlinkSync(outside, folder)

    expect(await readRevertFile(file)).toEqual({ kind: 'other' })
  })

  it.each([
    ['stays', false],
    ['is gone again by the time it is checked', true]
  ])('refuses what it opened when a link swapped in before the open %s', async (_name, back) => {
    const { file, linkParent, restoreParent } = nested()
    let state: 'before' | 'linked' | 'done' = 'before'
    hooks.step = ({ op, from }) => {
      if (state === 'before' && op === 'open' && from === file.absolute) {
        linkParent()
        state = 'linked'
      } else if (state === 'linked' && back) {
        restoreParent()
        state = 'done'
      }
    }

    expect(await readRevertFile(file)).toEqual({ kind: 'other' })
  })
})
