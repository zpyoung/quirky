// The brainstorm session folder, `<workspace>/.quirky/brainstorms/<slug>/`: the record resume and
// rebind read, written only by the host process. Every write is a temp file then a rename, and a
// per-brainstorm mutex orders the writes of one brainstorm.

import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { BrainstormAnswer } from '../../../shared/agent-session-brainstorm/brainstorm-events'
import { BRAINSTORM_ITEM_ARMS } from '../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import { validateBrainstormStep } from '../../../shared/agent-session-brainstorm/brainstorm-steps'
import type {
  AgentJournalBrainstormStateItem,
  AgentJournalBrainstormStepItem
} from '../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import { isENOENT } from '../../ipc/filesystem-path-containment'

export const BRAINSTORMS_RELATIVE_DIR = join('.quirky', 'brainstorms')
const SLUG_MAX_LENGTH = 40
const STEP_ID_PATTERN = /^\d{4}$/
const GITIGNORE_ENTRY = /^\.quirky\/?$/m

/** A path param that is not a regular file the scratch dir holds, or is not readable text. */
export class BrainstormPathError extends Error {}

export type BrainstormSessionRecord = {
  v: 1
  brainstormId: string
  slug: string
  chatSessionId: string
  agent: string
  createdAt: string
  idea: string
  priorPermissionMode?: string
}

export type StoredBrainstorm = {
  dir: string
  session: BrainstormSessionRecord
}

const SessionRecord = z.looseObject({
  v: z.literal(1),
  brainstormId: z.string().min(1),
  slug: z.string().min(1),
  chatSessionId: z.string().min(1),
  agent: z.string().min(1),
  createdAt: z.string(),
  idea: z.string(),
  priorPermissionMode: z.string().optional()
})
const StateRecord = BRAINSTORM_ITEM_ARMS[1]
const StepRecord = BRAINSTORM_ITEM_ARMS[0]

/** A stored step as a typed item, or null when its step or answer no longer validates. */
function readStepItem(raw: unknown): AgentJournalBrainstormStepItem | null {
  const record = StepRecord.safeParse(raw)
  if (!record.success) {
    return null
  }
  const checked = validateBrainstormStep(record.data.step)
  const answer =
    record.data.answer === undefined ? undefined : BrainstormAnswer.safeParse(record.data.answer)
  if (!checked.ok || (answer !== undefined && !answer.success)) {
    return null
  }
  return {
    kind: 'brainstorm-step',
    brainstormId: record.data.brainstormId,
    stepId: record.data.stepId,
    step: checked.step,
    state: record.data.state,
    ...(answer?.success ? { answer: answer.data } : {}),
    ...(record.data.answeredAt === undefined ? {} : { answeredAt: record.data.answeredAt })
  }
}

/** The idea alone, lowercased, runs of anything but `[a-z0-9]` as one `-`, cut to 40 characters. */
export function brainstormSlugFromIdea(idea: string): string {
  const slug = idea
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/-+$/, '')
  return slug === '' ? 'brainstorm' : slug
}

export function brainstormStepFileName(stepId: string, kind: string): string {
  return `${stepId}-${kind}.json`
}

function assertStepId(stepId: string): void {
  if (!STEP_ID_PATTERN.test(stepId)) {
    throw new BrainstormPathError(`Invalid step id ${stepId}`)
  }
}

/** Nothing is there: the path is absent, or one of its parents is a file. */
function isMissingPath(error: unknown): boolean {
  return isENOENT(error) || (error instanceof Error && 'code' in error && error.code === 'ENOTDIR')
}

async function writeFileAtomic(path: string, content: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, content, 'utf8')
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (isMissingPath(error) || error instanceof SyntaxError) {
      return null
    }
    throw error
  }
}

/** Keeps `.quirky` out of a repository's commits, as the issue-command override does. */
async function ensureQuirkyDirIgnored(workspacePath: string): Promise<void> {
  const gitignorePath = join(workspacePath, '.gitignore')
  try {
    const current = await readFile(gitignorePath, 'utf8').catch((error: unknown) => {
      if (isENOENT(error)) {
        return null
      }
      throw error
    })
    if (current === null) {
      await writeFile(gitignorePath, '.quirky\n', 'utf8')
    } else if (!GITIGNORE_ENTRY.test(current)) {
      await writeFile(gitignorePath, `${current}${current.endsWith('\n') ? '' : '\n'}.quirky\n`)
    }
  } catch {
    // an unwritable .gitignore must not stop a brainstorm; the folder stays untracked by name only
  }
}

