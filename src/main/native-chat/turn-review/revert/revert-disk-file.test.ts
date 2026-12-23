// Another program acting between the steps of a change. Only the file calls are wrapped, so a hook
// runs before each one; everything they touch is real.

import { execFileSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync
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
import type * as DurableWrite from '../../../durable-file-write'

type Step = (call: { op: string; from: string; to: string }) => void

const hooks = vi.hoisted(() => ({ step: null as null | Step }))

// durability is not under test, and a flush per run makes the stepped runs crawl
vi.mock('../../../durable-file-write', async (importOriginal) => ({
  ...(await importOriginal<typeof DurableWrite>()),
  syncDirectoryDurablySync: () => {}
}))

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
    open: stepped('open', async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args)
      handle.sync = async () => {}
      return handle
    }),
    readlink: stepped('readlink', actual.readlink),
    realpath: stepped('realpath', actual.realpath),
    rename: stepped('rename', actual.rename),
    rm: stepped('rm', actual.rm),
    symlink: stepped('symlink', actual.symlink)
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
    expect(result).toEqual({ displaced: [expect.stringContaining('.quirky-revert-')] })
    expect(typeof result === 'object' && result.displaced.map(textAt)).toEqual([THEIRS])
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

/** The names the result says were kept beside the file. */
const keptNames = (outcome: Outcome): string[] =>
  'result' in outcome && typeof outcome.result === 'object'
    ? outcome.result.displaced.map((held) => basename(held)).sort()
    : []

const enospc = () => Object.assign(new Error('full'), { code: 'ENOSPC' })

type Meddling = {
  /** The step before which a program writes through the descriptor it opened beforehand. */
  writeAt?: number
  /** The step before which another program saves a new file over the path. */
  saveAt?: number
  /** Whether every link onto the path is refused, as on a full disk. */
  fullDisk?: boolean
}

async function meddled(kind: 'replace' | 'remove', { writeAt, saveAt, fullDisk }: Meddling) {
  const at = scene(kind)
  const descriptor = openSync(at.path, 'r+')
  let steps = 0
  let wrote = false
  let saved = false
  let beyondKeeping = false
  const trace: string[] = []
  hooks.step = ({ op, from, to }) => {
    const step = steps++
    if (step === writeAt) {
      ftruncateSync(descriptor, 0)
      writeSync(descriptor, THEIRS, 0)
      wrote = true
      const { nlink } = fstatSync(descriptor)
      // past the last check: already deleted, or the delete is the very next thing
      beyondKeeping = nlink === 0 || (nlink === 1 && op === 'rm' && from.endsWith('-held'))
      trace.push(`write before ${step}: ${op} ${basename(from)}`)
    }
    if (step === saveAt) {
      // saving over the file that was written through is that program's own overwrite
      if (wrote && existsSync(at.path) && lstatSync(at.path).ino === fstatSync(descriptor).ino) {
        beyondKeeping = true
      }
      saveAtomically(at.path, NEWER)
      saved = true
      trace.push(`save before ${step}: ${op} ${basename(from)}`)
    }
    if (fullDisk && op === 'link' && to === at.path) {
      throw enospc()
    }
  }
  const outcome = await run(at.change)
  hooks.step = null
  closeSync(descriptor)
  return { at, outcome, steps, wrote: wrote && !beyondKeeping, saved, label: trace.join(', ') }
}

function expectNothingLost(trial: Awaited<ReturnType<typeof meddled>>): void {
  const { at, outcome, wrote, saved, label } = trial
  if (wrote) {
    expect(texts(at.folder), label).toContain(THEIRS)
  }
  if (saved) {
    expect(texts(at.folder), label).toContain(NEWER)
  }
  expect(keptNames(outcome), label).toEqual(
    readdirSync(at.folder)
      .filter((name) => name !== 'a.txt')
      .sort()
  )
}

const STEPPED = { timeout: 120_000 }

