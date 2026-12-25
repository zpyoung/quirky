// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  KnowledgeChange,
  KnowledgeChangeResult,
  KnowledgeEntryView,
  ProjectKnowledgeInspection
} from '../../../../../shared/project-knowledge/project-knowledge'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { ProjectKnowledge } from './ProjectKnowledge'

const mocks = vi.hoisted(() => ({ call: vi.fn(), support: 'supported' }))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.call }))
vi.mock('@/runtime/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: () => mocks.support
}))

const PAIRED: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }

const entry = (id: string, more: Partial<KnowledgeEntryView> = {}): KnowledgeEntryView => ({
  id,
  revision: 3,
  kind: 'failure-mode',
  text: `text of ${id}`,
  scope: { paths: ['src/retry.ts'], symbols: ['retryImport'] },
  confidence: 'medium',
  status: 'active',
  basis: 'approved',
  origin: { by: 'agent', at: 1, sessionId: 'chat-0', sameWorkspace: false },
  conditions: [],
  holds: [],
  use: 'sent-next',
  matched: [],
  sent: null,
  ...more
})
const inspection = (
  entries: KnowledgeEntryView[],
  more: Partial<ProjectKnowledgeInspection> = {}
): ProjectKnowledgeInspection => ({
  project: { kind: 'project', name: 'Importer' },
  standing: { state: 'on' },
  pinnedContext: { state: 'on' },
  entries,
  ...more
})

/** A host with one project; `changes` is what people asked of it. */
function host(knowledge: ProjectKnowledgeInspection) {
  const changes: KnowledgeChange[] = []
  const answer: { changed: KnowledgeChangeResult } = { changed: { ok: true, knowledge } }
  mocks.call.mockImplementation(
    async (
      _target: unknown,
      method: string,
      params: { change: KnowledgeChange; historyOf?: string }
    ): Promise<unknown> => {
      if (method === 'agentSession.knowledgeChange') {
        changes.push(params.change)
        return answer.changed
      }
      return params.historyOf
        ? {
            ...knowledge,
            history: {
              id: params.historyOf,
              events: [
                { at: 1, by: 'agent', what: 'proposed', revision: 1 },
                { at: 2, by: 'person', what: 'corrected', revision: 2, detail: 'the old words' }
              ]
            }
          }
        : knowledge
    }
  )
  return { changes, answer }
}

function show(): HTMLElement {
  render(
    <ProjectKnowledge
      target={PAIRED}
      sessionId="chat-1"
      turn="ready"
      changes={0}
      changed={() => {}}
    />
  )
  return screen.getByRole('region', { name: 'Project knowledge' })
}

async function rowOf(section: HTMLElement, id: string): Promise<HTMLElement> {
  const row = (await within(section).findByText(`text of ${id}`)).closest('li')
  if (!row) {
    throw new Error(`${id} has no row`)
  }
  return row
}
const press = (within_: HTMLElement, name: string): boolean =>
  fireEvent.click(within(within_).getByRole('button', { name }))

beforeEach(() => {
  mocks.call.mockReset()
  mocks.support = 'supported'
})
afterEach(cleanup)

it('asks for an update where the chat’s computer runs an older Quirky, and asks it nothing', () => {
  mocks.support = 'unsupported'
  expect(show()).toHaveTextContent('Update Quirky on this chat’s computer')
  expect(mocks.call).not.toHaveBeenCalled()
})

