import { QUIRKY_OWNERSHIP_MAP } from './ownership.js'

const digest = (character) => character.repeat(64)
const LAUNCH_RECEIPT = 'pipelines.launch-receipt'
const RUN_STORE = 'plugins/pipelines/src/engine/run-store.ts'
const RENAMED_RUN_STORE = 'plugins/pipelines/src/engine/launch-receipts.ts'
const ISSUES_RETRY = 'plugins/issues/src/workflows/launch-retry.ts'
const PIPELINES_RETRY = 'plugins/pipelines/src/engine/launch-retry.ts'
const FEED_RETRY = 'plugins/pipelines/src/engine/scope-feed-retry.ts'
const OLD_RETRY = 'plugins/pipelines/src/engine/legacy-launch-retry.ts'
const RECEIPT_LOOKUP = { plugin: 'quirky.pipelines', operation: 'operations.get', version: 1 }

function withMechanism(map, id, update) {
  return {
    ...map,
    mechanisms: map.mechanisms.map((entry) => (entry.id === id ? update(entry) : entry))
  }
}

function sampleException(id, path, mechanismRevision) {
  return {
    id,
    paths: [path],
    rationale: 'Repeats a read of the scope feed. It never launches or looks up a run.',
    approvedBy: 'sample-maintainer',
    sourceRevision: QUIRKY_OWNERSHIP_MAP.sourceRevision,
    mechanismRevision
  }
}

export const OWNERSHIP_FIXTURE_MAP = withMechanism(
  QUIRKY_OWNERSHIP_MAP,
  LAUNCH_RECEIPT,
  (entry) => ({
    ...entry,
    revision: 2,
    exceptions: [
      sampleException('exception:scope-feed-retry', FEED_RETRY, 2),
      sampleException('exception:legacy-launch-retry', OLD_RETRY, 1)
    ]
  })
)

const { project, member } = OWNERSHIP_FIXTURE_MAP.scope
const input = {
  kind: 'git-worktree',
  base: null,
  head: OWNERSHIP_FIXTURE_MAP.sourceRevision,
  changes: 'clean'
}
const grant = { id: 'grant-1', revision: '1', project, members: [member] }
const files = Object.fromEntries(
  OWNERSHIP_FIXTURE_MAP.mechanisms.flatMap(({ authority }) =>
    authority.modules.map((module) => [module.path, module.digest])
  )
)
const context = { map: OWNERSHIP_FIXTURE_MAP, grant, snapshot: { input, files } }

function change(id, fields) {
  return { id, behavior: null, paths: [], contracts: [], newMechanism: null, ...fields }
}

function fixture(name, changes, expected, { query = {}, ...current } = {}) {
  return {
    name,
    query: { version: 1, project, member, input, changes, ...query },
    context: { ...context, ...current },
    expected
  }
}

const answered = (...changes) => ({ status: 'answered', changes })
const answer = (id, status, ...matches) => ({ id, status, matches })
const match = (relation, mechanism = LAUNCH_RECEIPT, fields = {}) => ({
  mechanism,
  relation,
  ...fields
})
const unavailable = (reason) => ({ status: 'unavailable', reason })

const issuesRetry = change('issues-retry', {
  behavior: 'lost-launch-recovery',
  paths: [ISSUES_RETRY]
})
const writer = change('receipt-lookup', { behavior: LAUNCH_RECEIPT, paths: [RUN_STORE] })
const writerAnswer = answered(answer('receipt-lookup', 'mapped', match('writer')))
const staleWriter = answered(
  answer(
    'receipt-lookup',
    'stale',
    match('unverified', LAUNCH_RECEIPT, { reasons: ['mapping_stale'] })
  )
)
const remote = { key: member.key, host: 'ssh:build-box' }
const remoteMap = { ...OWNERSHIP_FIXTURE_MAP, scope: { project, member: remote } }
const folderInput = { kind: 'folder-manifest', manifest: digest('5') }
const switchedInput = { ...input, head: 'b'.repeat(40) }