describe.each(['replace', 'remove'] as const)(
  'a program holding the file open over a %s',
  (kind) => {
    it('gets what it wrote back at the path', STEPPED, async () => {
      for (let writeAt = 0; ; writeAt += 1) {
        const trial = await meddled(kind, { writeAt })
        if (trial.steps <= writeAt) {
          expect(writeAt).toBeGreaterThan(3)
          return
        }
        expectNothingLost(trial)
        if (trial.wrote) {
          expect(textAt(trial.at.path), trial.label).toBe(THEIRS)
        }
      }
    })

    it.each([
      ['', false],
      [' on a full disk', true]
    ])('loses neither that nor a new save%s', STEPPED, async (_name, fullDisk) => {
      for (let writeAt = 0; ; writeAt += 1) {
        for (let saveAt = 0; ; saveAt += 1) {
          const trial = await meddled(kind, { writeAt, saveAt, fullDisk })
          if (trial.steps <= saveAt) {
            break
          }
          expectNothingLost(trial)
        }
        if ((await meddled(kind, { writeAt, fullDisk })).steps <= writeAt) {
          return
        }
      }
    })

    it('loses no new save on a full disk', STEPPED, async () => {
      for (let saveAt = 0; ; saveAt += 1) {
        const trial = await meddled(kind, { saveAt, fullDisk: true })
        if (trial.steps <= saveAt) {
          return
        }
        expectNothingLost(trial)
      }
    })
  }
)

describe('a program writing to the new file while the old one is handed back', () => {
  it('has that copy kept and named too', async () => {
    const at = scene('replace')
    const old = openSync(at.path, 'r+')
    let fresh: number | null = null
    let placed = false
    hooks.step = ({ op, from, to }) => {
      if (op === 'link' && to === at.path && !from.endsWith('-held')) {
        placed = true
      } else if (op === 'link' && from.endsWith('-held') && fresh !== null) {
        // ours has been moved aside and judged; this lands before it is deleted
        writeSync(fresh, NEWER, 0)
      } else if (placed && fresh === null) {
        ftruncateSync(old, 0)
        writeSync(old, THEIRS, 0)
        fresh = openSync(at.path, 'r+')
      }
    }

    const outcome = await run(at.change)
    hooks.step = null
    closeSync(old)
    closeSync(fresh!)

    expect(textAt(at.path)).toBe(THEIRS)
    expect(outcome).toEqual({ result: { displaced: [expect.stringContaining('-ours')] } })
    expect(keptNames(outcome).map((name) => textAt(join(at.folder, name)))).toEqual([NEWER])
    expect(readdirSync(at.folder).sort()).toEqual(['a.txt', ...keptNames(outcome)].sort())
  })
})

describe('putting back what was moved off the path', () => {
  /** Runs a change in which something else takes the file's place just as it is moved aside. */
  async function takenOver(
    kind: 'replace' | 'remove',
    swap: (path: string) => void,
    atPutBack: (path: string) => void = () => {}
  ) {
    const at = scene(kind)
    let swapped = false
    hooks.step = ({ op, from, to }) => {
      if (!swapped && op === 'rename' && from === at.path) {
        swapped = true
        swap(at.path)
      } else if (swapped && ['link', 'rename', 'symlink'].includes(op) && to === at.path) {
        atPutBack(at.path)
      }
    }
    const outcome = await run(at.change)
    hooks.step = null
    return { ...at, outcome }
  }

  const DISPLACED = { result: { displaced: [expect.stringContaining('.quirky-revert-')] } }

  const keptPath = (folder: string, outcome: Outcome): string =>
    join(folder, keptNames(outcome)[0] ?? 'nothing-kept')

  it.each(['replace', 'remove'] as const)(
    'keeps a save held where it cannot be linked back during a %s',
    async (kind) => {
      const at = await takenOver(
        kind,
        (path) => saveAtomically(path, THEIRS),
        () => {
          throw enospc()
        }
      )

      expect(at.outcome).toEqual(DISPLACED)
      expect(existsSync(at.path)).toBe(false)
      expect(textAt(keptPath(at.folder, at.outcome))).toBe(THEIRS)
    }
  )

  it('never puts a link back over a new save', async () => {
    const other = join(temp(), 'other.txt')
    writeFileSync(other, THEIRS)

    const at = await takenOver(
      'replace',
      (path) => {
        rmSync(path)
        symlinkSync(other, path)
      },
      (path) => saveAtomically(path, NEWER)
    )

    expect(textAt(at.path)).toBe(NEWER)
    expect(at.outcome).toEqual(DISPLACED)
    expect(lstatSync(keptPath(at.folder, at.outcome)).isSymbolicLink()).toBe(true)
  })

  it('leaves held what is neither a file, a link nor a folder', async () => {
    const at = await takenOver('replace', (path) => {
      rmSync(path)
      execFileSync('mkfifo', [path])
    })

    expect(at.outcome).toEqual(DISPLACED)
    expect(existsSync(at.path)).toBe(false)
    expect(lstatSync(keptPath(at.folder, at.outcome)).isFIFO()).toBe(true)
  })

  const folderWithSomething = (path: string, name: string) => {
    rmSync(path, { force: true })
    mkdirSync(path)
    writeFileSync(join(path, name), THEIRS)
  }

  it('returns a folder to a path that is free', async () => {
    const at = await takenOver('replace', (path) => folderWithSomething(path, 'inside'))

    expect(at.outcome).toEqual({ result: 'changed' })
    expect(readdirSync(at.path)).toEqual(['inside'])
    expect(readdirSync(at.folder)).toEqual(['a.txt'])
  })

  it.each([
    ['a file', (path: string) => writeFileSync(path, NEWER)],
    ['a folder with something in it', (path: string) => folderWithSomething(path, 'newer')]
  ])('cannot put a folder over %s', async (_name, take) => {
    const at = await takenOver('replace', (path) => folderWithSomething(path, 'inside'), take)

    expect(at.outcome).toEqual(DISPLACED)
    expect(readdirSync(keptPath(at.folder, at.outcome))).toEqual(['inside'])
    expect(existsSync(at.path)).toBe(true)
    expect(existsSync(join(at.path, 'inside'))).toBe(false)
  })
})

