import { z } from 'zod'
import { attachMemberArgs, createWorkstreamArgs, setTrackerArgs } from './workstream-tool-inputs'

export const WORKSTREAM_TOOL_CATALOG = {
  skill: {
    name: 'quirky-workstreams',
    instructions:
      'Create and inspect workstreams, start their coordinator with launchOrchestrator, and maintain todos, activity and summaries. When work is for a filed issue, read that issue and pass its tracker identity to workstreams_create. If a known issue already has a workstream with tracker null, verify the issue identity and repair it with workstreams_tracker_set before reporting progress. Do not file another issue or infer a link from a title alone. After creating worktrees or starting agents with the CLI, call workstreams_member_attach with the workstream id, current expectedRevision, workspace identity, repoId, branch and worker session identities. Do this for every worker, including reviewers started later. CLI launches alone do not register workstream progress. List and show return progress checked from live workspaces, PRs/MRs and sessions; join it to members by memberKey and sessions by sessionId. Use progress for current agent state and waitingReason; a saved summary or orchestratorSessionId does not prove work is running. Completed tracked work is automatically archived without deleting workspaces or stopping agents. Keep tasks updated and attach every work workspace so completion can be verified. Unavailable progress is unknown, not finished. Creation returns before the coordinator finishes starting, so orchestratorSessionId is null during startup. Use workstreams_show with the created workstream id to read orchestratorSessionId before messaging the coordinator. If the workstream is stopped, read stopReason and offer workstreams_restart with its current revision. Use workstreams_close_preview then workstreams_close_commit to close it instead; leave removeMemberKeys empty to preserve all workspaces. From a paired device, workstreams_close_commit closes nothing itself: it asks the owner in Needs you and returns a status. Tell the person it waits for the owner, and read the outcome later with workstreams_show in decisions[].closeRequest.'
  },
  tools: [
    {
      name: 'workstreams_list',
      description:
        'List workstreams with linked issues, saved summaries and live workspace, PR/MR and agent progress. Optional archive and search filters.',
      inputSchema: {
        type: 'object',
        properties: {
          archived: { type: 'boolean' },
          query: { type: 'string' }
        }
      }
    },
    {
      name: 'workstreams_show',
      description:
        'Show a workstream with its linked issue, todos, decisions, saved summary and live workspace, PR/MR and agent progress.',
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string' } }
      }
    },
    {
      name: 'workstreams_create',
      description:
        'Create a workstream with home docs and optional members. initialRepos creates a worktree in each repo on this host; pass existing worktrees or folders, including remote ones, in attachedWorkspaces. A repo whose worktree cannot be created is left out: compare members with your request and read the reason in the returned activity. For work on an existing issue, pass tracker from the issue result (namespace, projectKey, uid, id, revision); a name or goal mentioning the issue does not link it. Set launchOrchestrator to start its coordinator; reuse operationId when retrying. Returns before startup finishes: orchestratorSessionId is null while starting. Read workstreams_show for the session ID or stopReason if stopped.',
      inputSchema: z.toJSONSchema(createWorkstreamArgs, { io: 'input' })
    },
    {
      name: 'workstreams_restart',
      description:
        'Restart a stopped workstream, or an active workstream whose coordinator has ended or is missing, including after Reopen, with its saved goal. Also starts the first coordinator of a workstream created with launchOrchestrator false. Read workstreams_show first and pass its revision as expectedRevision. Stops and verifies the previous coordinator before launching one replacement. Refuses while a coordinator is running or starting, when the old agent cannot be checked, or after three attempts. Do not create another workstream just because startup failed.',
      inputSchema: {
        type: 'object',
        required: ['id', 'expectedRevision'],
        properties: { id: { type: 'string' }, expectedRevision: { type: 'integer', minimum: 1 } }
      }
    },
    {
      name: 'workstreams_member_attach',
      description:
        'Attach an existing CLI-created worktree or folder and its already-started worker sessions to a workstream. Read workstreams_show for expectedRevision. Include repoId and branch for PR/MR progress. Open agents in that workspace are discovered from the project session directory; optionally include workers with sessionId and agent to retain agents that have already ended or are remote. Repeat after starting agents later on the same workspace; existing members and sessions are not duplicated. If startedAt is unknown it defaults to registration time. This records associations; it does not launch or take ownership of the workspace or agents.',
      inputSchema: z.toJSONSchema(attachMemberArgs, { io: 'input' })
    },
    {
      name: 'workstreams_tracker_set',
      description:
        'Link an existing workstream to a verified issue, including work started by the avatar. Read the issue first and copy its tracker identity; never infer a uid from its title. Read workstreams_show for expectedRevision. This updates the workstream reference only; it does not change the issue state or start work.',
      inputSchema: z.toJSONSchema(setTrackerArgs, { io: 'input' })
    },
    {
      name: 'workstreams_todo_add',
      description: 'Add a todo item to a workstream.',
      inputSchema: {
        type: 'object',
        required: ['id', 'text'],
        properties: { id: { type: 'string' }, text: { type: 'string' } }
      }
    },
    {
      name: 'workstreams_todo_update',
      description: 'Update a todo state, text, or owner session.',
      inputSchema: {
        type: 'object',
        required: ['id', 'todoId'],
        properties: {
          id: { type: 'string' },
          todoId: { type: 'string' },
          text: { type: 'string' },
          state: { type: 'string', enum: ['open', 'in-progress', 'done'] },
          ownerSessionId: { type: 'string' }
        }
      }
    },
    {
      name: 'workstreams_milestone',
      description: 'Record a milestone or log entry in a workstream activity feed.',
      inputSchema: {
        type: 'object',
        required: ['id', 'summary'],
        properties: {
          id: { type: 'string' },
          kind: { type: 'string', enum: ['milestone', 'log', 'report', 'directive'] },
          summary: { type: 'string' }
        }
      }
    },
    {
      name: 'workstreams_decision_request',
      description: 'Request a decision from the liaison or owner. Reuse operationId when retrying.',
      inputSchema: {
        type: 'object',
        required: ['id', 'question'],
        properties: {
          id: { type: 'string' },
          question: { type: 'string' },
          operationId: { type: 'string' },
          floor: { type: 'string', enum: ['scope-change', 'irreversible'] },
          options: { type: 'array' }
        }
      }
    },
    {
      name: 'workstreams_decision_settle',
      description:
        'Settle an open workstream decision. A request to close the workstream can only be answered by the owner in Needs you.',
      inputSchema: {
        type: 'object',
        required: ['id', 'decisionId'],
        properties: {
          id: { type: 'string' },
          decisionId: { type: 'string' },
          optionId: { type: 'string' },
          text: { type: 'string' },
          precedentId: { type: 'string' }
        }
      }
    },
    {
      name: 'workstreams_decision_pass',
      description: 'Pass a decision waiting on the liaison to the owner.',
      inputSchema: {
        type: 'object',
        required: ['id', 'decisionId'],
        properties: { id: { type: 'string' }, decisionId: { type: 'string' } }
      }
    },
    {
      name: 'workstreams_rule_add',
      description: 'Add a standing rule for liaison decision handling.',
      inputSchema: {
        type: 'object',
        required: ['id', 'text'],
        properties: { id: { type: 'string' }, text: { type: 'string' } }
      }
    },
    {
      name: 'workstreams_summary_set',
      description: 'Update the 3-part workstream summary (stand, next, risks).',
      inputSchema: {
        type: 'object',
        required: ['id', 'stand', 'next', 'reason'],
        properties: {
          id: { type: 'string' },
          stand: { type: 'string' },
          next: { type: 'string' },
          risks: { type: 'string' },
          reason: { type: 'string' }
        }
      }
    },
    {
      name: 'workstreams_close_preview',
      description: 'Generate a safety-checked close preview with per-member Git evidence.',
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string' } }
      }
    },
    {
      name: 'workstreams_close_commit',
      description:
        'Commit a safe close using a fresh preview ID and selected owned member removals. From an agent on a paired device this asks the owner in Needs you and closes nothing by itself. It returns { status, closed, decisionId, reason, message }, where status is waiting_for_owner, approved, declined, closed, partly_closed, not_closed or withdrawn. Asking again while the owner has not answered returns the same question. If a member or a checkout to delete changed before the close runs, nothing is closed and reason says what changed. When the host cannot ask the owner, it is refused with owner_approval_unsupported.',
      inputSchema: {
        type: 'object',
        required: ['id', 'previewId'],
        properties: {
          id: { type: 'string' },
          previewId: { type: 'string' },
          removeMemberKeys: { type: 'array', items: { type: 'string' } }
        }
      }
    },
    {
      name: 'workstreams_reopen',
      description: 'Reopen an archived normal workstream at a new lifecycle epoch.',
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string' } }
      }
    }
  ]
}
