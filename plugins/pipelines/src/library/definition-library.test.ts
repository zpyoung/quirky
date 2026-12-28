import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

const project = 'project:p1'

function refusal(work: () => unknown): string | null {
  try {
    work()
    return null
  } catch (error) {
    if (error instanceof LibraryError) {
      return error.code
    }
    throw error
  }
}

describe('DefinitionLibrary (#1014 revisions, comments, external edits)', () => {
  it('imports native YAML without rewriting it, replacing a file or stealing a default', () => {
    const db = new PipelinesDb(tempProfile())
    try {
      const library = new DefinitionLibrary(db)
      const bug = library.get(project, 'bug-fix')!
      expect(bug.definition?.stages.map((stage) => stage.id)).toEqual([
        'reproduce',
        'fix',
        'simplify',
        'review',
        'draft-pr'
      ])
      const text =
        '# My workflow\nid: old\nname: Old\nstages:\n  - id: ship\n    name: Ship\n    prompt: Open a PR\n    gate: {kind: approval}\n'
      expect(
        refusal(() => library.importYaml(project, 'old', `${text}defaultFor: [bug]\n`, 'owner'))
      ).toBe('invalid_definition')
      expect(library.get(project, 'old')).toBeNull()
      const imported = library.importYaml(project, 'old', text, 'owner')
      expect(imported.rawYaml).toBe(text)
      expect(refusal(() => library.importYaml(project, 'old', text, 'owner'))).toBe(
        'already_exists'
      )
      expect(readFileSync(library.yamlPath(project, 'old'), 'utf8')).toBe(text)
    } finally {
      db.close()
    }
  })

  it('seeds starters once, preserves YAML comments across form edits, and supports revision diffs + restore', () => {
    const dir = tempProfile()
    const db = new PipelinesDb(dir)
    const lib = new DefinitionLibrary(db)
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

  it('refuses a restore that would lose an outside edit, claim a taken default or fail the schema', () => {
    const db = new PipelinesDb(tempProfile())
    const lib = new DefinitionLibrary(db)
    const feature = lib.get(project, 'feature')!
    const save = (rawYaml: string, expectedRevision: number, id = 'feature') =>
      lib.saveYaml(project, { id, rawYaml, expectedRevision, actor: 'owner' })
    const restore = (targetRevision: number, expectedRevision: number) =>
      refusal(() =>
        lib.restoreRevision(project, {
          id: 'feature',
          targetRevision,
          expectedRevision,
          actor: 'owner'
        })
      )
    save('stages: nope\n', 1)
    save(feature.rawYaml.replace('name: Feature', 'name: Two'), 2)
    const kept = () => ({
      actions: lib.listRevisions(project, 'feature').map((entry) => entry.action),
      file: readFileSync(lib.yamlPath(project, 'feature'), 'utf8')
    })
    const before = kept()

    expect(restore(2, 3)).toBe('invalid_definition')
    expect(restore(9, 3)).toBe('not_found')
    expect(restore(1, 2)).toBe('revision_conflict')
    expect(kept()).toEqual(before)

    writeFileSync(lib.yamlPath(project, 'feature'), '# typed in an editor\n')
    expect(restore(1, 3)).toBe('external_edit_conflict')
    expect(kept().file).toBe('# typed in an editor\n')
    writeFileSync(lib.yamlPath(project, 'feature'), before.file)

    lib.archive(project, { id: 'feature', expectedRevision: 3, actor: 'owner' })
    const mine = lib.create(project, { id: 'mine', starter: 'blank', actor: 'owner' })
    save(mine.rawYaml.replace('defaultFor: []', 'defaultFor: [task]'), 1, 'mine')
    expect(restore(1, 4)).toBe('invalid_definition')
    expect(lib.get(project, 'feature')!.archivedAt).not.toBeNull()
    lib.archive(project, { id: 'mine', expectedRevision: 2, actor: 'owner' })
    expect(restore(1, 4)).toBeNull()
    db.close()
  })

  it('lets one of two open libraries win an edit, and recovers an archived pipeline after restart', () => {
    const dir = tempProfile()
    const [first, second] = [new PipelinesDb(dir), new PipelinesDb(dir)]
    const [mine, theirs] = [new DefinitionLibrary(first), new DefinitionLibrary(second)]
    const seen = theirs.get(project, 'feature')!
    const edit = (lib: DefinitionLibrary, name: string) =>
      refusal(() =>
        lib.saveYaml(project, {
          id: 'feature',
          rawYaml: seen.rawYaml.replace('name: Feature', `name: ${name}`),
          expectedRevision: seen.revision,
          actor: name
        })
      )
    expect(edit(mine, 'Mine')).toBeNull()
    expect(edit(theirs, 'Theirs')).toBe('revision_conflict')
    expect(theirs.listRevisions(project, 'feature').map((entry) => entry.actor)).toEqual([
      'Mine',
      'system'
    ])
    mine.archive(project, { id: 'feature', expectedRevision: 2, actor: 'owner' })
    first.close()
    second.close()

    const reopened = new PipelinesDb(dir)
    const lib = new DefinitionLibrary(reopened)
    expect(lib.list(project).map((entry) => entry.id)).toEqual(['bug-fix'])
    const restored = lib.restoreRevision(project, {
      id: 'feature',
      targetRevision: 2,
      expectedRevision: 3,
      actor: 'owner'
    })
    expect(restored).toMatchObject({ revision: 4, name: 'Mine', archivedAt: null })
    expect(readFileSync(lib.yamlPath(project, 'feature'), 'utf8')).toBe(restored.rawYaml)
    reopened.close()
  })

  it('keeps YAML already on disk when Quirky has no record of it', () => {
    const dir = tempProfile()
    const db = new PipelinesDb(dir)
    const lib = new DefinitionLibrary(db)
    mkdirSync(lib.yamlDir(project), { recursive: true })
    writeFileSync(lib.yamlPath(project, 'feature'), '# mine\nname: broken\n')
    writeFileSync(lib.yamlPath(project, 'custom'), '# mine\n')

    expect(lib.get(project, 'feature')).toMatchObject({
      rawYaml: '# mine\nname: broken\n',
      valid: false,
      externalEditDetected: false
    })
    expect(
      refusal(() => lib.create(project, { id: 'custom', starter: 'blank', actor: 'owner' }))
    ).toBe('already_exists')
    expect(readFileSync(lib.yamlPath(project, 'custom'), 'utf8')).toBe('# mine\n')
    db.close()
  })
})
