import { createElement } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type {
  KnowledgeChange,
  KnowledgeChangeResult,
  KnowledgeEntryView,
  ProjectKnowledgeInspection
} from '../../../src/shared/project-knowledge/project-knowledge'
import { mountTreeAsync } from '../test-support/mounted-react'
import type { RpcClient } from '../transport/rpc-client'
import { MobileNativeChatProjectKnowledge } from './MobileNativeChatProjectKnowledge'
import { hostNodes, pressableWithText, textIn } from './mobile-native-chat-message-row.test-fixture'

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub()
)
vi.mock('react-native-safe-area-context', async () =>
  (await import('../test-support/native-module-stubs')).safeAreaStub({ top: 24, bottom: 16 })
)
vi.mock('../components/mounted-bottom-drawer', () => ({ MountedBottomDrawer: 'MountedDrawer' }))

const ENTRY: KnowledgeEntryView = {
  id: 'kn_one-entry',
  revision: 2,
  kind: 'failure-mode',
  text: 'Retries need a limit.',
  scope: { paths: ['src/retry.ts'], symbols: ['retryImport'] },
  confidence: 'medium',
  status: 'provisional',
  basis: null,
  origin: { by: 'agent', at: 1, sessionId: 'chat-0', sameWorkspace: true },
  conditions: [],
  holds: [],
  use: 'waiting',
  matched: [],
  sent: null
}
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

/** A host with one project; `changes` is what the phone asked of it. */
function host(before: ProjectKnowledgeInspection, after?: KnowledgeChangeResult) {
  const changes: KnowledgeChange[] = []
  const sendRequest = async (
    method: string,
    params: { change: KnowledgeChange; historyOf?: string }
  ) => {
    if (method === 'agentSession.knowledgeChange') {
      changes.push(params.change)
      return { ok: true, result: after }
    }
    const history = params.historyOf && {
      id: params.historyOf,
      events: [{ at: 1, by: 'agent', what: 'proposed', revision: 1 }]
    }
    return { ok: true, result: { ...before, ...(history ? { history } : {}) } }
  }
  return {
    changes,
    source: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reading and changing knowledge only sends requests.
      client: { sendRequest } as unknown as RpcClient,
      sessionId: 'chat-1'
    }
  }
}

const mount = (source: ReturnType<typeof host>['source']): Promise<ReactTestRenderer> =>
  mountTreeAsync(createElement(MobileNativeChatProjectKnowledge, { source, busy: false }))
const press = (root: ReactTestInstance, label: string): Promise<void> =>
  act(async () => {
    pressableWithText(root, label).props.onPress()
  })

it('has no button where the chat’s agent takes no knowledge or its folder has no project', async () => {
  const unsupported = host(inspection([ENTRY], { standing: { state: 'unsupported' } }))
  expect((await mount(unsupported.source)).toJSON()).toBeNull()
  expect((await mount(host(inspection([], { project: null })).source)).toJSON()).toBeNull()
})

it('has no button for a module nobody turned on, unless that left entries behind', async () => {
  const off = { standing: { state: 'off', reason: 'turned-off' } } as const
  expect((await mount(host(inspection([], off)).source)).toJSON()).toBeNull()
  const { root } = await mount(host(inspection([ENTRY], off)).source)
  await press(root, 'Project knowledge · 1 to review')
  expect(textIn(root)).toEqual(
    expect.arrayContaining([expect.stringContaining('Project knowledge is off')])
  )
})

it('closes an entry’s history when it is pressed again and with each new revision', async () => {
  const next = inspection([{ ...ENTRY, revision: 3, status: 'active', use: 'sent-next' }])
  const { source } = host(inspection([ENTRY]), { ok: true, knowledge: next })
  const { root } = await mount(source)
  await press(root, 'Project knowledge · 1 to review')
  const past = expect.stringContaining(' · Proposed by an agent')
  await press(root, 'History')
  expect(textIn(root)).toContainEqual(past)
  await press(root, 'History')
  expect(textIn(root)).not.toContainEqual(past)
  await press(root, 'History')
  await press(root, 'Approve')
  expect(textIn(root)).not.toContainEqual(past)
  await press(root, 'History')
  expect(textIn(root)).toContainEqual(past)
})

it('counts what waits, and approves the revision on screen', async () => {
  const approved = inspection([{ ...ENTRY, revision: 3, status: 'active', use: 'sent-next' }])
  const { source, changes } = host(inspection([ENTRY]), { ok: true, knowledge: approved })
  const { root } = await mount(source)
  await press(root, 'Project knowledge · 1 to review')
  expect(textIn(root)).toEqual(
    expect.arrayContaining([ENTRY.text, 'About retryImport, src/retry.ts'])
  )
  await press(root, 'Approve')
  expect(changes).toEqual([{ kind: 'approve', id: ENTRY.id, revision: 2 }])
  expect(textIn(root)).toEqual(
    expect.arrayContaining([expect.stringContaining('In the next request')])
  )
  expect(textIn(root)).not.toContain('Project knowledge · 1 to review')
})

it('shows the words an entry would replace before it is approved', async () => {
  const old = {
    ...ENTRY,
    id: 'kn_old-entry',
    text: 'Retries never end.',
    status: 'active' as const,
    use: 'sent-next' as const
  }
  const { source } = host(inspection([{ ...ENTRY, supersedes: old.id }, old]))
  const { root } = await mount(source)
  await press(root, 'Project knowledge · 1 to review')
  expect(textIn(root)).toContain('It would replace “Retries never end.”')
})

it('keeps a correction the host refuses in the field, and deletes only once that is confirmed', async () => {
  const { source, changes } = host(inspection([ENTRY]), {
    ok: false,
    reason: 'looks-like-credential'
  })
  const { root } = await mount(source)
  await press(root, 'Project knowledge · 1 to review')
  await press(root, 'Correct')
  const field = () => hostNodes(root, 'TextInput')[0]
  await act(async () => field()?.props.onChangeText('the key'))
  await press(root, 'Save')
  expect(textIn(root)).toContain('This looks like a password or key, so it wasn’t saved.')
  expect(field()?.props.value).toBe('the key')
  await press(root, 'Cancel')
  await press(root, 'Delete')
  expect(changes).toHaveLength(1)
  await press(root, 'Delete for good')
  expect(changes.at(-1)).toEqual({ kind: 'delete', id: ENTRY.id })
})
