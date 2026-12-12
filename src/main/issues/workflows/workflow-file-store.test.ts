import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { serializeWorkflow } from '../../../shared/issues/workflows/workflow-yaml'
import { HUMAN, QUIRKY_KEY } from '../issues-fixtures'
import { sha256 } from './workflow-engine-context'
import { hotBugs, workflowHarness, type WorkflowHarness } from './workflow-engine-fixtures'
import type { WorkflowFileStore } from './workflow-file-store'
import { humanReviewerFrom } from './workflow-human-reviewer'
import { projectKeyOfDirectory } from './workflow-project-directories'

const PROJECT_DIRECTORY = 'project-p-quirky'

let root: string
let h: WorkflowHarness
let files: WorkflowFileStore

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'workflow-files-'))
  h = workflowHarness()
  files = h.engine.createFileStore(() => root)
})

afterEach(async () => {
  await files.whenIdle()
  files.stop()
  await rm(root, { recursive: true, force: true })
})

const fileFor = (slug: string, directory = PROJECT_DIRECTORY): string =>
  join(root, directory, `${slug}.yaml`)

function edited(name: string): string {
  return serializeWorkflow(hotBugs({ name }))
}

function revisionCount(uid: string): number {
  const row = h.store
    .connection()
    .prepare('SELECT COUNT(*) AS total FROM workflow_revisions WHERE workflow_uid = ?')
    .get(uid)
  return Number(row?.total)
}

function materializedHash(uid: string): string | null {
  const row = h.store
    .connection()
    .prepare('SELECT materialized_hash FROM workflows WHERE uid = ?')
    .get(uid)
  return typeof row?.materialized_hash === 'string' ? row.materialized_hash : null
}

async function savedAndWritten(options: { enable: boolean }): Promise<string> {
  const uid = h.saveWorkflow(hotBugs(), options)
  await files.whenIdle()
  return uid
}