describe('a folder swapped for a link during a change', () => {
  const mutates = (op: string, to: string): boolean =>
    ['chmod', 'link', 'mkdir', 'rename', 'symlink'].includes(op) || (op === 'open' && to === 'w')

  it.each(KINDS)('puts nothing more through it during a %s', STEPPED, async (kind) => {
    const inside = kind === 'create' ? 'sub/deep/a.txt' : 'a.txt'
    for (let target = 0; ; target += 1) {
      const folder = temp()
      const outside = temp()
      const dir = join(folder, 'dir')
      mkdirSync(dir)
      const file = located(folder, `dir/${inside}`)
      if (kind !== 'create') {
        writeFileSync(file.absolute, BEFORE)
        writeFileSync(join(outside, 'a.txt'), BEFORE)
      }
      const change: DiskChange =
        kind === 'replace'
          ? { kind, file, before: Buffer.from(BEFORE), after: Buffer.from(AFTER) }
          : kind === 'remove'
            ? { kind, file, before: Buffer.from(BEFORE), mode: 0o644 }
            : { kind, file, after: Buffer.from(AFTER), mode: 0o644, exactMode: true }
      let seen = 0
      let swapped = ''
      // the one step a check guards can still go through when the swap lands after the check has
      // looked at the folder
      let looked = false
      let instant = false
      let allowed = 0
      const late: string[] = []
      hooks.step = ({ op, from, to }) => {
        if (seen++ === target) {
          renameSync(dir, join(folder, 'aside'))
          symlinkSync(outside, dir)
          swapped = `step ${target}: ${op} ${basename(from)}`
          const midCheck = looked && op === 'lstat'
          instant = midCheck || mutates(op, to)
          allowed = midCheck ? 1 : 0
        } else if (swapped && mutates(op, to)) {
          late.push(`${op} ${basename(from)}`)
        }
        looked = op === 'lstat' && (from === dir || (looked && from.startsWith(`${dir}/`)))
      }
      const outcome = await run(change)
      hooks.step = null
      if (!swapped) {
        expect(target).toBeGreaterThan(3)
        return
      }
      expect(late.slice(allowed), swapped).toEqual([])
      if (instant) {
        continue
      }
      expect(readdirSync(outside), swapped).toEqual(kind === 'create' ? [] : ['a.txt'])
      if (kind !== 'create') {
        expect(textAt(join(outside, 'a.txt')), swapped).toBe(BEFORE)
      }
      if ('result' in outcome && outcome.result === 'done') {
        expect(textAt(join(folder, 'aside', inside)), swapped).toBe(
          kind === 'remove' ? null : AFTER
        )
      }
    }
  })

  it('builds no folders inside a link that took a missing folder’s name', async () => {
    const folder = temp()
    const outside = temp()
    const file = located(folder, 'sub/deep/a.txt')
    let linked = false
    hooks.step = ({ op }) => {
      if (!linked && op === 'mkdir') {
        linked = true
        symlinkSync(outside, join(folder, 'sub'))
      }
    }

    const result = await applyDiskChange({
      kind: 'create',
      file,
      after: Buffer.from(AFTER),
      mode: 0o644,
      exactMode: false
    })

    expect(result).toBe('changed')
    expect(readdirSync(outside)).toEqual([])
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