it('shows where each entry came from and why one is held back, with what to decide first', async () => {
  host(
    inspection([
      entry('sent', {
        basis: 'verified',
        evidence: { checkId: 'unit', title: 'Unit tests', runs: [], input: null, at: 1 },
        matched: ['retryImport'],
        sent: 1
      }),
      entry('held', {
        use: 'held',
        holds: [
          { reason: 'conflicts', where: 'AGENTS.md', quote: 'never retry' },
          { reason: 'symbol-gone', path: 'src/retry.ts', symbol: 'retryImport' }
        ]
      }),
      entry('waiting', {
        use: 'waiting',
        status: 'provisional',
        basis: null,
        resource: {
          locator: 'resource:guide',
          revision: 'r1',
          digest: null,
          provenance: { label: 'Importer guide', url: 'https://example.com/guide' },
          state: 'changed'
        }
      })
    ])
  )
  const section = show()
  const waiting = await rowOf(section, 'waiting')
  const [held, sent] = [await rowOf(section, 'held'), await rowOf(section, 'sent')]
  expect([...section.querySelectorAll('[data-knowledge-entry]')]).toEqual([waiting, held, sent])
  expect(waiting).toHaveTextContent('Waiting for you')
  expect(waiting).toHaveTextContent('From Importer guide, revision r1. Its source has changed')
  expect(within(waiting).getByRole('link')).toHaveAttribute('href', 'https://example.com/guide')
  expect(held).toHaveTextContent('It goes against AGENTS.md: “never retry”')
  expect(held).toHaveTextContent('retryImport is no longer in src/retry.ts')
  expect(held).toHaveTextContent('Proposed by an agent in another workspace of this project')
  expect(sent).toHaveTextContent('The check “Unit tests” failed before the change and passed after')
  expect(sent).toHaveTextContent('The check doesn’t test this wording')
  expect(held).not.toHaveTextContent('The check doesn’t test this wording')
  expect(sent).toHaveTextContent('Fits this chat because of retryImport')
  expect(sent).toHaveTextContent('Was in the last request')
  expect(within(sent).queryByRole('button', { name: 'Still true' })).toBeNull()
})

it('shows what an entry would replace, has replaced and was replaced by', async () => {
  host(
    inspection([
      entry('next', { status: 'provisional', basis: null, use: 'waiting', supersedes: 'now' }),
      entry('now', { supersedes: 'before' }),
      entry('before', { status: 'superseded', use: 'superseded', supersededBy: 'now' }),
      entry('orphan', { status: 'superseded', use: 'superseded', supersededBy: 'deleted' })
    ])
  )
  const section = show()
  expect(await rowOf(section, 'next')).toHaveTextContent('It would replace “text of now”')
  expect(await rowOf(section, 'now')).toHaveTextContent(
    'It replaced “text of before”, which comes back if you reject or delete this one'
  )
  expect(await rowOf(section, 'before')).toHaveTextContent('Replaced by “text of now”')
  expect(await rowOf(section, 'orphan')).toHaveTextContent('Replaced by an entry that was deleted')
})

it('decides about the revision on screen, and deletes only once that is confirmed', async () => {
  const { changes } = host(
    inspection([
      entry('new', { use: 'waiting', status: 'provisional', basis: null }),
      entry('doubt', { use: 'held', holds: [{ reason: 'source', state: 'revoked' }] })
    ])
  )
  const section = show()
  const [fresh, doubt] = [await rowOf(section, 'new'), await rowOf(section, 'doubt')]
  const settled = (count: number) =>
    waitFor(() => {
      expect(changes).toHaveLength(count)
      expect(within(fresh).getByRole('button', { name: 'Approve' })).toBeEnabled()
    })
  press(fresh, 'Approve')
  await settled(1)
  press(fresh, 'Reject')
  await settled(2)
  press(doubt, 'Still true')
  await settled(3)
  press(doubt, 'Delete')
  expect(changes).toHaveLength(3)
  press(doubt, 'Delete for good')
  await settled(4)
  expect(changes).toEqual([
    { kind: 'approve', id: 'new', revision: 3 },
    { kind: 'reject', id: 'new', revision: 3 },
    { kind: 'confirm', id: 'doubt', revision: 3 },
    { kind: 'delete', id: 'doubt' }
  ])
})

