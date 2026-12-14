import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { serializeWorkflow } from '../../../../shared/issues/workflows/workflow-yaml'
import { HUMAN, QUIRKY_KEY, QUIRKY_TARGET, UNKNOWN_AGENT } from '../../../issues/issues-fixtures'
import {
  bugFixAt,
  hotBugs,
  workflowHarness,
  type WorkflowHarness
} from '../../../issues/workflows/workflow-engine-fixtures'
import { projectDirectoryName } from '../../../issues/workflows/workflow-file-store'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import type { RpcRequest, RpcResponse } from '../core'
import { RpcDispatcher } from '../dispatcher'
import type { RpcDispatchStreamingOptions } from '../dispatcher-stream-options'
import { DESKTOP_RPC_CALLER } from '../rpc-caller-identity'

// the production dispatcher and admission with only the workflow methods registered
vi.mock('./index', async () => ({
  ALL_RPC_METHODS: (await import('./issue-workflows')).ISSUE_WORKFLOW_METHODS
}))

const DESKTOP_UI: RpcDispatchStreamingOptions = { caller: DESKTOP_RPC_CALLER }
// a plain script reaches the socket with no declared client: local-cli
const LOCAL_CLI: RpcDispatchStreamingOptions = {}
// a paired desktop or web client acting for you: a person's device, but not the phone app
const RUNTIME_PAIRED: RpcDispatchStreamingOptions = {
  pairedDeviceId: 'device-desktop',
  clientKind: 'runtime'
}

const WORKFLOW = 'hot-bugs'
const HOT_BUGS_YAML = serializeWorkflow(hotBugs())
const RAISED_CAP_YAML = serializeWorkflow(hotBugs({ maxActive: 2 }))

const tempDirectories: string[] = []

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map((dir) => rm(dir, { recursive: true })))
})

/** A host whose workflow methods run over a real engine, with callers told apart by their transport. */
function workflowHost() {
  const workflows: WorkflowHarness = workflowHarness()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission and the workflow handlers read only these runtime members.
  const runtime = {
    getRuntimeId: () => 'runtime-test',
    machineNameReady: async () => {},
    getStatus: () => ({ machineName: 'build-box' }),
    registerSubscriptionCleanup: () => {},
    requireIssuesService: () => workflows.service,
    getIssueWorkflowEngine: () => workflows.engine,
    resolveIssueActor: async (source: { caller?: { kind: string } }) =>
      source.caller?.kind === 'desktop' || source.caller?.kind === 'paired-device'
        ? HUMAN
        : UNKNOWN_AGENT
  } as unknown as QuirkyRuntimeService
  const dispatcher = new RpcDispatcher({ runtime })
  const call = (method: string, params: object, transport: RpcDispatchStreamingOptions) => {
    const request: RpcRequest = { id: 'rpc_1', authToken: 'token', method, params }
    return dispatcher.dispatch(request, transport)
  }
  const target = QUIRKY_TARGET
  return {
    workflows,
    call,
    target,
    uid: (): string => {
      const row = workflows.store
        .connection()
        .prepare('SELECT uid FROM workflows WHERE slug = ?')
        .get(WORKFLOW)
      if (typeof row?.uid !== 'string') {
        throw new Error('the workflow was never saved')
      }
      return row.uid
    },
    save: (yaml: string, transport: RpcDispatchStreamingOptions, ifRevision?: number) =>
      call(
        'issues.workflows.save',
        { target, workflow: WORKFLOW, yaml, ...(ifRevision === undefined ? {} : { ifRevision }) },
        transport
      ),
    setEnabled: (enabled: boolean, transport: RpcDispatchStreamingOptions) =>
      call('issues.workflows.setEnabled', { target, workflow: WORKFLOW, enabled }, transport)
  }
}

/** An enabled workflow with one open proposal an agent made, as a person would find it. */
async function withProposal() {
  const host = workflowHost()
  await host.save(HOT_BUGS_YAML, DESKTOP_UI)
  await host.setEnabled(true, DESKTOP_UI)
  await host.save(RAISED_CAP_YAML, LOCAL_CLI)
  const proposed = host.workflows.engine.revisions.detail(host.uid()).proposed
  if (!proposed) {
    throw new Error('expected the agent save to leave a proposal')
  }
  return { ...host, rev: proposed.rev, contentHash: proposed.contentHash }
}

const PreviewResult = z.object({
  workflowRev: z.number(),
  items: z.array(
    z.object({
      issueId: z.string(),
      matchesNow: z.boolean(),
      startable: z.boolean(),
      stepId: z.string().nullable(),
      plan: z.object({ hash: z.string() }).nullable()
    })
  ),
  capSummary: z.object({ workflowActive: z.number(), workflowMax: z.number() })
})

