import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RequirementRevision } from '../../shared/fork-heimdall-objective/requirement-contract'
import {
  APPROVED_REQUIREMENT_LIMITS,
  approvedRequirementsListResult,
  approvedRequirementsReadResult
} from '../../shared/plugins/approved-requirements'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { createRequirementTrackingHost } from '../fork-heimdall-objective/requirement-tracking-test-host'
import type {
  ApprovedRequirementsPort,
  EnrolledObjective,
  ObjectiveApproval
} from './plugin-approved-requirements'
import { approvedRequirementsOwner } from './plugin-approved-requirements-owner'
import { authorizeSource } from './plugin-source-identity'
import { PluginWorkflows } from './plugin-workflows'
import {
  approvedPromptOnce,
  approvedUndoTurn,
  portOf,
  PROMPT_ONCE_FIXTURES,
  UNDO_TURN_FIXTURES
} from './approved-scope.test-fixture'

vi.mock('electron', () => ({}))

const PLUGIN = 'lab.explorer'
const PROJECT = 'project:service'
const FOLDER = 'folder:notes'
const MAIN = 'worktree:repo::/src/main'
const cleanups: (() => unknown)[] = []
const temporaryDirectories: string[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

/** The `project:service` project and a folder workspace, as one plugin with both grants sees them. */
async function requirementsReader(port: ApprovedRequirementsPort | undefined) {
  const directory = await mkdtemp(join(tmpdir(), 'quirky-approved-requirements-'))
  temporaryDirectories.push(directory)
  const plugin = authorizeSource(
    {
      pluginKey: PLUGIN,
      rootDir: '/plugin',
      isDev: false,
      contentHash: 'a'.repeat(64),
      consentFingerprint: 'c'.repeat(64),
      generation: 'gen-1',
      manifest: pluginManifestSchema.parse({
        manifestVersion: 1,
        pluginApi: 2,
        publisher: 'lab',
        id: 'explorer',
        name: 'Explorer',
        version: '1.0.0',
        main: 'worker.mjs',
        engines: { quirky: '>=1.0.0' },
        requires: { commands: 1, projects: 1, invocation: 1, approvedRequirements: 1 },
        capabilities: [{ kind: 'projects:read' }, { kind: 'approvedRequirements:read' }],
        contributes: { commands: [{ id: 'show', title: 'Show', internal: true }] }
      })
    },
    'installed',
    { projectGrants: { [PLUGIN]: [PROJECT, FOLDER] } }
  )
  if ('error' in plugin) {
    throw new Error(plugin.error)
  }
  const catalog = {
    projects: [
      { id: 'service', displayName: 'Service', sourceRepoIds: ['repo'] },
      { id: 'other', displayName: 'Other', sourceRepoIds: ['elsewhere'] }
    ],
    repos: [
      { id: 'repo', projectGroupId: null },
      { id: 'elsewhere', projectGroupId: null }
    ],
    worktrees: [
      { id: 'repo::/src/main', repoId: 'repo', projectId: 'service' },
      { id: 'elsewhere::/src/other', repoId: 'elsewhere', projectId: 'other' }
    ],
    folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
    groups: []
  }
  const grants: Record<string, string[]> = { [PLUGIN]: [PROJECT, FOLDER] }
  const workflows = new PluginWorkflows(
    join(directory, 'profile'),
    undefined,
    async () => undefined,
    () => true,
    async () => {},
    async () => structuredClone(catalog),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { projectGrants: () => grants, approvedRequirements: port }
  )
  cleanups.push(() => workflows.close())
  workflows.reconcile([plugin])
  const call = workflows.bind(plugin)
  const list = async (more: Record<string, unknown> = {}) =>
    approvedRequirementsListResult.parse(
      await call('approvedRequirements.list', { projectKey: PROJECT, ...more })
    )
  const read = async (objectiveId: string, more: Record<string, unknown> = {}) =>
    approvedRequirementsReadResult.parse(
      await call('approvedRequirements.read', { projectKey: PROJECT, objectiveId, ...more })
    )
  return {
    catalog,
    grants,
    list,
    read,
    listed: async (more?: Record<string, unknown>) => {
      const answer = await list(more)
      return answer.state === 'ok'
        ? answer.objectives.map(({ objectiveId, workspaceId }) => [objectiveId, workspaceId])
        : answer.state
    }
  }
}

const digest = (letter: string) => letter.repeat(64)

function revisionOf(revision: number, texts: string[]): RequirementRevision {
  const source = {
    kind: 'brief',
    sourceId: 'objective-text',
    revision: null,
    digest: digest('b')
  } as const
  return {
    version: 1,
    projectId: 'repo',
    objectiveId: 'objective',
    revision,
    predecessor: revision === 1 ? null : revision - 1,
    sources: [source],
    sourceDigest: digest(`${revision}`),
    requirements: texts.map((text, index) => ({
      id: `R${index + 1}`,
      kind: 'deliver',
      required: true,
      text,
      verification: null,
      digest: digest('d'),
      source: { ...source, itemId: 'title:secret title', range: null, itemDigest: digest('e') }
    })),
    retired: [],
    highestIssuedId: texts.length,
    approval: {
      actor: { kind: 'approval-command', approvalEventId: 'event-1' },
      reason: 'Agreed',
      approvedAtMs: 5
    }
  }
}

/** An objective whose approved revisions a test sets itself, for what a real one makes awkward. */
function objective(
  objectiveId: string,
  {
    revisions = [],
    ...more
  }: Partial<EnrolledObjective> & { revisions?: RequirementRevision[] } = {}
): EnrolledObjective {
  const approval = (): ObjectiveApproval => {
    const approved = revisions.at(-1)
    return approved
      ? {
          status: 'approved',
          revision: approved.revision,
          sourceDigest: approved.sourceDigest,
          changePending: false,
          sourceChanged: false
        }
      : { status: 'not-tracked' }
  }
  return {
    objectiveId,
    workspaceId: MAIN,
    repoId: 'repo',
    createdAtMs: 1,
    ended: false,
    approval,
    revision: (wanted) =>
      revisions.find(({ revision }) => revision === (wanted ?? revisions.at(-1)?.revision)) ?? null,
    ...more
  }
}

const portWith = (...objectives: EnrolledObjective[]): ApprovedRequirementsPort => ({
  objectives: async () => objectives
})

describe('approved requirements from a real objective', () => {
  it.each([
    { approved: approvedUndoTurn, folder: UNDO_TURN_FIXTURES, revisions: [1, 2, 3] },
    { approved: approvedPromptOnce, folder: PROMPT_ONCE_FIXTURES, revisions: [1] }
  ])(
    'writes the approved scope that the Code Intelligence tests read ($approved.name)',
    async ({ approved, folder, revisions }) => {
      const host = await approved(temporaryDirectories)
      cleanups.push(() => host.close())
      const reader = await requirementsReader(portOf(host, { worktreeId: 'repo::/src/main' }))
      const scope = {
        list: await reader.list(),
        revisions: await Promise.all(
          revisions.map((revision) => reader.read(host.watcherId, { revision }))
        )
      }

      await expect(`${JSON.stringify(scope, null, 2)}\n`).toMatchFileSnapshot(
        join(folder, 'approved-scope.json')
      )
    }
  )

  it('never shows what a pending proposal says, and tells apart what is not approved', async () => {
    const host = await createRequirementTrackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: '- EXP-1: Write a CSV file.',
        requirements: { version: 1, mode: 'advisory' }
      },
      answer: () => null,
      temporaryDirectories
    })
    cleanups.push(() => host.close())
    const reader = await requirementsReader(portOf(host, { worktreeId: 'repo::/src/main' }))
    const read = () => reader.read(host.watcherId)

    expect(await read()).toMatchObject({
      status: 'awaiting-approval',
      revision: null,
      changePending: true,
      requirements: [],
      cursor: null
    })
    host.approve((await host.run()).action)
    await host.tick()
    host.objectiveStore.requirements.request(host.watcherId, host.contract, {
      kind: 'edit',
      version: 1,
      baseRevision: 1,
      reason: 'Draft reason',
      edits: [{ op: 'correct', id: 'R1', text: 'Write a draft file.' }]
    })
    const answer = await read()
    expect(answer).toMatchObject({
      status: 'approved',
      revision: 1,
      current: true,
      changePending: true,
      sourceChanged: false,
      requirements: [{ id: 'R1', text: 'EXP-1: Write a CSV file.', offset: 0, more: false }]
    })
    expect(JSON.stringify([answer, await reader.list()])).not.toMatch(/draft|itemId|watcher name/i)

    host.setContract({ objectiveText: '- EXP-1: Write another file.' })
    expect(await read()).toMatchObject({ status: 'approved', sourceChanged: true })
    host.setContract({ requirements: { version: 2, mode: 'advisory' } })
    expect(await read()).toMatchObject({
      status: 'unsupported',
      unsupportedReason: 'contract-version',
      requirements: []
    })
    host.setContract({ requirements: undefined })
    expect(await read()).toMatchObject({ status: 'not-tracked' })
  })

  it('lists an objective with a damaged enrollment beside the others', async () => {
    const host = await approvedUndoTurn(temporaryDirectories)
    cleanups.push(() => host.close())
    const [damaged] = (await portOf(host, {
      watcherId: 'damaged',
      worktreeId: 'repo::/src/main',
      kindPayload: '{"objectiveText":'
    }).objectives())!
    const reader = await requirementsReader(portWith(damaged!, objective('plain')))

    expect(await reader.list()).toMatchObject({
      objectives: [
        { objectiveId: 'damaged', status: 'unreadable', revision: null },
        { objectiveId: 'plain', status: 'not-tracked' }
      ]
    })
    expect(await reader.read('damaged')).toMatchObject({ status: 'unreadable', requirements: [] })
  })

  it('says when Heimdall is not running, which is not the same as no objectives', async () => {
    const stopped = await requirementsReader(
      approvedRequirementsOwner({
        watchers: async () => [],
        requirements: () => {
          throw new Error('Heimdall objective store is unavailable on this runtime')
        }
      })
    )
    expect(await stopped.list()).toEqual({ state: 'unavailable' })
    expect(await stopped.read('any')).toEqual({ state: 'unavailable' })
    expect(await (await requirementsReader(undefined)).list()).toEqual({ state: 'unavailable' })
    expect(await (await requirementsReader(portWith())).list()).toEqual({
      state: 'ok',
      objectives: [],
      cursor: null
    })
  })
})