it('keeps a correction the host refuses in the field, and says why', async () => {
  const { changes, answer } = host(inspection([entry('one')]))
  answer.changed = { ok: false, reason: 'looks-like-credential' }
  const section = show()
  const row = await rowOf(section, 'one')
  press(row, 'Correct')
  const field = within(row).getByLabelText('What the project should remember')
  const names = within(row).getByLabelText('Names in the code, separated by commas')
  const paths = within(row).getByLabelText('Files or folders, separated by commas')
  fireEvent.change(names, { target: { value: 'not a name' } })
  fireEvent.change(paths, { target: { value: '../src' } })
  expect(within(row).getByRole('button', { name: 'Save' })).toBeDisabled()
  expect(names).toHaveAccessibleDescription(/two characters or more, without spaces/)
  expect(paths).toHaveAccessibleDescription(/from the project’s own folder/)
  fireEvent.change(names, { target: { value: 'retryImport, retryExport()' } })
  fireEvent.change(paths, { target: { value: './src/retry.ts, src/import/' } })
  expect(names).not.toHaveAccessibleDescription()
  expect(paths).toBeValid()
  fireEvent.change(field, { target: { value: ' the key ' } })
  press(row, 'Save')
  expect(await within(section).findByRole('alert')).toHaveTextContent('looks like a password')
  expect(field).toHaveValue(' the key ')
  expect(changes).toEqual([
    {
      kind: 'correct',
      id: 'one',
      revision: 3,
      entry: {
        kind: 'failure-mode',
        text: 'the key',
        confidence: 'medium',
        scope: { paths: ['src/retry.ts', 'src/import'], symbols: ['retryImport', 'retryExport'] }
      }
    }
  ])
})

it('keeps the keyboard’s place through every decision', async () => {
  const { answer } = host(inspection([entry('first', { use: 'waiting' }), entry('second')]))
  const section = show()
  const [first, second] = [await rowOf(section, 'first'), await rowOf(section, 'second')]
  const button = (within_: HTMLElement, name: string) =>
    within(within_).getByRole('button', { name })
  press(section, 'Add an entry')
  expect(within(section).getByLabelText('What the project should remember')).toHaveFocus()
  press(section, 'Cancel')
  expect(button(section, 'Add an entry')).toHaveFocus()
  press(first, 'Correct')
  expect(within(first).getByLabelText('What the project should remember')).toHaveFocus()
  press(first, 'Cancel')
  expect(button(first, 'Correct')).toHaveFocus()
  press(first, 'Delete')
  expect(button(first, 'Cancel')).toHaveFocus()
  expect(button(first, 'Cancel')).toHaveAccessibleDescription(/words and history are removed/)
  press(first, 'Cancel')
  expect(button(first, 'Delete')).toHaveFocus()
  press(first, 'Reject')
  expect(first).toHaveFocus()
  await waitFor(() => expect(button(first, 'Delete')).toBeEnabled())
  answer.changed = { ok: true, knowledge: inspection([entry('second')]) }
  press(first, 'Delete')
  press(first, 'Delete for good')
  await waitFor(() => expect(first).not.toBeInTheDocument())
  expect(second).toHaveFocus()
  answer.changed = { ok: true, knowledge: inspection([]) }
  await waitFor(() => expect(button(second, 'Delete')).toBeEnabled())
  press(second, 'Delete')
  press(second, 'Delete for good')
  await waitFor(() => expect(second).not.toBeInTheDocument())
  expect(button(section, 'Add an entry')).toHaveFocus()
})

it('reads an entry’s past when it is opened', async () => {
  host(inspection([entry('one')]))
  const row = await rowOf(show(), 'one')
  const past = within(row).getByRole('group')
  past.toggleAttribute('open', true)
  fireEvent(past, new Event('toggle'))
  expect(await within(row).findByText(/Before: “the old words”/)).toBeInTheDocument()
})

it('says that nothing is sent while pinned context is off', async () => {
  host(
    inspection([entry('one', { use: 'off' })], {
      pinnedContext: { state: 'off', reason: 'turned-off' }
    })
  )
  const section = show()
  await rowOf(section, 'one')
  expect(within(section).getByRole('status')).toHaveTextContent(
    'Pinned context carries these entries, so none is sent while it’s off.'
  )
})