/** Data only, so planning, review and a later Ownership plugin run the same cases. */
export const OWNERSHIP_FIXTURES = [
  fixture(
    'retry loops proposed in Issues and Pipelines',
    [
      issuesRetry,
      change('pipelines-retry', { behavior: 'lost-launch-recovery', paths: [PIPELINES_RETRY] })
    ],
    answered(
      answer('issues-retry', 'mapped', match('competing')),
      answer('pipelines-retry', 'mapped', match('competing'))
    )
  ),
  fixture(
    'one writer with Issues as a consumer',
    [
      writer,
      change('issues-recovery', {
        behavior: 'lost-launch-recovery',
        paths: ['plugins/issues/src/workflows/workflow-providers.ts'],
        contracts: [RECEIPT_LOOKUP]
      })
    ],
    answered(
      answer('receipt-lookup', 'mapped', match('writer')),
      answer(
        'issues-recovery',
        'mapped',
        match('consumer', 'issues.reviewed-launch', { via: ['path'] }),
        match('consumer'),
        match('consumer', 'pipelines.stage-advance', { via: ['path'] })
      )
    )
  ),
  fixture(
    'new retry loop wired into a known reader',
    [
      change('issues-retry', {
        behavior: 'lost-launch-recovery',
        paths: [ISSUES_RETRY, 'plugins/issues/src/work-intents.ts']
      })
    ],
    answered(answer('issues-retry', 'mapped', match('competing')))
  ),
  fixture(
    'new retry loop wired into the writer or claiming its contract',
    [
      change('pipelines-retry', {
        behavior: 'lost-launch-recovery',
        paths: [PIPELINES_RETRY, RUN_STORE]
      }),
      change('issues-retry', {
        behavior: 'lost-launch-recovery',
        paths: [ISSUES_RETRY],
        contracts: [RECEIPT_LOOKUP]
      })
    ],
    answered(
      answer(
        'pipelines-retry',
        'mapped',
        match('writer', LAUNCH_RECEIPT, { reasons: ['unlisted_paths'] })
      ),
      answer(
        'issues-retry',
        'mapped',
        match('consumer', LAUNCH_RECEIPT, { reasons: ['unlisted_paths'] })
      )
    )
  ),
  fixture(
    'sanctioned implementation',
    [change('feed-retry', { behavior: 'lost-launch-recovery', paths: [FEED_RETRY] })],
    answered(
      answer(
        'feed-retry',
        'mapped',
        match('sanctioned', LAUNCH_RECEIPT, {
          exception: { id: 'exception:scope-feed-retry', state: 'current' }
        })
      )
    )
  ),
  fixture(
    'writer changed together with a sanctioned file',
    [change('receipt-lookup', { behavior: LAUNCH_RECEIPT, paths: [RUN_STORE, FEED_RETRY] })],
    answered(
      answer(
        'receipt-lookup',
        'mapped',
        match('writer', LAUNCH_RECEIPT, {
          reasons: [],
          exception: { id: 'exception:scope-feed-retry', state: 'current' }
        })
      )
    )
  ),
  fixture(
    'existing callers of the writers',
    [
      change('lease-handler', {
        behavior: 'workspace-lease',
        paths: [
          'plugins/workstreams/src/providers/scope-provider.ts',
          'plugins/pipelines/src/engine/pipeline-startup.ts'
        ]
      }),
      change('stage-caller', {
        behavior: 'stage-advance',
        paths: ['plugins/pipelines/src/engine/pipeline-apply-commit.ts']
      })
    ],
    answered(
      answer(
        'lease-handler',
        'mapped',
        match('consumer', 'workstreams.workspace-lease'),
        match('consumer', 'workstreams.approval-settlement', { via: ['path'] })
      ),
      answer(
        'stage-caller',
        'mapped',
        match('consumer', LAUNCH_RECEIPT, { via: ['path'] }),
        match('consumer', 'workstreams.workspace-lease', { via: ['path'] }),
        match('consumer', 'pipelines.stage-advance')
      )
    )
  ),
  fixture(
    'exception approved before the mechanism changed',
    [change('old-retry', { behavior: 'lost-launch-recovery', paths: [OLD_RETRY] })],
    answered(
      answer(
        'old-retry',
        'mapped',
        match('competing', LAUNCH_RECEIPT, {
          exception: { id: 'exception:legacy-launch-retry', state: 'outdated' }
        })
      )
    )
  ),
  fixture(
    'similar names for unrelated behavior',
    [
      change('retry-label', {
        behavior: 'launch-retry-label',
        paths: ['plugins/issues/src/ui/messages.js']
      }),
      change('workstream-receipt', {
        behavior: 'workstream-start-receipt',
        paths: ['plugins/workstreams/src/domain/coordinator-launch.ts'],
        contracts: [{ ...RECEIPT_LOOKUP, plugin: 'quirky.workstreams' }]
      })
    ],
    answered(answer('retry-label', 'unmapped'), answer('workstream-receipt', 'unmapped'))
  ),
  fixture(
    'behavior declared new',
    [
      change('run-export', {
        behavior: 'run-archive-export',
        paths: ['plugins/pipelines/src/history/run-archive-export.ts'],
        newMechanism: { rationale: 'Nothing exports archived runs today.' }
      })
    ],
    answered(answer('run-export', 'new'))
  ),
  fixture(
    'existing behavior declared new',
    [{ ...issuesRetry, newMechanism: { rationale: 'Issues should recover by itself.' } }],
    answered(answer('issues-retry', 'mapped', match('competing')))
  ),
  fixture(
    'name shared by two mechanisms',
    [change('launch-retry', { behavior: 'launch', paths: [ISSUES_RETRY] })],
    answered(
      answer(
        'launch-retry',
        'ambiguous',
        match('unverified', 'issues.reviewed-launch', { reasons: ['behavior_ambiguous'] }),
        match('unverified', LAUNCH_RECEIPT, { reasons: ['behavior_ambiguous'] })
      )
    )
  ),
  fixture(
    'named behavior with no files yet',
    [change('early-plan', { behavior: LAUNCH_RECEIPT })],
    answered(
      answer(
        'early-plan',
        'mapped',
        match('unverified', LAUNCH_RECEIPT, { reasons: ['paths_unknown'] })
      )
    )
  ),
  fixture(
    'unplanned files in a diff',
    [
      change('touches-owner', { paths: ['plugins/workstreams/src/providers/scope-lease-ops.ts'] }),
      change('touches-nothing-mapped', { paths: ['docs/STYLEGUIDE.md'] })
    ],
    answered(
      answer('touches-owner', 'mapped', match('writer', 'workstreams.workspace-lease')),
      answer('touches-nothing-mapped', 'unmapped')
    )
  ),
  fixture('owning module renamed since the review', [writer], staleWriter, {
    snapshot: {
      input,
      files: { ...files, [RUN_STORE]: null, [RENAMED_RUN_STORE]: files[RUN_STORE] }
    }
  }),
  fixture(
    'mapping reviewed again after the rename',
    [{ ...writer, paths: [RENAMED_RUN_STORE] }],
    writerAnswer,
    {
      map: withMechanism(OWNERSHIP_FIXTURE_MAP, LAUNCH_RECEIPT, (entry) => ({
        ...entry,
        authority: {
          ...entry.authority,
          modules: entry.authority.modules.map((module) =>
            module.path === RUN_STORE ? { ...module, path: RENAMED_RUN_STORE } : module
          )
        }
      })),
      snapshot: {
        input,
        files: { ...files, [RUN_STORE]: null, [RENAMED_RUN_STORE]: files[RUN_STORE] }
      }
    }
  ),
  fixture('checkout switched to a revision with another owner file', [writer], staleWriter, {
    query: { input: switchedInput },
    snapshot: { input: switchedInput, files: { ...files, [RUN_STORE]: digest('9') } }
  }),
  fixture(
    'plan written for the revision before the switch',
    [writer],
    unavailable('input_changed'),
    {
      snapshot: { input: switchedInput, files }
    }
  ),
  fixture('evidence the host never read', [writer], staleWriter, {
    snapshot: { input, files: {} }
  }),
  fixture(
    'contract version the map does not cover',
    [change('issues-recovery', { contracts: [{ ...RECEIPT_LOOKUP, version: 2 }] })],
    answered(
      answer(
        'issues-recovery',
        'stale',
        match('unverified', LAUNCH_RECEIPT, { reasons: ['contract_version_changed'] })
      )
    )
  ),
  fixture(
    'lost remote grant',
    [writer],
    { status: 'denied' },
    {
      query: { member: remote },
      map: remoteMap,
      grant: null
    }
  ),
  fixture('remote member after a reconnect', [writer], writerAnswer, {
    query: { member: remote },
    map: remoteMap,
    grant: { ...grant, id: 'grant-2', members: [remote] }
  }),
  fixture(
    'same checkout on an ungranted host',
    [writer],
    { status: 'denied' },
    {
      query: { member: remote },
      map: remoteMap
    }
  ),
  fixture(
    'project outside the grant',
    [writer],
    { status: 'denied' },
    {
      query: { project: 'other/private' }
    }
  ),
  fixture('granted project without a map of its own', [writer], unavailable('map_unavailable'), {
    query: { project: 'other/private' },
    grant: { ...grant, project: 'other/private' }
  }),
  fixture('folder workspace', [writer], writerAnswer, {
    query: { input: folderInput },
    snapshot: { input: folderInput, files }
  }),
  fixture('unreadable workspace', [writer], unavailable('snapshot_unavailable'), {
    snapshot: { input: { kind: 'unavailable', reason: 'dirty_content_unknown' }, files }
  }),
  fixture('pilot turned off', [writer], unavailable('map_unavailable'), { map: null }),
  fixture('newer query version', [writer], unavailable('unsupported_version'), {
    query: { version: 2 }
  }),
  fixture(
    'path outside the repository',
    [{ ...writer, paths: ['../other/secret.ts'] }],
    unavailable('malformed_query')
  )
]