function resultOf(response: RpcResponse): unknown {
  if (!response.ok) {
    throw new Error(`expected a success, got ${response.error.code}`)
  }
  return response.result
}

describe('issues.workflows.save and setEnabled', () => {
  it('goes live at once for a person, and a create or a save to a disabled workflow never waits for review', async () => {
    const host = workflowHost()

    const created = await host.save(HOT_BUGS_YAML, LOCAL_CLI)
    const enabled = await host.setEnabled(true, DESKTOP_UI)
    const edited = await host.save(RAISED_CAP_YAML, DESKTOP_UI)

    expect(created).toMatchObject({
      ok: true,
      result: { status: 'saved', workflow: { slug: WORKFLOW, enabled: false, liveRev: 1 } }
    })
    expect(enabled).toMatchObject({ ok: true, result: { workflow: { enabled: true } } })
    expect(edited).toMatchObject({
      ok: true,
      result: { status: 'saved', workflow: { liveRev: 2, proposedRev: null } }
    })
  })

  it('turns an agent save to an enabled workflow into a proposal that does not run yet', async () => {
    const { workflows, uid, call, target } = await withProposal()

    const detail = workflows.engine.revisions.detail(uid())
    const again = await call('issues.workflows.get', { target, workflow: WORKFLOW }, LOCAL_CLI)

    expect(detail).toMatchObject({ liveRev: 1, proposedRev: 2, proposed: { rev: 2 } })
    expect(again).toMatchObject({ ok: true, result: { workflow: { liveRev: 1, proposedRev: 2 } } })
  })

  it('turns an agent enable, or a runtime-paired client enable, into a proposal', async () => {
    const host = workflowHost()
    await host.save(HOT_BUGS_YAML, DESKTOP_UI)

    const byAgent = await host.setEnabled(true, LOCAL_CLI)
    const byRuntimeClient = await host.setEnabled(true, RUNTIME_PAIRED)

    expect(byAgent).toMatchObject({
      ok: true,
      result: {
        status: 'proposed',
        workflow: { enabled: false, proposed: { proposesEnable: true } }
      }
    })
    expect(byRuntimeClient).toMatchObject({ ok: true, result: { status: 'proposed' } })
  })

  it('refuses a save based on a revision that is no longer the live one', async () => {
    const host = workflowHost()
    await host.save(HOT_BUGS_YAML, DESKTOP_UI)
    await host.save(RAISED_CAP_YAML, DESKTOP_UI)

    const stale = await host.save(HOT_BUGS_YAML, DESKTOP_UI, 1)
    const current = await host.save(HOT_BUGS_YAML, DESKTOP_UI, 2)

    expect(stale).toMatchObject({
      ok: false,
      error: { code: 'conflict', data: { reason: 'stale_revision' } }
    })
    expect(current).toMatchObject({ ok: true, result: { status: 'saved' } })
  })

  it('compares ifRevision with the live revision even when a newer proposal exists', async () => {
    const { save } = await withProposal()

    const saved = await save(HOT_BUGS_YAML, DESKTOP_UI, 1)

    expect(saved).toMatchObject({ ok: true, result: { status: 'saved', workflow: { liveRev: 3 } } })
  })

  it('refuses a draft the host would not accept, with each problem located', async () => {
    const host = workflowHost()

    const refused = await host.save('steps: [', LOCAL_CLI)

    expect(refused).toMatchObject({
      ok: false,
      error: {
        code: 'invalid_argument',
        data: {
          problems: expect.arrayContaining([expect.objectContaining({ code: 'yaml_syntax' })])
        }
      }
    })
  })
})

describe('issues.workflows.review', () => {
  it('refuses an agent and a runtime-paired client, so no one but a person decides a proposal', async () => {
    const { call, target, rev, contentHash, workflows, uid } = await withProposal()
    const params = { target, workflow: WORKFLOW, rev, contentHash, decision: 'accept' }

    const byScript = await call('issues.workflows.review', params, LOCAL_CLI)
    const byRuntimeClient = await call('issues.workflows.review', params, RUNTIME_PAIRED)

    for (const refused of [byScript, byRuntimeClient]) {
      expect(refused).toMatchObject({
        ok: false,
        error: { code: 'unauthorized', data: { reason: 'caller_not_allowed' } }
      })
    }
    expect(workflows.engine.revisions.detail(uid()).liveRev).toBe(1)
  })

  it('lets the desktop accept the proposal it was shown, and only that text', async () => {
    const { call, target, rev, contentHash, workflows, uid } = await withProposal()

    const changed = await call(
      'issues.workflows.review',
      { target, workflow: WORKFLOW, rev, contentHash: 'not-what-was-shown', decision: 'accept' },
      DESKTOP_UI
    )
    const accepted = await call(
      'issues.workflows.review',
      { target, workflow: WORKFLOW, rev, contentHash, decision: 'accept' },
      DESKTOP_UI
    )

    expect(changed).toMatchObject({
      ok: false,
      error: { code: 'conflict', data: { reason: 'proposal_changed' } }
    })
    expect(accepted).toMatchObject({
      ok: true,
      result: { workflow: { liveRev: rev, proposedRev: null } }
    })
    expect(workflows.engine.revisions.detail(uid()).liveRev).toBe(rev)
  })
})

