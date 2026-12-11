import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import {
  FEATURE_STARTER_YAML,
  LEGACY_FEATURE_STARTER_YAML
} from '../../shared/fork-workstreams/pipeline-starters'
import { PipelineStore, pipelinesRootForWorkspaceDir } from './pipeline-store'

describe('PipelineStore', () => {
  let root: string
  let workspaceDir: string
  let store: PipelineStore

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'pipeline-store-')))
    workspaceDir = join(root, 'quirky', 'workspaces')
    store = new PipelineStore(workspaceDir)
  })

  afterEach(() => {
    store.stop()
    rmSync(root, { recursive: true, force: true })
  })

  it('derives pipelinesDir from dirname(workspaceDir)', () => {
    expect(pipelinesRootForWorkspaceDir(workspaceDir)).toBe(join(root, 'quirky', 'pipelines'))
    expect(store.pipelinesDir()).toBe(join(root, 'quirky', 'pipelines'))
  })

  it('seeds feature and bug-fix starters once on first list and does not re-seed deleted starters', async () => {
    const first = await store.list()
    expect(first.map((entry) => entry.id)).toEqual(['bug-fix', 'feature'])
    expect(first.every((entry) => entry.valid && entry.issues.length === 0)).toBe(true)

    unlinkSync(join(store.pipelinesDir(), 'feature.yaml'))
    expect(existsSync(join(store.pipelinesDir(), 'feature.yaml'))).toBe(false)

    const second = await store.list()
    expect(second.map((entry) => entry.id)).toEqual(['bug-fix'])
  })

  it('preserves edited starters and keeps deleted starters deleted across watch() and list()', async () => {
    await store.list()
    const featurePath = join(store.pipelinesDir(), 'feature.yaml')
    const bugFixPath = join(store.pipelinesDir(), 'bug-fix.yaml')
    const editedFeature = FEATURE_STARTER_YAML.replace('name: Feature', 'name: Custom Feature')
    writeFileSync(featurePath, editedFeature, 'utf8')
    unlinkSync(bugFixPath)

    const restartedStore = new PipelineStore(workspaceDir)
    try {
      restartedStore.watch()
      expect(readFileSync(featurePath, 'utf8')).toBe(editedFeature)
      expect(existsSync(bugFixPath)).toBe(false)

      const entries = await restartedStore.list()
      expect(entries.map((entry) => entry.id)).toEqual(['feature'])
      expect(entries[0]?.definition?.name).toBe('Custom Feature')
      expect(readFileSync(featurePath, 'utf8')).toBe(editedFeature)
      expect(existsSync(bugFixPath)).toBe(false)
    } finally {
      restartedStore.stop()
    }
  })

  it('upgrades persisted stock and renamed Feature starters without writing on read', async () => {
    await store.list()
    const featurePath = join(store.pipelinesDir(), 'feature.yaml')
    const legacyCopy = LEGACY_FEATURE_STARTER_YAML.replace('id: feature', 'id: release-feature')
      .replace('name: Feature', 'name: Release Feature')
      .replace('defaultFor:\n  - task', 'defaultFor: []')
    writeFileSync(featurePath, LEGACY_FEATURE_STARTER_YAML, 'utf8')
    writeFileSync(join(store.pipelinesDir(), 'release-feature.yaml'), legacyCopy, 'utf8')

    const entries = await store.list()
    for (const id of ['feature', 'release-feature']) {
      const entry = entries.find((candidate) => candidate.id === id)
      expect(entry?.definition?.stages.find((stage) => stage.id === 'implement')?.gate).toEqual({
        kind: 'approval'
      })
      expect(entry?.rawYaml).not.toContain('command: pnpm test')
    }
    expect((await store.get('release-feature')).definition?.name).toBe('Release Feature')
    expect(readFileSync(featurePath, 'utf8')).toBe(LEGACY_FEATURE_STARTER_YAML)

    await store.saveYaml('feature', LEGACY_FEATURE_STARTER_YAML)
    expect(readFileSync(featurePath, 'utf8')).not.toContain('command: pnpm test')
  })

  it('keeps a customized Feature evidence gate as configured, including its command', async () => {
    await store.list()
    const customized = LEGACY_FEATURE_STARTER_YAML.replace(
      'command: pnpm test',
      'command: pnpm test -- src/feature.test.ts'
    )
    const path = join(store.pipelinesDir(), 'feature.yaml')
    writeFileSync(path, customized, 'utf8')
    const entry = await store.get('feature')
    expect(entry.definition?.stages.find((stage) => stage.id === 'implement')?.gate).toMatchObject({
      kind: 'evidence',
      command: 'pnpm test -- src/feature.test.ts'
    })
    expect(entry.rawYaml).toBe(customized)
    expect((await store.saveYaml('feature', customized)).rawYaml).toBe(customized)
  })

  it('creates new Feature copies with approval instead of a shell gate', async () => {
    await store.list()
    const entry = await store.createFromStarter({
      id: 'feature-copy',
      name: 'Feature copy',
      starter: 'feature'
    })
    expect(entry.definition?.stages.find((stage) => stage.id === 'implement')?.gate).toEqual({
      kind: 'approval'
    })
    expect(readFileSync(entry.filePath, 'utf8')).not.toContain('command: pnpm test')
  })

  it('keeps invalid yaml files readable with valid: false and pinned issues alongside valid ones', async () => {
    await store.list()
    writeFileSync(
      join(store.pipelinesDir(), 'broken.yaml'),
      FEATURE_STARTER_YAML.replace('id: feature', 'id: broken').replace(
        'softMinutes: 30',
        'softMinutes: 90'
      ),
      'utf8'
    )

    const entries = await store.list()
    const broken = entries.find((entry) => entry.id === 'broken')
    const feature = entries.find((entry) => entry.id === 'feature')

    expect(feature?.valid).toBe(true)
    expect(broken).toBeDefined()
    expect(broken?.valid).toBe(false)
    expect(broken?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tab: 'limits',
          field: 'softMinutes',
          code: 'invalid_limit_order'
        })
      ])
    )
  })

  it('preserves comments and key order on saveDefinition and writes atomically', async () => {
    await store.list()
    const raw = [
      '# Header comment',
      'id: custom',
      'name: Custom Pipeline',
      'description: Initial',
      'defaultFor: []',
      'stages:',
      '  - id: plan',
      '    # Stage comment',
      '    name: Plan',
      '    skill: null',
      '    prompt: Plan the change.',
      '    interactive: false',
      '    cast: null',
      '    continueSession: false',
      '    gate:',
      '      kind: orchestrator',
      '    rounds: null',
      '    inputs: []',
      '    outputs: []',
      '    handoffTemplate: null',
      '    handoffApproval: false',
      '    skipConditions: []',
      '    required: false',
      '    limits:',
      '      softMinutes: 30',
      '      hardMinutes: 60',
      '      idleMinutes: 10',
      '      noProgressMinutes: 20',
      '      relaunches: 2',
      ''
    ].join('\n')

    const saved = await store.saveYaml('custom', raw)
    expect(saved.definition).not.toBeNull()

    const updatedDef = {
      ...saved.definition!,
      name: 'Renamed Pipeline'
    }
    const patched = await store.saveDefinition('custom', updatedDef)
    expect(patched.valid).toBe(true)
    expect(patched.definition?.name).toBe('Renamed Pipeline')

    const disk = readFileSync(join(store.pipelinesDir(), 'custom.yaml'), 'utf8')
    expect(disk).toContain('# Header comment')
    expect(disk).toContain('# Stage comment')
    expect(disk).toContain('name: Renamed Pipeline')
    expect(disk.indexOf('id: custom')).toBeLessThan(disk.indexOf('name: Renamed Pipeline'))
  })

  it('refuses duplicate defaultFor across sibling files and invalid yaml in saveYaml', async () => {
    await store.list()
    const conflicting = FEATURE_STARTER_YAML.replace('id: feature', 'id: other-task')

    await expect(store.saveYaml('other-task', conflicting)).rejects.toMatchObject({
      reason: 'pipeline_invalid',
      data: {
        issues: expect.arrayContaining([
          expect.objectContaining({
            code: 'duplicate_default_kind',
            field: 'defaultFor'
          })
        ])
      }
    })
    expect(existsSync(join(store.pipelinesDir(), 'other-task.yaml'))).toBe(false)
  })

  it('validates ids and refuses existing files in get and createFromStarter', async () => {
    await store.list()

    await expect(store.get('missing')).rejects.toMatchObject({ reason: 'pipeline_not_found' })
    await expect(store.get('../escape')).rejects.toBeInstanceOf(PublicRpcError)

    await expect(
      store.createFromStarter({ id: 'feature', name: 'Dup', starter: 'feature' })
    ).rejects.toMatchObject({ reason: 'pipeline_already_exists' })

    await expect(
      store.createFromStarter({ id: 'BadId', name: 'Bad', starter: 'blank' })
    ).rejects.toMatchObject({ reason: 'invalid_argument' })

    const created = await store.createFromStarter({
      id: 'hotfix',
      name: 'Hotfix',
      starter: 'bug-fix'
    })
    expect(created.valid).toBe(true)
    expect(created.definition?.defaultFor).toEqual([])
    expect(created.definition?.name).toBe('Hotfix')
  })

  it('watches pipelinesDir and notifies listeners on hand-edit', async () => {
    await store.list()
    const listener = vi.fn()
    const listener2 = vi.fn()
    const unsubscribe = store.onChanged(listener)
    store.onChanged(listener2)
    store.watch()
    const ready = Promise.withResolvers<void>()
    setImmediate(ready.resolve)
    await ready.promise

    const customPath = join(store.pipelinesDir(), 'hand-edited.yaml')
    writeFileSync(
      customPath,
      FEATURE_STARTER_YAML.replace('id: feature', 'id: hand-edited').replace('- task', ''),
      'utf8'
    )

    await vi.waitFor(() => expect(listener).toHaveBeenCalled(), { timeout: 5_000 })

    unsubscribe()
    const callsAfterUnsub = listener.mock.calls.length
    const calls2Before = listener2.mock.calls.length
    writeFileSync(
      customPath,
      FEATURE_STARTER_YAML.replace('id: feature', 'id: hand-edited')
        .replace('- task', '')
        .replace('name: Feature', 'name: Hand Edited'),
      'utf8'
    )
    await vi.waitFor(() => expect(listener2.mock.calls.length).toBeGreaterThan(calls2Before), {
      timeout: 5_000
    })
    expect(listener.mock.calls.length).toBe(callsAfterUnsub)
  })
})
