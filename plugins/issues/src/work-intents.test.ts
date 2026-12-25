import type { Context } from '@quirky/plugin-sdk'
import { describe, expect, it, vi } from 'vitest'
import { installExchange } from './issue-exchange'
import { IssueStore } from './issue-store'
import { fixtureCatalog, HUMAN, memoryStore, QUIRKY_KEY } from './issues-fixtures'
import { IssuesService } from './issues-service'
import { digest } from './profile.mjs'
import { runWorkCommand } from './work-intents'

const WORKSPACE = 'worktree:repo-quirky::/work/quirky'
const TITLE = 'Workstream start fails for an imported GitHub issue'

type SentRequest = { name: string; version: number; input: Record<string, unknown> }

const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length

async function planStart(
  description: string,
  comments: string[],
  selection: Record<string, unknown>,
  reply: (request: SentRequest) => unknown
) {
  const store = new IssueStore(memoryStore(), () => {})
  const catalog = fixtureCatalog()
  const service = new IssuesService({
    db: store,
    catalog: () => catalog,
    approved: () => new Set([QUIRKY_KEY])
  })
  const created = await service.create(
    { target: { project: QUIRKY_KEY }, title: TITLE, description, kind: 'bug', status: 'todo' },
    HUMAN
  )
  if (created.kind !== 'created') {
    throw new Error('Expected an issue')
  }
  for (const body of comments) {
    await service.comment({ id: created.issue.id, target: { project: QUIRKY_KEY }, body }, HUMAN)
  }
  const { issue } = await service.get({ id: created.issue.id })
  installExchange(store.connection())
  const send = vi.fn(async (request: SentRequest) => reply(request))
  // SAFETY: start.plan and start.approve read only the invocation, requests and project catalog.
  const context = {
    invocation: { kind: 'desktop', subject: 'owner' },
    requests: { send },
    projects: { catalog: async () => ({ ...catalog, approved: [QUIRKY_KEY] }) }
  } as unknown as Context
  Object.assign(context, { availability: { check: async () => ({ available: true }) } })
  const approved = new Set([QUIRKY_KEY])
  const planned = await runWorkCommand(store, context, catalog, approved, 'start.plan', {
    ...selection,
    projectKey: QUIRKY_KEY,
    uid: issue.uid,
    revision: issue.revision,
    workspace: WORKSPACE
  })
  if (!planned || !('request' in planned) || !('digest' in planned)) {
    throw new Error('Expected a planned start')
  }
  const approve = (planDigest = planned.digest) =>
    runWorkCommand(store, context, catalog, approved, 'start.approve', {
      projectKey: QUIRKY_KEY,
      digest: planDigest
    })
  const prompt = planned.request.prompt ?? ''
  return { id: issue.id, prompt, approve, send, store, digest: String(planned.digest) }
}

const committed = (operationId: unknown, reference: unknown) => ({
  available: true,
  result: { status: 'committed', operationId, reference }
})

const planWorkstreamStart = (description: string, comments: string[]) =>
  planStart(
    description,
    comments,
    { provider: 'quirky.workstreams', operationId: 'work-1' },
    ({ input }) => {
      // mirrors the host's request check: input JSON over 65,536 UTF-8 bytes is payload_too_large
      if (jsonBytes(input) > 65_536) {
        throw new Error('payload_too_large')
      }
      return committed(input.operationId, 'workstream:ws-1')
    }
  )

const DEFINITION = { id: 'build', revision: 4, digest: 'b'.repeat(64) }
const RUN = { kind: 'pipeline-run', runId: 'run-1' }

function planPipelineStart(reply: (request: SentRequest) => unknown) {
  return planStart(
    '',
    [],
    { provider: 'quirky.pipelines', operationId: 'build-1', definition: DEFINITION },
    (request) => {
      if (request.name !== 'runs.preflight') {
        return reply(request)
      }
      const listed = { ...DEFINITION, blockedReason: null }
      return { available: true, result: { activeRunId: null, pipelines: [listed] } }
    }
  )
}

/** Rewrites a planned start as an earlier Issues release saved it, without the full prompt. */
function dropSavedPrompt(store: IssueStore, planDigest: string): string {
  const db = store.connection()
  const row = db
    .prepare('SELECT subject, payload, expires_at FROM work_intents WHERE digest=?')
    .get(planDigest)!
  const saved = JSON.parse(String(row.payload))
  delete saved.prompt
  const payload = JSON.stringify(saved)
  const next = digest(JSON.stringify([1, row.subject, payload, row.expires_at]))
  db.prepare('UPDATE work_intents SET payload=?, digest=? WHERE digest=?').run(
    payload,
    next,
    planDigest
  )
  return next
}