describe('issues.workflows.settings.set', () => {
  it('lets only a person pause automation or change the host limit', async () => {
    const { call } = workflowHost()

    const byScript = await call('issues.workflows.settings.set', { paused: true }, LOCAL_CLI)
    const byRuntimeClient = await call(
      'issues.workflows.settings.set',
      { hostMaxActive: 9 },
      RUNTIME_PAIRED
    )
    const byDesktop = await call(
      'issues.workflows.settings.set',
      { paused: true, hostMaxActive: 9 },
      DESKTOP_UI
    )

    for (const refused of [byScript, byRuntimeClient]) {
      expect(refused).toMatchObject({
        ok: false,
        error: { code: 'unauthorized', data: { reason: 'caller_not_allowed' } }
      })
    }
    expect(byDesktop).toMatchObject({
      ok: true,
      result: { settings: { paused: true, hostMaxActive: 9 } }
    })
  })
})

describe('what agents may do', () => {
  it('lets an agent approve the offer it names, and archive a workflow', async () => {
    const host = workflowHost()
    const { workflows } = host
    workflows.saveWorkflow(hotBugs())
    const issue = await workflows.fileIssue('Lock leak', { priority: 'urgent' })
    await workflows.settle()
    const run = workflows.runOf(issue.id)
    const offer = workflows.engine.runSummary(run.id).offer

    const approved = await host.call(
      'issues.workflows.runs.approve',
      { offerId: offer?.id ?? '' },
      LOCAL_CLI
    )
    await workflows.settle()
    const archived = await host.call(
      'issues.workflows.archive',
      { target: host.target, workflow: WORKFLOW },
      LOCAL_CLI
    )

    expect(approved).toMatchObject({ ok: true, result: { run: { id: run.id } } })
    expect(workflows.launchers.worktreeRun.launched).toEqual([`${run.id}/fix`])
    expect(archived).toMatchObject({
      ok: true,
      result: { status: 'saved', workflow: { enabled: false, archivedAt: expect.any(Number) } }
    })
  })

  it('refuses an approval of an offer a newer plan replaced, and tells the caller why', async () => {
    const host = workflowHost()
    const { workflows } = host
    workflows.saveWorkflow(hotBugs())
    const issue = await workflows.fileIssue('Lock leak', { priority: 'urgent' })
    await workflows.settle()
    const stale = workflows.engine.runSummary(workflows.runOf(issue.id).id).offer
    workflows.changePipeline(bugFixAt('rev 2'))
    await workflows.settle()

    const approved = await host.call(
      'issues.workflows.runs.approve',
      { offerId: stale?.id ?? '' },
      LOCAL_CLI
    )

    expect(approved).toMatchObject({
      ok: false,
      error: { code: 'conflict', data: { reason: 'offer_superseded' } }
    })
    expect(workflows.launchers.worktreeRun.launched).toEqual([])
  })
})

