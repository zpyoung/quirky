const digest = (character) => character.repeat(64)

function sampleMechanism(id, { behavior, aliases, modules, provider = null, readers }) {
  const [domain, name] = id.split('.')
  return {
    id,
    domain,
    revision: 1,
    behavior,
    aliases,
    authority: {
      modules: Object.entries(modules).map(([path, character]) => ({
        path,
        declares: ['sampleOwner'],
        digest: digest(character)
      })),
      provider: provider && { plugin: `quirky.${domain}`, version: 1, operations: provider }
    },
    readers: Object.entries(readers).map(([reader, paths]) => ({ domain: reader, paths })),
    constraints: [],
    reviewRule: { id: `rule:${name}`, text: 'Sample rule.' },
    exceptions: []
  }
}

/** Sample data only: no file or digest here describes a real checkout. */
export const SAMPLE_OWNERSHIP_MAP = {
  version: 1,
  id: 'sample-plugins',
  revision: 1,
  sourceRevision: 'a'.repeat(40),
  scope: { project: 'sample/plugins', member: { key: 'plugins', host: 'local' } },
  mechanisms: [
    sampleMechanism('issues.reviewed-launch', {
      behavior: 'Send an approved workflow step once per attempt',
      aliases: ['launch', 'launch-intent'],
      modules: { 'plugins/issues/src/workflows/workflow-launch-reconcile.ts': '1' },
      readers: { issues: ['plugins/issues/src/workflows/workflow-engine.ts'] }
    }),
    sampleMechanism('pipelines.launch-receipt', {
      behavior: 'Say whether a launch already happened, by its operation ID',
      aliases: ['launch', 'lost-launch-recovery'],
      modules: {
        'plugins/pipelines/src/engine/run-store.ts': '2',
        'plugins/pipelines/src/worker-providers.ts': '3'
      },
      provider: ['operations.get'],
      readers: {
        issues: [
          'plugins/issues/src/workflows/workflow-providers.ts',
          'plugins/issues/src/work-intents.ts'
        ],
        pipelines: ['plugins/pipelines/src/engine/pipeline-engine.ts']
      }
    }),
    sampleMechanism('workstreams.workspace-lease', {
      behavior: 'Grant and release the exclusive lease on a workspace',
      aliases: ['workspace-lease'],
      modules: { 'plugins/workstreams/src/providers/scope-lease-ops.ts': '4' },
      provider: ['scope.acquire'],
      readers: {
        pipelines: [
          'plugins/pipelines/src/engine/pipeline-startup.ts',
          'plugins/pipelines/src/engine/pipeline-apply-commit.ts'
        ],
        workstreams: ['plugins/workstreams/src/providers/scope-provider.ts']
      }
    }),
    sampleMechanism('workstreams.approval-settlement', {
      behavior: 'Record the answer to a decision',
      aliases: ['approval-settlement'],
      modules: { 'plugins/workstreams/src/domain/workstream-decisions.ts': '6' },
      provider: ['scope.changes'],
      readers: { workstreams: ['plugins/workstreams/src/providers/scope-provider.ts'] }
    }),
    sampleMechanism('pipelines.stage-advance', {
      behavior: 'Close a stage and open the next one',
      aliases: ['stage-advance'],
      modules: { 'plugins/pipelines/src/engine/stage-transitions.ts': '7' },
      provider: ['runs.get'],
      readers: {
        issues: ['plugins/issues/src/workflows/workflow-providers.ts'],
        pipelines: ['plugins/pipelines/src/engine/pipeline-apply-commit.ts']
      }
    })
  ]
}