describe('pages of approved requirements', () => {
  it('splits a text that is longer than one answer, between characters', async () => {
    const texts = ['Short.', `${'😀"'.repeat(21_000)} end`, 'Last.']
    const reader = await requirementsReader(
      portWith(objective('long', { revisions: [revisionOf(1, texts)] }))
    )
    const read = texts.map(() => '')
    let cursor: string | undefined
    let pages = 0
    do {
      const answer = await reader.read('long', { cursor })
      if (answer.state !== 'ok') {
        throw new Error(answer.state)
      }
      expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThanOrEqual(
        APPROVED_REQUIREMENT_LIMITS.pageBytes
      )
      for (const { id, text, offset, more } of answer.requirements) {
        const index = Number(id.slice(1)) - 1
        expect(offset).toBe(read[index]!.length)
        expect(text.isWellFormed()).toBe(true)
        read[index] += text
        expect(more).toBe(read[index] !== texts[index])
      }
      cursor = answer.cursor ?? undefined
      pages += 1
    } while (cursor)

    expect(read).toEqual(texts)
    expect(pages).toBeGreaterThan(1)
  })

  it('keeps answering for one revision when a newer one is approved between pages', async () => {
    const revisions = [revisionOf(1, ['a'.repeat(60_000), 'Old.'])]
    const reader = await requirementsReader(portWith(objective('moving', { revisions })))
    const first = await reader.read('moving')
    expect(first).toMatchObject({ revision: 1, current: true })
    const cursor = first.state === 'ok' ? first.cursor : null

    revisions.push(revisionOf(2, ['New.']))
    expect(await reader.read('moving', { cursor })).toMatchObject({
      revision: 1,
      current: false,
      sourceDigest: digest('1'),
      requirements: [{ id: 'R1', more: false }, { text: 'Old.' }],
      cursor: null
    })
    expect(await reader.read('moving')).toMatchObject({
      revision: 2,
      current: true,
      requirements: [{ text: 'New.' }]
    })
    await expect(reader.read('moving', { cursor, revision: 2 })).rejects.toThrow('invalid_cursor')
    await expect(reader.read('moving', { cursor: 'r1.9.0' })).rejects.toThrow('invalid_cursor')
    await expect(reader.read('moving', { revision: 3 })).rejects.toThrow('revision_not_found')
  })

  it('lists more objectives than fit on a page, newest first and each once', async () => {
    const enrolled = Array.from({ length: 130 }, (_, at) =>
      objective(`objective-${at}`, { createdAtMs: Math.floor(at / 2) })
    )
    const reader = await requirementsReader(portWith(...enrolled))
    const first = await reader.list()
    if (first.state !== 'ok') {
      throw new Error(first.state)
    }
    expect(first.objectives).toHaveLength(100)
    expect(first.objectives[0]!.objectiveId).toBe('objective-128')
    const second = await reader.list({ cursor: first.cursor })
    expect(second).toMatchObject({ cursor: null })
    const ids = [first, second].flatMap((page) =>
      page.state === 'ok' ? page.objectives.map(({ objectiveId }) => objectiveId) : []
    )
    expect(new Set(ids).size).toBe(130)
    expect(ids).toHaveLength(130)
  })

  it('passes on only the fields it knows, and no name that says where a source is', async () => {
    const stored = revisionOf(1, ['One.', 'Two.', 'Three.'])
    const [one, two, three] = stored.requirements
    Object.assign(one!, { reviewVerdict: 'passed' })
    one!.source = { ...one!.source, sourceId: 'FAB-119', link: 'https://example.test/private' }
    two!.source = { ...two!.source, sourceId: '/Users/owner/brief.md' }
    three!.source = { ...three!.source, sourceId: 'The brief we agreed on' }
    const reader = await requirementsReader(portWith(objective('named', { revisions: [stored] })))
    const answer = await reader.read('named')

    expect(answer).toMatchObject({
      requirements: [
        { source: { sourceId: 'FAB-119' } },
        { source: { sourceId: null } },
        { source: { sourceId: null } }
      ]
    })
    expect(JSON.stringify(answer)).not.toMatch(
      /reviewVerdict|passed|private|owner\/|agreed|secret title|Agreed|event-1/
    )
  })
})