describe('previewing and starting runs by hand', () => {
  async function previewedIssue() {
    const host = workflowHost()
    host.workflows.saveWorkflow(hotBugs())
    const issue = await host.workflows.fileIssue('Typo in the docs', { priority: 'low' })
    const preview = await host.call(
      'issues.workflows.preview',
      { target: host.target, workflow: WORKFLOW, issues: [issue.id] },
      LOCAL_CLI
    )
    return { ...host, issue, preview: PreviewResult.parse(resultOf(preview)) }
  }

  it('previews an issue the trigger does not match and starts the run it previewed', async () => {
    const { call, target, issue, preview, workflows } = await previewedIssue()
    const [item] = preview.items

    const started = await call(
      'issues.workflows.runs.start',
      {
        target,
        workflow: WORKFLOW,
        workflowRev: preview.workflowRev,
        items: [{ issue: issue.id, stepId: item.stepId, planHash: item.plan?.hash ?? null }]
      },
      LOCAL_CLI
    )

    expect(item).toMatchObject({ issueId: issue.id, matchesNow: false, startable: true })
    expect(preview.capSummary).toMatchObject({ workflowMax: 1, workflowActive: 0 })
    expect(started).toMatchObject({
      ok: true,
      result: { runs: [{ issueId: issue.id, origin: 'manual' }] }
    })
    expect(workflows.allRuns()).toHaveLength(1)
  })

  it('starts nothing when the previewed plan, step or revision changed', async () => {
    const { call, target, issue, preview, workflows } = await previewedIssue()
    const [item] = preview.items
    const start = (overrides: {
      workflowRev?: number
      stepId?: string | null
      planHash?: string
    }) =>
      call(
        'issues.workflows.runs.start',
        {
          target,
          workflow: WORKFLOW,
          workflowRev: overrides.workflowRev ?? preview.workflowRev,
          items: [
            {
              issue: issue.id,
              stepId: overrides.stepId === undefined ? item.stepId : overrides.stepId,
              planHash: overrides.planHash ?? item.plan?.hash ?? null
            }
          ]
        },
        LOCAL_CLI
      )

    const responses = [
      await start({ planHash: 'not-the-previewed-hash' }),
      await start({ stepId: null }),
      await start({ workflowRev: preview.workflowRev + 1 })
    ]

    for (const response of responses) {
      expect(response).toMatchObject({
        ok: false,
        error: { code: 'conflict', data: { reason: 'preview_stale' } }
      })
    }
    expect(workflows.allRuns()).toEqual([])
  })

  it('lists the issues the live trigger matches now', async () => {
    const host = workflowHost()
    host.workflows.saveWorkflow(hotBugs(), { enable: false })
    const hot = await host.workflows.fileIssue('Lock leak', { priority: 'urgent' })
    await host.workflows.fileIssue('Typo in the docs', { priority: 'low' })

    const matches = await host.call(
      'issues.workflows.matches',
      { target: host.target, workflow: WORKFLOW },
      LOCAL_CLI
    )

    expect(matches).toMatchObject({ ok: true, result: { workflowRev: 1, issues: [hot.id] } })
  })
})

describe('issues.workflows.validate', () => {
  it('returns the problems a save would be refused for and none for a good draft', async () => {
    const { call, target } = workflowHost()

    const good = await call(
      'issues.workflows.validate',
      { target, workflow: WORKFLOW, yaml: HOT_BUGS_YAML },
      LOCAL_CLI
    )
    const bad = await call(
      'issues.workflows.validate',
      { target, workflow: WORKFLOW, yaml: 'steps: [' },
      LOCAL_CLI
    )

    expect(good).toMatchObject({ ok: true, result: { problems: [] } })
    expect(bad).toMatchObject({
      ok: true,
      result: {
        problems: expect.arrayContaining([expect.objectContaining({ code: 'yaml_syntax' })])
      }
    })
  })
})

describe('issues.workflows.get and restoreFile', () => {
  async function withFile() {
    const host = workflowHost()
    const root = await mkdtemp(join(tmpdir(), 'issue-workflow-files-'))
    tempDirectories.push(root)
    const files = host.workflows.engine.createFileStore(() => root)
    await host.save(HOT_BUGS_YAML, DESKTOP_UI)
    await files.whenIdle()
    const directory = join(root, projectDirectoryName(QUIRKY_KEY))
    return { ...host, files, directory }
  }

  it('returns the working copy, the file text while the file is invalid, and a revision on request', async () => {
    const { call, target, files, directory } = await withFile()
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, `${WORKFLOW}.yaml`), 'steps: [', 'utf8')
    await files.scan(QUIRKY_KEY)

    const working = await call('issues.workflows.get', { target, workflow: WORKFLOW }, LOCAL_CLI)
    const revision = await call(
      'issues.workflows.get',
      { target, workflow: WORKFLOW, rev: 1 },
      LOCAL_CLI
    )

    expect(working).toMatchObject({
      ok: true,
      result: { workflow: { yaml: 'steps: [', fileState: 'invalid', liveRev: 1 } }
    })
    expect(revision).toMatchObject({ ok: true, result: { workflow: { yaml: HOT_BUGS_YAML } } })
  })

  it('rewrites the file from the live revision and answers with the repaired workflow', async () => {
    const { call, target, files, directory } = await withFile()
    await writeFile(join(directory, `${WORKFLOW}.yaml`), 'steps: [', 'utf8')
    await files.scan(QUIRKY_KEY)

    const restored = await call(
      'issues.workflows.restoreFile',
      { target, workflow: WORKFLOW },
      LOCAL_CLI
    )

    expect(restored).toMatchObject({
      ok: true,
      result: { workflow: { yaml: HOT_BUGS_YAML, fileState: 'ok', problems: [] } }
    })
  })

  it('reports that a workflow does not exist rather than an empty answer', async () => {
    const { call, target } = workflowHost()

    const missing = await call('issues.workflows.get', { target, workflow: 'nope' }, LOCAL_CLI)

    expect(missing).toMatchObject({ ok: false, error: { code: 'not_found' } })
  })
})
