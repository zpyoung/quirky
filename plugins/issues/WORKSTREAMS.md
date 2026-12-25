# Workstreams v1 requests from Issues

This describes the consumer contract for #1059. The tests use fixtures. Repeat them
with the installed providers before cutting over. See `quirky-plugin.json`,
`src/work-intents.ts`, and `src/workflows/workflow-providers.ts` for the declarations
and executable schemas.

Every call uses the host's authenticated request channel, version 1, provider
`quirky.workstreams`, and one approved project key. Verify caller and project on the
owner, check current grants, and verify workspace membership there. Never derive
authority from the brief, tracker reference, label, hash or stored history. Persist the
operation and its outcome keyed by caller, project and operation ID. Reject reuse with
a different payload. No cross-plugin call runs inside an Issues write transaction.

## Start from an issue

- `work.create` accepts `{operationId, workspace, brief, tracker, approval}`. The
  tracker is `{namespace: "quirky.issues", projectKey, uid, id, revision}`. The brief
  is the reviewed title with control and format characters replaced, at most 300
  characters. Approval carries `{subject, digest, expiresAt}` for this exact intent.
- `operations.get` accepts `{operationId}`. Both calls return
  `{operationId, status: "committed", reference}` with a stable opaque string of
  1–512 characters, or `{operationId, status}` with `pending`, `missing` or `refused`.
  Reserve refusal for a definitive rejection before any side effect. Missing or
  uncertain results keep the reservation and require lookup. Do not dispatch again.

## Start from an approved workflow

- `workflows.catalog({})` returns `{workstreams, repos, agent, model, branchPrefix}`.
  Each workstream supplies `{id, name, archived}`. Repositories supply
  `{id, label, baseRef}`. The agent, model and base ref can be null. Ordinary creation
  and feeding a task work independently of the Pipelines library.
- `workflows.find({stepKey})` looks up the last allocated attempt. Return
  `{state: "none"}` only when no attempt exists, `{state: "unknown", reason}` when
  uncertain, or `{state, attempt, resource}` for `incomplete`, `live` or `ended`.
  Ended results also include `status` in the format below. Issues accepts and ignores
  a `status` on the other two.
- `workflows.launch` receives `{operationId, origin, plan, intent, brief, tracker}`. The
  provider's schema is strict. The plan has `action` and, when they are set,
  `workstreamId`, `orchestratorAgent`, `orchestratorModel`, `repoId` and `baseRef`,
  never null. Without a `baseRef`, start from the repository's default branch. The
  intent is `{title}`, at most 180 characters. A Workstream can't run a
  pipeline, so Issues refuses a new Workstream that selects one. The origin contains
  `{stepKey, attempt, lineage}`. The step key is the run ID and step ID separated by
  a slash. Attempts start at one. The operation ID is stable for the project, step
  key and attempt.
- `workflows.resume` receives `{operationId, origin, plan, resource}` for the same
  incomplete allocation. Resume that allocation only. Launch and resume return
  `{status: "started", resource}` or `{status: "refused", code, reason}` before effects.
- `workflows.status({resource})` returns `{state: "running", attention}`,
  `{state: "done", prUrl}`, `{state: "failed", reason}` or `{state: "gone"}`.
  Attention and PR URL can be null.

A new Workstream returns `{kind: "workstream", workstreamId, label}`. A task returns
`{kind: "todo", workstreamId, todoId, label}` for the selected Workstream. IDs have
1–180 characters without whitespace or control and format characters. Labels can
change and have at most 300 characters. Issues stores the provider and identity
without the label in the work link. Only an ended earlier attempt permits launching
a later attempt. An unexpected resource or attempt leaves the step reconciling.