describe('whose objectives a plugin sees', () => {
  it('lists the worktrees and folders of the granted project, and a removed worktree', async () => {
    const reader = await requirementsReader(
      portWith(
        objective('here', { createdAtMs: 4 }),
        objective('removed', { createdAtMs: 3, workspaceId: 'worktree:repo::/src/gone' }),
        objective('foreign', {
          workspaceId: 'worktree:elsewhere::/src/other',
          repoId: 'elsewhere'
        }),
        objective('unknown', { workspaceId: 'worktree:lost::/src/lost', repoId: 'lost' }),
        objective('folder', { workspaceId: FOLDER })
      )
    )
    expect(await reader.listed()).toEqual([
      ['here', MAIN],
      ['removed', null]
    ])
    expect(await reader.listed({ projectKey: FOLDER })).toEqual([['folder', FOLDER]])
    expect(await reader.read('folder', { projectKey: FOLDER })).toMatchObject({ state: 'ok' })
  })

  it('refuses a foreign, an unknown and an ungranted objective in the same words', async () => {
    const reader = await requirementsReader(
      portWith(
        objective('here'),
        objective('foreign', { workspaceId: 'worktree:elsewhere::/src/other', repoId: 'elsewhere' })
      )
    )
    for (const refused of [
      () => reader.read('foreign'),
      () => reader.read('missing'),
      () => reader.read('here', { projectKey: FOLDER }),
      () => reader.read('foreign', { projectKey: 'project:other' }),
      () => reader.list({ projectKey: 'project:other' }),
      () => reader.list({ projectKey: 'project:missing' })
    ]) {
      await expect(refused()).rejects.toThrow(/^scope_denied$/)
    }
  })

  it('names a removed or ended objective of a shared repository for neither project', async () => {
    const reader = await requirementsReader(
      portWith(
        objective('running', { createdAtMs: 4 }),
        objective('ended', { createdAtMs: 3, ended: true }),
        objective('removed', { createdAtMs: 2, workspaceId: 'worktree:repo::/src/gone' })
      )
    )
    expect(await reader.listed()).toEqual([
      ['running', MAIN],
      ['ended', MAIN],
      ['removed', null]
    ])
    reader.catalog.projects[1]!.sourceRepoIds.push('repo')
    expect(await reader.listed()).toEqual([['running', MAIN]])
    await expect(reader.read('ended')).rejects.toThrow('scope_denied')
  })

  it('answers nothing when the grant or the project changed while it read', async () => {
    let whileReading = () => {}
    const reader = await requirementsReader({
      objectives: async () => {
        whileReading()
        return [objective('here', { revisions: [revisionOf(1, ['Text.'])] })]
      }
    })
    expect(await reader.read('here')).toMatchObject({ requirements: [{ text: 'Text.' }] })

    whileReading = () => {
      reader.catalog.worktrees[0]!.projectId = 'other'
      reader.catalog.projects[1]!.sourceRepoIds.push('repo')
    }
    await expect(reader.read('here')).rejects.toThrow('scope_denied')
    whileReading = () => {
      reader.grants[PLUGIN] = [FOLDER]
    }
    await expect(reader.list()).rejects.toThrow('scope_denied')
  })
})