function insideDirectory(directory: string, candidate: string): boolean {
  const path = relative(directory, candidate)
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

async function refuseSymlinkComponents(directory: string, candidate: string): Promise<void> {
  const parts = relative(directory, candidate).split(sep)
  let current = directory
  for (const part of parts) {
    current = join(current, part)
    const stats = await lstat(current).catch((error: unknown) => {
      if (isENOENT(error)) {
        throw new BrainstormPathError('No such file in the scratch folder')
      }
      throw error
    })
    if (stats.isSymbolicLink()) {
      throw new BrainstormPathError('A symlink cannot be read from the scratch folder')
    }
  }
}

/**
 * Text of one regular file the agent wrote inside `scratchDir`. Refuses a path outside it, any
 * symlink on the way, a file over `maxBytes` and anything that is not UTF-8 text.
 */
export async function readBrainstormScratchText(
  scratchDir: string,
  file: string,
  maxBytes: number
): Promise<string> {
  const directories = [resolve(scratchDir)]
  const canonical = await realpath(scratchDir).catch(() => null)
  if (canonical !== null && canonical !== directories[0]) {
    directories.push(canonical)
  }
  const candidate = resolve(directories[0] ?? scratchDir, file)
  const directory = directories.find((each) => insideDirectory(each, candidate))
  if (directory === undefined) {
    throw new BrainstormPathError('The file is outside the scratch folder')
  }
  await refuseSymlinkComponents(directory, candidate)
  const handle = await open(candidate, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(
    (error: unknown) => {
      if (isENOENT(error)) {
        throw new BrainstormPathError('No such file in the scratch folder')
      }
      throw new BrainstormPathError('The file cannot be opened')
    }
  )
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) {
      throw new BrainstormPathError('The path is not a regular file')
    }
    if (stats.size > maxBytes) {
      throw new BrainstormPathError(`The file is larger than ${maxBytes} bytes`)
    }
    const buffer = await handle.readFile()
    if (buffer.includes(0)) {
      throw new BrainstormPathError('The file is not text')
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch (error) {
    if (error instanceof BrainstormPathError) {
      throw error
    }
    throw new BrainstormPathError('The file is not readable UTF-8 text')
  } finally {
    await handle.close()
  }
}

export type NewBrainstormSession = Omit<BrainstormSessionRecord, 'v' | 'slug'>

export class BrainstormSessionStore {
  private readonly locks = new Map<string, Promise<unknown>>()

  /** Runs `task` after every earlier task for this brainstorm, whether or not it failed. */
  withLock<T>(brainstormId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(brainstormId) ?? Promise.resolve()
    const run = previous.then(task, task)
    const tail = run.then(
      () => undefined,
      () => undefined
    )
    this.locks.set(brainstormId, tail)
    void tail.then(() => {
      if (this.locks.get(brainstormId) === tail) {
        this.locks.delete(brainstormId)
      }
    })
    return run
  }

  /** Makes the folder named from the idea, taking `-2`, `-3` on a collision. */
  async createSession(
    workspacePath: string,
    workspaceKind: 'git' | 'folder',
    session: NewBrainstormSession
  ): Promise<StoredBrainstorm> {
    const root = join(workspacePath, BRAINSTORMS_RELATIVE_DIR)
    await mkdir(root, { recursive: true })
    if (workspaceKind === 'git') {
      await ensureQuirkyDirIgnored(workspacePath)
    }
    const base = brainstormSlugFromIdea(session.idea)
    for (let attempt = 1; ; attempt += 1) {
      const slug = attempt === 1 ? base : `${base}-${attempt}`
      const dir = join(root, slug)
      try {
        await mkdir(dir)
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
          continue
        }
        throw error
      }
      await Promise.all(['steps', 'drafts', 'mocks'].map((name) => mkdir(join(dir, name))))
      const record: BrainstormSessionRecord = { v: 1, slug, ...session }
      await this.writeSession(dir, record)
      return { dir, session: record }
    }
  }

  writeSession(dir: string, session: BrainstormSessionRecord): Promise<void> {
    return writeFileAtomic(join(dir, 'session.json'), JSON.stringify(session, null, 2))
  }

  /** Every brainstorm folder of a workspace whose record this build can read. */
  async listSessions(workspacePath: string): Promise<StoredBrainstorm[]> {
    const root = join(workspacePath, BRAINSTORMS_RELATIVE_DIR)
    const names = await readdir(root).catch((error: unknown) => {
      if (isMissingPath(error)) {
        return []
      }
      throw error
    })
    const found = await Promise.all(
      names.map(async (name): Promise<StoredBrainstorm | null> => {
        const dir = join(root, name)
        const parsed = SessionRecord.safeParse(await readJson(join(dir, 'session.json')))
        return parsed.success ? { dir, session: { ...parsed.data, v: 1 } } : null
      })
    )
    return found.filter((each) => each !== null)
  }

  writeState(dir: string, state: AgentJournalBrainstormStateItem): Promise<void> {
    return writeFileAtomic(join(dir, 'state.json'), JSON.stringify(state, null, 2))
  }

  async readState(dir: string): Promise<AgentJournalBrainstormStateItem | null> {
    const parsed = StateRecord.safeParse(await readJson(join(dir, 'state.json')))
    return parsed.success ? parsed.data : null
  }

  async writeStep(dir: string, step: AgentJournalBrainstormStepItem): Promise<void> {
    assertStepId(step.stepId)
    const name = brainstormStepFileName(step.stepId, step.step.kind)
    await writeFileAtomic(join(dir, 'steps', name), JSON.stringify(step, null, 2))
  }

  /** Every step, oldest first. A file this build cannot read is skipped, not fatal. */
  async listSteps(dir: string): Promise<AgentJournalBrainstormStepItem[]> {
    const names = await readdir(join(dir, 'steps')).catch((error: unknown) => {
      if (isMissingPath(error)) {
        return []
      }
      throw error
    })
    const steps = await Promise.all(
      names
        .filter((name) => name.endsWith('.json'))
        .sort()
        .map(async (name) => readStepItem(await readJson(join(dir, 'steps', name))))
    )
    return steps.filter((each) => each !== null)
  }

  async writeDraft(dir: string, stepId: string, draft: unknown): Promise<void> {
    assertStepId(stepId)
    await writeFileAtomic(join(dir, 'drafts', `${stepId}.json`), JSON.stringify(draft ?? null))
  }

  /** The saved draft, or null when the owner saved none. */
  async readDraft(dir: string, stepId: string): Promise<unknown> {
    assertStepId(stepId)
    return readJson(join(dir, 'drafts', `${stepId}.json`))
  }

  async writeMock(
    dir: string,
    version: number,
    mock: { html: string; screens: unknown; changed?: unknown }
  ): Promise<void> {
    await writeFileAtomic(join(dir, 'mocks', `v${version}.html`), mock.html)
    if (mock.changed !== undefined) {
      await writeFileAtomic(
        join(dir, 'mocks', `v${version}.changed.json`),
        JSON.stringify(mock.changed)
      )
    }
    // the inventory goes last: a mock without one is not registered
    await writeFileAtomic(
      join(dir, 'mocks', `v${version}.screens.json`),
      JSON.stringify(mock.screens)
    )
  }

  async readMock(dir: string, version: number): Promise<{ html: string; screens: unknown } | null> {
    const html = await readFile(join(dir, 'mocks', `v${version}.html`), 'utf8').catch(
      (error: unknown) => {
        if (isMissingPath(error)) {
          return null
        }
        throw error
      }
    )
    if (html === null) {
      return null
    }
    return { html, screens: await readJson(join(dir, 'mocks', `v${version}.screens.json`)) }
  }

  async writeSpec(dir: string, markdown: string): Promise<string> {
    const path = join(dir, 'logic.md')
    await writeFileAtomic(path, markdown)
    return path
  }

  async readSpec(dir: string): Promise<{ markdown: string; path: string } | null> {
    const path = join(dir, 'logic.md')
    try {
      return { markdown: await readFile(path, 'utf8'), path }
    } catch (error) {
      if (isMissingPath(error)) {
        return null
      }
      throw error
    }
  }
}
