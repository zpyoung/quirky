import { DEFINITION_CHANGE_TOOLS } from './worker-definition-tools'
import { STAGE_BEHAVIOR_DEFINITION } from './stage-behavior'
import { STAGE_TOOL_DEFINITIONS } from './stage-tools'

const EXPECTED_REVISION_INPUT = {
  type: 'number',
  description:
    'The recovery.revision you read with runs_get. If the run has changed since, nothing happens. Leave it out to act on the run as it is now.'
}

const LAUNCH_INPUT = {
  type: 'string',
  description:
    'The launch ID from your brief, if it has one. A one-off stage agent cannot hand over without it.'
}

export const PIPELINE_TOOL_DEFINITIONS = [
  {
    name: 'definitions_list',
    description:
      'List pipeline definitions in the approved project, with the problems that stop an invalid one from starting.',
    inputSchema: { type: 'object', properties: { includeArchived: { type: 'boolean' } } }
  },
  {
    name: 'definitions_get',
    description:
      'Get a pipeline definition: its YAML, revision and problems, and an explanation with the agents, skills, commands, inputs and defaults it resolves to.',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }
  },
  {
    name: 'definitions_revisions',
    description: 'List immutable revisions of a pipeline definition.',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }
  },
  ...DEFINITION_CHANGE_TOOLS,
  {
    name: 'runs_list',
    description: 'List pipeline runs and cost summaries.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['running', 'completed', 'stopped'] },
        oneOffOnly: { type: 'boolean' }
      }
    }
  },
  {
    name: 'runs_get',
    description:
      'Inspect stage timing, gate checks, decisions and cost breakdown of a run. recovery says why it is waiting, recovering or uncertain, and which actions are safe.',
    inputSchema: {
      type: 'object',
      required: ['runId'],
      properties: { runId: { type: 'string' } }
    }
  },
  {
    name: 'runs_rechecks',
    description:
      'List the checks a run repeated for later stages, why, what they found and took, and what its approved requirements stand at. Pass the returned cursor for the next page.',
    inputSchema: {
      type: 'object',
      required: ['runId'],
      properties: { runId: { type: 'string' }, cursor: { type: 'string' } }
    }
  },
  {
    name: 'rechecks_report',
    description:
      'Compare what repeating checks and reviews took for each repair strategy, and runs with a recheck policy against runs without one. Covers the newest 100 runs unless runIds are given.',
    inputSchema: {
      type: 'object',
      properties: { runIds: { type: 'array', items: { type: 'string' }, maxItems: 100 } }
    }
  },
  {
    name: 'runs_apply',
    description:
      "Apply a pipeline to an active workstream. Set scopeId to the workstream's id. Reuse operationId when retrying.",
    inputSchema: {
      type: 'object',
      required: ['operationId', 'scopeId', 'pipelineId'],
      properties: {
        operationId: { type: 'string' },
        scopeId: {
          type: 'string',
          description:
            "The workstream's id from quirky.workstreams workstreams_list or workstreams_show, not a workspace id."
        },
        pipelineId: { type: 'string' }
      }
    }
  },
  {
    name: 'one_off_preflight',
    description: 'Check workspace state, dirty files, live agents, and eligible pipelines.',
    inputSchema: {
      type: 'object',
      required: ['workspaceId'],
      properties: { workspaceId: { type: 'string' }, hostId: { type: 'string' } }
    }
  },
  {
    name: 'one_off_start',
    description: 'Start a one-off pipeline run on an approved workspace.',
    inputSchema: {
      type: 'object',
      required: ['operationId', 'workspaceId', 'pipelineId', 'goal'],
      properties: {
        operationId: { type: 'string' },
        workspaceId: { type: 'string' },
        hostId: { type: 'string' },
        pipelineId: { type: 'string' },
        goal: { type: 'string' }
      }
    }
  },
  {
    name: 'stage_advance',
    description: 'Request verification and advancement of the current pipeline stage.',
    inputSchema: {
      type: 'object',
      required: ['runId', 'stageId'],
      properties: {
        runId: { type: 'string' },
        stageId: { type: 'string' },
        launch: LAUNCH_INPUT,
        handoffNote: {
          type: 'string',
          description:
            'What this stage produced, in a sentence or two. The owner reads it on the approval card.'
        },
        handoffId: {
          type: 'string',
          description:
            'The handoffId your instructions gave you, if any. An agent that was replaced is told its result came too late.'
        },
        testCommand: {
          type: 'string',
          description:
            "The command that runs only the reproduction test, from the repository root of a clean checkout without installed dependencies, so include any install step. Required with testFile when the stage's check is test-fails-now, such as Reproduce, or when it is fails-at-base-passes-now and no earlier stage locked a test."
        },
        testFile: {
          type: 'string',
          description:
            "The reproduction test file's path from the repository root. Quirky keeps a copy, so later checks run this version."
        },
        memberKey: {
          type: 'string',
          description: 'The workspace that holds the test, when the workstream has several.'
        },
        expectedRevision: EXPECTED_REVISION_INPUT
      }
    }
  },
  {
    name: 'stage_verdict',
    description:
      "Record a reviewer's pass or fail for a stage whose gate is a review, such as Tech spec or Review, then call stage_advance. Only the reviewer records it, never the agent that wrote the work. Commit the reviewed work first: a pass counts for each workspace's current commit and is void once it changes.",
    inputSchema: {
      type: 'object',
      required: ['runId', 'stageId', 'status', 'summary'],
      properties: {
        runId: { type: 'string' },
        stageId: { type: 'string' },
        launch: LAUNCH_INPUT,
        status: { type: 'string', enum: ['pass', 'fail'] },
        summary: { type: 'string', description: 'What the reviewer found, in a sentence or two.' },
        findings: {
          type: 'array',
          items: {
            anyOf: [
              { type: 'string' },
              {
                type: 'object',
                required: ['id'],
                additionalProperties: false,
                properties: {
                  id: {
                    type: 'string',
                    description:
                      'Letters, digits and : . _ - only. Use the same id when the problem is still there in a later review.'
                  },
                  title: { type: 'string' },
                  expected: { type: 'string', description: 'What should happen.' },
                  observed: { type: 'string', description: 'What happens instead.' },
                  reproduction: { type: 'string', description: 'How to see it.' },
                  evidence: { type: 'string', description: 'Files, lines or output that show it.' },
                  criterion: {
                    type: 'string',
                    description: 'ID of the approved requirement it breaks, if any.'
                  }
                }
              }
            ]
          },
          description:
            'The problems found, for a fail: short names, or objects with what was expected and seen.'
        },
        memberKey: {
          type: 'string',
          description: 'Only this workspace of the workstream. Leave out to cover all of them.'
        },
        reviewedCommit: {
          type: 'string',
          description:
            'The full ID of the commit you reviewed, for one Git workspace. A pass is void if the workspace has moved on from it.'
        },
        handoffId: {
          type: 'string',
          description: 'The handoffId your instructions gave you, if any.'
        }
      }
    }
  },
  STAGE_BEHAVIOR_DEFINITION,
  ...STAGE_TOOL_DEFINITIONS,
  {
    name: 'runs_stop',
    description: 'Stop an active pipeline or one-off run.',
    inputSchema: {
      type: 'object',
      required: ['runId'],
      properties: { runId: { type: 'string' }, expectedRevision: EXPECTED_REVISION_INPUT }
    }
  },
  {
    name: 'runs_recover',
    description:
      "Check one waiting item of a run again: an unconfirmed agent start, a question that wasn't delivered or read back, or a workspace that is still held. It repeats the same saved operation and never starts a second one. Read the run with runs_get first and pass the item's id and version from recovery.items. The answer always carries the current state. Only a person can retry a check, and runs_stop stops a run.",
    inputSchema: {
      type: 'object',
      required: ['runId', 'itemId', 'version', 'action'],
      properties: {
        runId: { type: 'string' },
        itemId: { type: 'string' },
        version: { type: 'string' },
        action: { type: 'string', enum: ['reconcile', 'retry'] }
      }
    }
  }
]
