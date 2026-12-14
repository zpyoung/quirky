import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PipelinesDb } from '../store/pipelines-db'
import { DefinitionLibrary, LibraryError } from './definition-library'

const dirs: string[] = []
function tempProfile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pipelines-lib-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

describe('DefinitionLibrary (#1014 revisions, comments, external edits)', () => {
  it('seeds starters once, preserves YAML comments across form edits, and supports revision diffs + restore', () => {
    const dir = tempProfile()
    const db = new PipelinesDb(dir)
    const lib = new DefinitionLibrary(db)
    const project = 'project:p1'

    const initial = lib.list(project)
    expect(initial.map((d) => d.id)).toEqual(['bug-fix', 'feature'])
    expect(initial.every((d) => d.valid && d.revision === 1)).toBe(true)

    // Form edit preserves top-of-file YAML comment and bumps revision.
    const feature = lib.get(project, 'feature')!
    const updated = lib.saveDefinition(project, {
      definition: { ...feature.definition!, name: 'Feature v2' },
      expectedRevision: 1,
      actor: 'owner',
      summary: 'Rename feature pipeline'
    })
    expect(updated.revision).toBe(2)
    expect(updated.rawYaml).toContain('# Standard feature delivery pipeline')
    expect(updated.name).toBe('Feature v2')

    // Stale expectedRevision is rejected atomically.
    expect(() =>
      lib.saveDefinition(project, {
        definition: { ...updated.definition!, name: 'Stale write' },
        expectedRevision: 1,
        actor: 'owner'
      })
    ).toThrow(LibraryError)

    // Diff between revision 1 and 2 shows the exact YAML change.
    const diff = lib.diffRevisions(project, 'feature', 1, 2)
    expect(diff.diff).toContain('-name: Feature')
    expect(diff.diff).toContain('+name: Feature v2')

    // Archive and then restore revision 1 as revision 4 (unarchived).
    const archived = lib.archive(project, { id: 'feature', expectedRevision: 2, actor: 'owner' })
    expect(archived.archivedAt).not.toBeNull()
    expect(lib.list(project).map((d) => d.id)).toEqual(['bug-fix'])

    const restored = lib.restoreRevision(project, {
      id: 'feature',
      targetRevision: 1,
      expectedRevision: 3,
      actor: 'owner'
    })
    expect(restored.revision).toBe(4)
    expect(restored.archivedAt).toBeNull()
    expect(restored.name).toBe('Feature')
    expect(lib.listRevisions(project, 'feature').map((r) => r.action)).toEqual([
      'restore',
      'archive',
      'edit',
      'seed'
    ])

    // External edit on disk is detected and blocks silent overwrite unless forced.
    writeFileSync(
      lib.yamlPath(project, 'feature'),
      `${restored.rawYaml}\n# external edit\n`,
      'utf8'
    )
    expect(lib.get(project, 'feature')!.externalEditDetected).toBe(true)
    expect(() =>
      lib.saveYaml(project, {
        id: 'feature',
        rawYaml: updated.rawYaml,
        expectedRevision: 4,
        actor: 'owner'
      })
    ).toThrow(/changed on disk/)

    // Restart preserves archive state and never re-seeds starters.
    db.close()
    const reopened = new PipelinesDb(dir)
    const reopenedLib = new DefinitionLibrary(reopened)
    expect(reopenedLib.get(project, 'feature')!.revision).toBe(4)
    reopened.close()
  })
})