describe('workflow files', () => {
  it('writes a saved workflow to its project directory and records what it wrote', async () => {
    const uid = await savedAndWritten({ enable: false })

    const text = await readFile(fileFor('hot-bugs'), 'utf8')
    expect(text).toBe(h.engine.revisions.liveYaml(uid))
    expect(materializedHash(uid)).toBe(sha256(text))
  })

  it('does not take its own write for an outside edit', async () => {
    const uid = await savedAndWritten({ enable: true })

    await files.scan(QUIRKY_KEY)

    expect(revisionCount(uid)).toBe(1)
    expect(h.engine.revisions.detail(uid).proposed).toBeNull()
  })

  it('turns a valid outside edit to an enabled workflow into a proposal', async () => {
    const uid = await savedAndWritten({ enable: true })
    const live = h.engine.revisions.liveYaml(uid)

    await writeFile(fileFor('hot-bugs'), edited('Hotter bugs'))
    await files.scan(QUIRKY_KEY)

    const detail = h.engine.revisions.detail(uid)
    expect(detail.proposed).toMatchObject({ rev: 2, author: { kind: 'unknown-agent' } })
    expect(detail.proposed?.yaml).toBe(edited('Hotter bugs'))
    expect(detail.yaml).toBe(live)
    expect(detail.fileState).toBe('ok')
  })

  it('lets a valid outside edit to a disabled workflow go live', async () => {
    const uid = await savedAndWritten({ enable: false })

    await writeFile(fileFor('hot-bugs'), edited('Hotter bugs'))
    await files.scan(QUIRKY_KEY)
    await files.whenIdle()

    const detail = h.engine.revisions.detail(uid)
    expect(detail.liveRev).toBe(2)
    expect(detail.name).toBe('Hotter bugs')
    expect(detail.proposed).toBeNull()
    expect(await readFile(fileFor('hot-bugs'), 'utf8')).toBe(edited('Hotter bugs'))
  })

  it('ignores an outside edit that matches the open proposal', async () => {
    const uid = await savedAndWritten({ enable: true })
    await writeFile(fileFor('hot-bugs'), edited('Hotter bugs'))
    await files.scan(QUIRKY_KEY)

    await files.scan(QUIRKY_KEY)

    expect(revisionCount(uid)).toBe(2)
  })

  it('keeps the last valid revision running when the file stops validating, and Restore brings it back', async () => {
    const uid = await savedAndWritten({ enable: true })
    const live = h.engine.revisions.liveYaml(uid)

    await writeFile(fileFor('hot-bugs'), 'name: [unclosed')
    await files.scan(QUIRKY_KEY)

    const broken = h.engine.revisions.detail(uid)
    expect(broken.fileState).toBe('invalid')
    expect(broken.problems.length).toBeGreaterThan(0)
    expect(broken.yaml).toBe(live)
    expect(broken.enabled).toBe(true)
    expect(revisionCount(uid)).toBe(1)

    await files.restore(uid)

    const restored = h.engine.revisions.detail(uid)
    expect(restored.fileState).toBe('ok')
    expect(restored.problems).toEqual([])
    expect(await readFile(fileFor('hot-bugs'), 'utf8')).toBe(live)
  })

  it('rejects Restore and keeps the file problem when the file cannot be written', async () => {
    const uid = await savedAndWritten({ enable: true })
    const live = h.engine.revisions.liveYaml(uid)
    await writeFile(fileFor('hot-bugs'), 'name: [unclosed')
    await files.scan(QUIRKY_KEY)
    await rm(fileFor('hot-bugs'))
    await mkdir(fileFor('hot-bugs'))

    await expect(files.restore(uid)).rejects.toThrow()

    const stuck = h.engine.revisions.detail(uid)
    expect(stuck.fileState).toBe('invalid')
    expect(stuck.problems.length).toBeGreaterThan(0)

    await rm(fileFor('hot-bugs'), { recursive: true })
    await files.restore(uid)
    expect(h.engine.revisions.detail(uid).fileState).toBe('ok')
    expect(await readFile(fileFor('hot-bugs'), 'utf8')).toBe(live)
  })

  it('rejects Restore for a workflow that has no live revision', async () => {
    await expect(files.restore('no-such-workflow')).rejects.toMatchObject({ code: 'not_found' })
  })

  it('follows a project directory that was deleted and recreated', async () => {
    await savedAndWritten({ enable: false })
    await files.watch()
    const directory = join(root, PROJECT_DIRECTORY)
    // the old directory outlives mkdir so the new one cannot reuse its inode
    await rename(directory, `${directory}-replaced`)
    await mkdir(directory)
    await rm(`${directory}-replaced`, { recursive: true })
    await writeFile(
      fileFor('also-bugs'),
      serializeWorkflow(hotBugs({ id: 'also-bugs', name: 'Also bugs' }))
    )

    await files.rearm()

    expect(
      h.store.connection().prepare('SELECT uid FROM workflows WHERE slug = ?').get('also-bugs')
    ).toBeDefined()
  })

  it('creates no proposal when the live text is restored under a newer proposal', async () => {
    const uid = await savedAndWritten({ enable: true })
    await writeFile(fileFor('hot-bugs'), edited('Hotter bugs'))
    await files.scan(QUIRKY_KEY)

    await files.restore(uid)
    await files.scan(QUIRKY_KEY)

    expect(revisionCount(uid)).toBe(2)
    expect(h.engine.revisions.detail(uid).proposed).toMatchObject({ rev: 2 })
    expect(await readFile(fileFor('hot-bugs'), 'utf8')).toBe(h.engine.revisions.liveYaml(uid))
  })

  it('creates no proposal when the live text is restored under a newer rejected revision', async () => {
    const uid = await savedAndWritten({ enable: true })
    await writeFile(fileFor('hot-bugs'), edited('Hotter bugs'))
    await files.scan(QUIRKY_KEY)
    const proposal = h.engine.revisions.detail(uid).proposed
    h.engine.revisions.reviewRevision(
      {
        workflowUid: uid,
        rev: proposal?.rev ?? 0,
        contentHash: proposal?.contentHash ?? '',
        decision: 'reject'
      },
      humanReviewerFrom({ caller: { kind: 'desktop' } })
    )

    await files.restore(uid)
    await files.scan(QUIRKY_KEY)

    expect(revisionCount(uid)).toBe(2)
    expect(h.engine.revisions.detail(uid).proposed).toBeNull()
  })

  it('marks a deleted file missing and keeps the workflow running', async () => {
    const uid = await savedAndWritten({ enable: true })

    await rm(fileFor('hot-bugs'))
    await files.scan(QUIRKY_KEY)

    const detail = h.engine.revisions.detail(uid)
    expect(detail.fileState).toBe('missing')
    expect(detail.enabled).toBe(true)
    expect(detail.archivedAt).toBeNull()

    await files.restore(uid)
    expect(h.engine.revisions.detail(uid).fileState).toBe('ok')
    expect(await readFile(fileFor('hot-bugs'), 'utf8')).toBe(h.engine.revisions.liveYaml(uid))
  })

  it('removes the file of an archived workflow without calling it missing', async () => {
    const uid = await savedAndWritten({ enable: false })

    h.engine.revisions.setArchived({ workflowUid: uid, archived: true, byUser: true }, HUMAN)
    await files.whenIdle()
    await files.scan(QUIRKY_KEY)

    expect(await readdir(join(root, PROJECT_DIRECTORY))).toEqual([])
    expect(h.engine.revisions.detail(uid).fileState).toBe('ok')

    h.engine.revisions.setArchived({ workflowUid: uid, archived: false, byUser: true }, HUMAN)
    await files.whenIdle()
    expect(await readFile(fileFor('hot-bugs'), 'utf8')).toBe(h.engine.revisions.liveYaml(uid))
  })

  it('writes every file again after the directory is lost', async () => {
    const uid = await savedAndWritten({ enable: true })
    await rm(join(root, PROJECT_DIRECTORY), { recursive: true })

    await files.materialize(QUIRKY_KEY)

    expect(await readFile(fileFor('hot-bugs'), 'utf8')).toBe(h.engine.revisions.liveYaml(uid))
    expect(h.engine.revisions.detail(uid).fileState).toBe('ok')
  })

  it('replaces a file left holding an older revision', async () => {
    const uid = await savedAndWritten({ enable: false })
    files.stop()
    h.engine.revisions.saveWorkflow(
      {
        projectKey: QUIRKY_KEY,
        slug: 'hot-bugs',
        yaml: edited('Newer'),
        source: 'editor',
        byUser: true
      },
      HUMAN
    )
    files = h.engine.createFileStore(() => root)

    await files.materialize(QUIRKY_KEY)

    expect(await readFile(fileFor('hot-bugs'), 'utf8')).toBe(edited('Newer'))
    expect(revisionCount(uid)).toBe(2)
  })

  it('turns a file with no workflow into a new disabled workflow named by the file', async () => {
    await savedAndWritten({ enable: false })

    await writeFile(
      fileFor('also-bugs'),
      serializeWorkflow(hotBugs({ id: 'also-bugs', name: 'Also bugs' }))
    )
    await files.scan(QUIRKY_KEY)

    const created = h.store
      .connection()
      .prepare('SELECT uid, enabled FROM workflows WHERE slug = ?')
      .get('also-bugs')
    expect(created).toMatchObject({ enabled: 0 })
    expect(h.engine.revisions.detail(String(created?.uid)).name).toBe('Also bugs')
  })

  it('moves the files when a project key changes', async () => {
    await savedAndWritten({ enable: false })
    const moved = 'project:p-renamed'

    await files.moveProject(QUIRKY_KEY, moved)

    expect(await readdir(join(root, 'project-p-renamed'))).toEqual(['hot-bugs.yaml'])
    await expect(readdir(join(root, PROJECT_DIRECTORY))).rejects.toThrow()
  })

  it('moves only the files that do not collide into a directory that already exists', async () => {
    await savedAndWritten({ enable: false })
    await mkdir(join(root, 'project-p-renamed'))
    await writeFile(fileFor('hot-bugs', 'project-p-renamed'), 'kept: true\n')
    await writeFile(fileFor('extra'), 'id: extra\n')

    await files.moveProject(QUIRKY_KEY, 'project:p-renamed')

    expect(await readFile(fileFor('hot-bugs', 'project-p-renamed'), 'utf8')).toBe('kept: true\n')
    expect(await readFile(fileFor('extra', 'project-p-renamed'), 'utf8')).toBe('id: extra\n')
  })

  describe('a project directory with no workflows yet', () => {
    async function writeFirstFile(): Promise<void> {
      await mkdir(join(root, PROJECT_DIRECTORY))
      await writeFile(fileFor('hot-bugs'), serializeWorkflow(hotBugs()))
    }

    const workflowRow = () =>
      h.store.connection().prepare('SELECT uid FROM workflows WHERE slug = ?').get('hot-bugs')

    it('is picked up when the store starts watching', async () => {
      await writeFirstFile()

      await files.watch()

      expect(workflowRow()).toBeDefined()
    })

    it('is picked up by materializeAll', async () => {
      await writeFirstFile()

      await files.materializeAll()

      expect(workflowRow()).toBeDefined()
    })

    it('is picked up when it appears after the store started watching', async () => {
      await files.watch()
      await writeFirstFile()

      await files.rearm()

      expect(workflowRow()).toBeDefined()
    })

    it('maps a directory name back to the key that produced it', () => {
      expect(projectKeyOfDirectory('project-p-quirky')).toBe('project:p-quirky')
      expect(projectKeyOfDirectory('folder-f-notes')).toBe('folder:f-notes')
      expect(projectKeyOfDirectory('project-')).toBeNull()
      expect(projectKeyOfDirectory('scratch-notes')).toBeNull()
    })
  })
})