function expectCutPrompt(id: string, prompt: string) {
  expect(prompt.length).toBeLessThanOrEqual(32_768)
  expect(prompt.startsWith(`Work on ${id}: ${TITLE}`)).toBe(true)
  expect(prompt).toContain('This issue is too long to include in full')
  expect(prompt).toContain(
    `quirky plugin call quirky.issues show --project '${QUIRKY_KEY}' --input '${JSON.stringify({ id })}' --json`
  )
  expect(prompt).toContain(`When you open a PR, put ${id} in its title or branch name.`)
  expect(prompt.endsWith(`Workspace: ${WORKSPACE}`)).toBe(true)
}

describe('workstream start prompt', () => {
  it('starts an issue whose description and comments pass the 32,768-character limit', async () => {
    const description = 'Steps to reproduce from the crash log:\n'.padEnd(24_000, 'x')
    const comments = [
      'Still happens on 1.4.2. '.repeat(600),
      'Attached a second trace. '.repeat(600)
    ]

    const { id, prompt, approve } = await planWorkstreamStart(description, comments)

    expectCutPrompt(id, prompt)
    expect(prompt).toContain('Steps to reproduce from the crash log:')
    expect(await approve()).toMatchObject({ status: 'applied' })
  })

  it.each([
    { script: 'Japanese', text: '再起動すると選択が消えます。ログを添付しました。'.repeat(1_000) },
    { script: 'emoji', text: '🔥 crash after reconnect 🔥 '.repeat(1_200) },
    { script: 'ANSI-coloured log', text: '\u001b[31merror\u001b[0m tsc exited 2\n'.repeat(2_000) }
  ])('cuts a $script issue to fit the host request size and still starts it', async ({ text }) => {
    const { id, prompt, approve, send } = await planWorkstreamStart(text, [])

    expectCutPrompt(id, prompt)
    expect(prompt).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    expect(await approve()).toMatchObject({ status: 'applied' })
    const create = send.mock.calls.find(([request]) => request.name === 'work.create')?.[0]
    expect(create?.input.prompt).toBe(prompt)
    expect(jsonBytes(create?.input)).toBeLessThanOrEqual(65_536)
  })

  it('cuts a Japanese issue that is under 32,768 characters but over the byte limit', async () => {
    const text = '再起動すると選択が消えます。'.repeat(1_700)
    expect(text.length).toBeLessThan(32_768)

    const { id, prompt, approve } = await planWorkstreamStart(text, [])

    expectCutPrompt(id, prompt)
    expect(await approve()).toMatchObject({ status: 'applied' })
  })

  it('keeps an issue that fits whole, with no cut notice', async () => {
    const { prompt } = await planWorkstreamStart('Check across restart.', ['Seen twice today.'])

    expect(prompt).toContain('Check across restart.')
    expect(prompt).toContain('- Seen twice today.')
    expect(prompt).not.toContain('too long to include in full')
  })
})

describe('pipeline start routes', () => {
  const routes = (send: Awaited<ReturnType<typeof planPipelineStart>>['send']) =>
    send.mock.calls
      .filter(([request]) => request.name !== 'runs.preflight')
      .map(([request]) => `${request.name}@${request.version}`)

  it('finishes a start saved without a prompt on the version 1 routes', async () => {
    const start = await planPipelineStart(({ input }) => {
      expect(input).not.toHaveProperty('prompt')
      return committed(input.operationId, RUN)
    })

    const saved = dropSavedPrompt(start.store, start.digest)

    expect(await start.approve(saved)).toMatchObject({ status: 'applied' })
    expect(routes(start.send)).toEqual(['runs.start@1'])
  })

  it('reads a version 2 start on version 1 once Pipelines was downgraded', async () => {
    const start = await planPipelineStart(({ name, version, input }) => {
      if (name === 'runs.start') {
        throw new Error('reply lost')
      }
      return version === 2
        ? { available: false, reason: 'incompatible' }
        : committed(input.operationId, RUN)
    })

    expect(await start.approve()).toMatchObject({ status: 'uncertain' })
    expect(await start.approve()).toMatchObject({ status: 'applied' })
    expect(routes(start.send)).toEqual(['runs.start@2', 'operations.get@2', 'operations.get@1'])
  })
})
