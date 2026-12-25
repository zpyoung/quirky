import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserTabFound } from '../../shared/browser-tab-create-request'
import { MAX_CLOSED_TERMINAL_TAB_TOMBSTONES } from '../../shared/closed-terminal-tab-tombstones'
import {
  fileReferenceInspectResult,
  type FileReference
} from '../../shared/plugins/file-references'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import {
  workspaceTabsFindResult,
  workspaceTabsOpenResult,
  workspaceTabsStartTerminalResult
} from '../../shared/plugins/workspace-tabs'
import type { LayoutApplyReply } from '../../shared/workspace-layout/workspace-layout-command-types'
import { editorTabFile } from '../../shared/workspace-layout/workspace-layout-editor-tab-file'
import { loadWorkspaceLayoutWithoutReport } from '../../shared/workspace-layout/workspace-layout-load'
import { nameBasedLoadContext } from '../../shared/workspace-layout/workspace-layout-minted-ids'
import {
  addWorkspace,
  emptySession,
  leaf
} from '../../shared/workspace-layout/workspace-layout-session.test-fixture'
import {
  admitPaneToSession,
  applyCommandToSession
} from '../persistence/terminal-topology/terminal-pane-admission'
import { openEditorFileThroughLayoutOwner } from '../runtime/files/editor-open-through-layout-owner'
import type { WindowLayoutCommand } from '../runtime/runtime-layout-apply'
import { externalFileHandles } from './external-file-handle'
import { fileSightings } from './file-sighting'
import type { FileReferencesPort } from './plugin-file-references'
import { authorizeSource } from './plugin-source-identity'
import type { ResolvedSnapshotWorkspace } from './plugin-source-snapshots'
import { PluginWorkflows } from './plugin-workflows'
import {
  workspaceTabsOwner,
  type FindOrOpenPage,
  type WorkspaceTabsRuntime
} from './plugin-workspace-tabs-owner'
import { sourceCitationSeals } from './source-citation-seal'

const PROJECT = 'project:service'
const MAIN = 'worktree:service::main'
const SIBLING = 'worktree:service::sibling'
const FOLDER = 'folder:notes'
const PAGE = { kind: 'page' as const, url: 'https://example.com/guide' }
const TERMINAL = { kind: 'terminal' as const }
const cleanups: (() => unknown)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

function presetPlugin() {
  const plugin = authorizeSource(
    {
      pluginKey: 'lab.presets',
      rootDir: '/plugin',
      isDev: false,
      contentHash: 'a'.repeat(64),
      consentFingerprint: 'c'.repeat(64),
      generation: 'gen-1',
      manifest: pluginManifestSchema.parse({
        manifestVersion: 1,
        pluginApi: 2,
        publisher: 'lab',
        id: 'presets',
        name: 'Presets',
        version: '1.0.0',
        main: 'worker.mjs',
        engines: { quirky: '>=1.0.0' },
        requires: { commands: 1, projects: 1, invocation: 1, fileReferences: 1, workspaceTabs: 1 },
        capabilities: [
          { kind: 'projects:read' },
          { kind: 'fileReferences:use' },
          { kind: 'workspaceTabs:open' }
        ],
        contributes: { commands: [{ id: 'open', title: 'Open', internal: true }] }
      })
    },
    'installed',
    { projectGrants: { 'lab.presets': [PROJECT, FOLDER] } }
  )
  if ('error' in plugin) {
    throw new Error(plugin.error)
  }
  return plugin
}

/** One Quirky with two checkouts, a folder and another project, over the real tab layout rules. */
async function tabHost({ headless = false } = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'quirky-tabs-')))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const at = (name: string) => join(directory, name)
  for (const [root, file] of [
    ['main', 'plan.md'],
    ['main', 'notes.md'],
    ['sibling', 'plan.md'],
    ['notes', 'plan.md'],
    ['other', 'plan.md'],
    ['outside', 'secret.md']
  ] as const) {
    await mkdir(at(root), { recursive: true })
    await writeFile(at(`${root}/${file}`), `${root} ${file}\n`)
  }
  const workspaces = new Map<string, ResolvedSnapshotWorkspace>([
    [MAIN, { kind: 'git', path: at('main'), remote: false }],
    [SIBLING, { kind: 'git', path: at('sibling'), remote: false }],
    [FOLDER, { kind: 'folder', path: at('notes'), remote: false }],
    ['worktree:other::main', { kind: 'git', path: at('other'), remote: false }]
  ])
  const resolveWorkspace = async (workspaceId: string) => workspaces.get(workspaceId) ?? null

  const layout = { session: emptySession() }
  addWorkspace(layout.session, 'service::main', [
    { id: 'left', tabs: [{ id: 'shell-1', leaves: [[leaf(1)]] }] },
    { id: 'right', tabs: [{ id: 'shell-2', leaves: [[leaf(2)]] }] }
  ])
  addWorkspace(layout.session, 'service::sibling', [
    { id: 'sibling', tabs: [{ id: 'shell-3', leaves: [[leaf(3)]] }] }
  ])
  addWorkspace(layout.session, FOLDER, [
    { id: 'folder', tabs: [{ id: 'shell-4', leaves: [[leaf(4)]] }] }
  ])
  const records = () =>
    loadWorkspaceLayoutWithoutReport('local', layout.session, nameBasedLoadContext())
  const apply = async (command: WindowLayoutCommand): Promise<LayoutApplyReply> => {
    if (command.type === 'renameTabs') {
      throw new Error('unexpected rename')
    }
    const change = applyCommandToSession('local', layout.session, command)
    layout.session = change.session ?? layout.session
    return change.value
  }
  const openEditorTabInBackground = vi.fn<WorkspaceTabsRuntime['openEditorTabInBackground']>(
    (worktreeId, file, tabId) =>
      openEditorFileThroughLayoutOwner(
        {
          applyLayoutCommand: apply,
          groupFor: () => undefined,
          openInWindow: () => {
            throw new Error('not_owned')
          }
        },
        { worktreeId, ...file },
        tabId
      )
  )
  const createTerminal = vi.fn<WorkspaceTabsRuntime['createTerminal']>(
    async (selector, { tabId, leafId }) => {
      const workspace = selector.replace(/^id:/, '')
      const change = admitPaneToSession('local', layout.session, {
        type: 'createTerminalTab',
        workspace,
        tabId,
        leafId
      })
      if (change.value === 'tab_closed') {
        throw new Error(change.value)
      }
      layout.session = change.session ?? layout.session
      return change.value === 'exists' ? { isReattach: true } : {}
    }
  )
  const page = vi.fn<FindOrOpenPage>(async ({ create }): Promise<BrowserTabFound> =>
    create ? 'opened' : 'none'
  )
  const fileReferences: FileReferencesPort = {
    resolveWorkspace,
    handles: externalFileHandles(at('profile/file-reference-key')),
    sightings: fileSightings(at('profile/file-reference-key')),
    citations: sourceCitationSeals(at('profile/file-reference-key'))
  }
  const catalog = {
    projects: [
      { id: 'service', displayName: 'Service', sourceRepoIds: ['service'] },
      { id: 'other', displayName: 'Other', sourceRepoIds: ['other'] }
    ],
    repos: [
      { id: 'service', projectGroupId: null },
      { id: 'other', projectGroupId: null }
    ],
    worktrees: [
      { id: 'service::main', repoId: 'service', projectId: 'service' },
      { id: 'service::sibling', repoId: 'service', projectId: 'service' },
      { id: 'other::main', repoId: 'other', projectId: 'other' }
    ],
    folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
    groups: []
  }
  const grants: Record<string, string[]> = { 'lab.presets': [PROJECT, FOLDER] }
  const workflows = new PluginWorkflows(
    at('profile'),
    undefined,
    async () => undefined,
    () => true,
    async () => {},
    async () => catalog,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      projectGrants: () => grants,
      fileReferences,
      workspaceTabs: workspaceTabsOwner(
        { workspaceTabRecords: records, openEditorTabInBackground, createTerminal },
        resolveWorkspace,
        headless ? undefined : { page }
      )
    }
  )
  cleanups.push(() => workflows.close())
  const plugin = presetPlugin()
  workflows.reconcile([plugin])
  const call = workflows.bind(plugin)
  const place = { projectKey: PROJECT, workspaceId: MAIN }
  return {
    at,
    layout,
    records,
    workspaces,
    grants,
    page,
    createTerminal,
    openEditorTabInBackground,
    /** The files a workspace shows, with the group and the ID of each tab. */
    editors: (key = 'service::main') => {
      const workspace = records().layout.workspaces[key]!
      return workspace.tabs.flatMap((tab) =>
        tab.kind === 'editor'
          ? [
              {
                id: tab.id,
                path: editorTabFile(workspace, tab.entityId)?.filePath,
                group: workspace.groups.find(({ tabOrder }) => tabOrder.includes(tab.id))?.id
              }
            ]
          : []
      )
    },
    userOpens: (path: string, more: { groupId?: string; runtimeEnvironmentId?: string } = {}) =>
      apply({
        type: 'openEditorTab',
        workspace: 'service::main',
        tabId: 'user-tab',
        // The window names a file by its bare path.
        fileId: at(path),
        contentType: 'editor',
        ...(more.groupId ? { groupId: more.groupId } : {}),
        file: {
          filePath: at(path),
          relativePath: path.replace(/^[^/]+\//, ''),
          language: 'markdown',
          ...(more.runtimeEnvironmentId ? { runtimeEnvironmentId: more.runtimeEnvironmentId } : {})
        }
      }),
    inspect: async (reference: FileReference) =>
      fileReferenceInspectResult.parse(
        await call('fileReferences.inspect', { projectKey: PROJECT, references: [reference] })
      ).results[0]!,
    find: async (item: object, more: { operationId?: string; workspaceId?: string } = {}) => {
      const { operationId, ...scope } = more
      const { items } = workspaceTabsFindResult.parse(
        await call('workspaceTabs.find', {
          ...place,
          ...scope,
          items: [{ item, ...(operationId ? { operationId } : {}) }]
        })
      )
      return items[0]
    },
    neverOpened: async () =>
      workspaceTabsFindResult.parse(await call('workspaceTabs.find', { ...place, items: [] }))
        .neverOpened,
    open: async (item: object, more: object = {}) =>
      workspaceTabsOpenResult.parse(
        await call('workspaceTabs.open', { ...place, operationId: 'operation-1', item, ...more })
      ),
    startTerminal: async (more: object = {}) =>
      workspaceTabsStartTerminalResult.parse(
        await call('workspaceTabs.startTerminal', {
          ...place,
          operationId: 'terminal-1',
          title: 'Server',
          ...more
        })
      )
  }
}

const file = (path = 'plan.md', more: object = {}) => ({
  kind: 'file' as const,
  reference: { place: { kind: 'project' as const, path }, ...more }
})

let host: Awaited<ReturnType<typeof tabHost>>
beforeEach(async () => {
  host = await tabHost()
})

it('opens a file once, and gives the same tab when the answer was lost', async () => {
  expect(await host.find(file(), { operationId: 'operation-1' })).toEqual({ state: 'absent' })
  expect(await host.open(file())).toEqual({ status: 'opened' })
  const opened = host.editors()
  expect(opened).toEqual([{ id: expect.any(String), path: host.at('main/plan.md'), group: 'left' }])
  expect(await host.open(file())).toEqual({ status: 'reused' })
  expect(await host.open(file(), { operationId: 'operation-2' })).toEqual({ status: 'reused' })
  expect(await host.find(file())).toEqual({ state: 'open' })
  expect(host.editors()).toEqual(opened)
})

it('finds a file that is open in the other split, and writes nothing', async () => {
  await host.userOpens('main/plan.md', { groupId: 'right' })
  const before = host.layout.session
  expect(await host.open(file())).toEqual({ status: 'reused' })
  expect(host.layout.session).toBe(before)
  expect(host.openEditorTabInBackground).not.toHaveBeenCalled()
})

it("doesn't take the file of another Quirky for its own", async () => {
  await host.userOpens('main/plan.md', { runtimeEnvironmentId: 'server-1' })
  expect(await host.find(file())).toEqual({ state: 'absent' })
  expect(await host.open(file())).toEqual({ status: 'opened' })
  expect(host.editors()).toHaveLength(2)
})

it('gives two opens at the same moment one tab', async () => {
  const answers = await Promise.all([
    host.open(file()),
    host.open(file(), { operationId: 'operation-2' })
  ])
  expect(answers.map(({ status }) => status).sort()).toEqual(['opened', 'reused'])
  expect(host.editors()).toHaveLength(1)
})

it('says when its tab shows another file now, and leaves that tab alone', async () => {
  await host.open(file())
  expect(await host.open(file('notes.md'))).toEqual({ status: 'reused', elsewhere: true })
  expect(await host.find(file('notes.md'), { operationId: 'operation-1' })).toEqual({
    state: 'open',
    elsewhere: true
  })
  expect(await host.find(file('notes.md'))).toEqual({ state: 'absent' })
  expect(host.editors()).toHaveLength(1)
})

it('opens in a folder workspace under the ID its tabs use', async () => {
  const folder = { projectKey: FOLDER, workspaceId: FOLDER }
  expect(await host.open(file(), folder)).toEqual({ status: 'opened' })
  expect(host.editors(FOLDER)).toEqual([
    expect.objectContaining({ path: host.at('notes/plan.md') })
  ])
  expect(await host.open(PAGE, folder)).toEqual({ status: 'opened' })
  expect(host.page).toHaveBeenLastCalledWith(expect.objectContaining({ worktreeId: FOLDER }))
  expect(await host.startTerminal(folder)).toEqual({ status: 'started' })
  expect(host.createTerminal).toHaveBeenLastCalledWith(`id:${FOLDER}`, expect.anything())
})

it.each([
  ['is gone', file('gone.md'), 'missing'],
  ['leads out of the workspace by its path', file('../outside/secret.md'), 'missing'],
  ['leads out through a link', file('link.md'), 'outside'],
  ['is a folder now', file('folder'), 'replaced'],
  [
    'is in another checkout',
    {
      kind: 'file',
      reference: { place: { kind: 'workspace', workspaceId: SIBLING, path: 'plan.md' } }
    },
    'missing'
  ]
])('opens no tab for a file that %s', async (_name, item, reason) => {
  await symlink(host.at('outside/secret.md'), host.at('main/link.md'))
  await mkdir(host.at('main/folder'))
  expect(await host.open(item)).toEqual({ status: 'unavailable', reason })
  expect(host.editors()).toEqual([])
})

it('opens no tab when another file took the place of the one the user saw', async () => {
  // The project has only one file of this name.
  const { seen } = await host.inspect(file('notes.md').reference)
  expect(seen).toEqual(expect.any(String))
  await rename(host.at('main/notes.md'), host.at('main/notes-old.md'))
  await writeFile(host.at('main/notes.md'), 'something else\n')
  expect(await host.open(file('notes.md', { known: seen }))).toEqual({
    status: 'unavailable',
    reason: 'replaced'
  })
  expect(host.editors()).toEqual([])
})

it('refuses the workspace of another project', async () => {
  const other = { workspaceId: 'worktree:other::main' }
  await expect(host.find(file(), other)).rejects.toThrow('scope_denied')
  await expect(host.open(file(), other)).rejects.toThrow('scope_denied')
  await expect(host.startTerminal(other)).rejects.toThrow('scope_denied')
  expect(host.createTerminal).not.toHaveBeenCalled()
})

it('opens nothing when the grant ends while another open holds its turn', async () => {
  const first = Promise.withResolvers<BrowserTabFound>()
  const asked = Promise.withResolvers<void>()
  host.page.mockImplementationOnce(() => {
    asked.resolve()
    return first.promise
  })
  const page = host.open(PAGE)
  await asked.promise
  const terminal = host.startTerminal()
  const settled = Promise.allSettled([page, terminal])
  // Lets the terminal pass its first check and wait for its turn.
  await new Promise((resolve) => setTimeout(resolve, 20))
  host.grants['lab.presets'] = []
  first.resolve('opened')
  expect((await settled).map(({ status }) => status)).toEqual(['rejected', 'rejected'])
  expect(host.createTerminal).not.toHaveBeenCalled()
})

it('keeps a tab that opened while the access ended, but says that it ended', async () => {
  const open = host.openEditorTabInBackground.getMockImplementation()!
  host.openEditorTabInBackground.mockImplementationOnce(async (...args) => {
    await open(...args)
    host.grants['lab.presets'] = []
  })
  await expect(host.open(file())).rejects.toThrow('scope_denied')
  expect(host.editors()).toHaveLength(1)
})

it.each([
  ['opened', { status: 'opened' }],
  ['reused', { status: 'reused' }],
  ['elsewhere', { status: 'reused', elsewhere: true }],
  [null, { status: 'unavailable', reason: 'no_window' }]
] as const)('passes on that the window answered %s for a page', async (found, answer) => {
  host.page.mockResolvedValue(found)
  expect(await host.open(PAGE)).toEqual(answer)
  expect(host.page).toHaveBeenCalledExactlyOnceWith({
    worktreeId: 'service::main',
    url: PAGE.url,
    browserPageId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    create: true
  })
})

it('looks for a page without opening it, and claims nothing when the window is silent', async () => {
  expect(await host.find(PAGE)).toEqual({ state: 'absent' })
  expect(host.page.mock.calls.every(([{ create }]) => !create)).toBe(true)
  host.page.mockRejectedValue(new Error('Tab creation timed out'))
  expect(await host.find(PAGE)).toEqual({ state: 'unknown' })
  expect(await host.open(PAGE)).toEqual({ status: 'unavailable', reason: 'no_answer' })
  // The window is closed, which a desktop app can do without quitting.
  host.page.mockResolvedValue(null)
  expect(await host.find(PAGE)).toEqual({ state: 'unknown', reason: 'no_window' })
  expect(await host.find(file())).toEqual({ state: 'absent' })
})

it('answers unknown for an operation that still runs', async () => {
  const answer = Promise.withResolvers<BrowserTabFound>()
  const asked = Promise.withResolvers<void>()
  host.page.mockImplementationOnce(() => {
    asked.resolve()
    return answer.promise
  })
  const opening = host.open(PAGE)
  await asked.promise
  expect(await host.find(PAGE, { operationId: 'operation-1' })).toEqual({ state: 'unknown' })
  expect(await host.find(PAGE, { operationId: 'operation-2' })).toEqual({ state: 'absent' })
  answer.resolve('opened')
  await opening
  expect(await host.find(PAGE, { operationId: 'operation-1' })).toEqual({ state: 'absent' })
})

it.each([
  'https://user:secret@example.com/',
  'file:///etc/hosts',
  'https://kagi.com/search?token=secret&q=a'
])('refuses the address %s', async (url) => {
  await expect(host.open({ kind: 'page', url })).rejects.toThrow()
  expect(host.page).not.toHaveBeenCalled()
})

it('starts one empty terminal in the background and never a second one', async () => {
  expect(await host.startTerminal()).toEqual({ status: 'started' })
  expect(host.createTerminal.mock.calls).toEqual([
    [
      'id:service::main',
      {
        tabId: expect.any(String),
        leafId: expect.any(String),
        presentation: 'background',
        title: 'Server'
      }
    ]
  ])
  expect(await host.startTerminal()).toEqual({ status: 'exists' })
  expect(await host.find(TERMINAL, { operationId: 'terminal-1' })).toEqual({ state: 'open' })
  expect(host.createTerminal).toHaveBeenCalledOnce()
  // A terminal that the user opened is never taken for one of the plugin's.
  expect(await host.find(TERMINAL)).toEqual({ state: 'absent' })
})

it.each([
  ['another tab', 'service::main'],
  ['another workspace', 'service::sibling']
])('still finds a terminal whose pane was moved to %s', async (_name, key) => {
  await host.startTerminal()
  const { leafId } = host.createTerminal.mock.calls[0]![1]
  host.layout.session = addWorkspace(emptySession(), 'service::main', [
    { id: 'left', tabs: [{ id: 'shell-1', leaves: [[leaf(1)]] }] }
  ])
  addWorkspace(host.layout.session, key, [
    { id: 'moved', tabs: [{ id: 'moved-tab', leaves: [[leaf(5)], [leafId]] }] }
  ])
  expect(await host.find(TERMINAL, { operationId: 'terminal-1' })).toEqual({ state: 'open' })
  expect(await host.startTerminal()).toEqual({ status: 'exists' })
  expect(host.createTerminal).toHaveBeenCalledOnce()
})

it("doesn't start a terminal again that the user closed", async () => {
  await host.startTerminal()
  const { tabId } = host.createTerminal.mock.calls[0]![1]
  host.layout.session = {
    ...addWorkspace(emptySession(), 'service::main', [
      { id: 'left', tabs: [{ id: 'shell-1', leaves: [[leaf(1)]] }] }
    ]),
    closedTerminalTabTombstonesByTabId: {
      [tabId]: { closedAt: Date.now(), worktreeId: 'service::main', reason: 'user' }
    }
  }
  expect(await host.find(TERMINAL, { operationId: 'terminal-1' })).toEqual({ state: 'closed' })
  expect(await host.startTerminal()).toEqual({ status: 'closed' })
  expect(host.createTerminal).toHaveBeenCalledOnce()
})

it("can't rule out a close once the list of closes is full, but still starts a new one", async () => {
  host.layout.session.closedTerminalTabTombstonesByTabId = Object.fromEntries(
    Array.from({ length: MAX_CLOSED_TERMINAL_TAB_TOMBSTONES }, (_, index) => [
      `closed-${index}`,
      { closedAt: Date.now(), worktreeId: index % 2 ? 'service::main' : 'service::removed' }
    ])
  )
  expect(await host.find(TERMINAL, { operationId: 'terminal-1' })).toEqual({ state: 'closed' })
  expect(await host.startTerminal()).toEqual({ status: 'started' })
})

it('hides why a terminal failed to start, because the error can name a path', async () => {
  host.createTerminal.mockRejectedValueOnce(new Error(`no such directory: ${host.at('main')}`))
  await expect(host.startTerminal()).rejects.toThrow(/^terminal_start_failed$/)
})

it.each([
  ['remote', { kind: 'git', path: '/srv/main', remote: true } as const],
  ['offline', null]
])('starts no terminal in a workspace that is %s', async (reason, workspace) => {
  host.workspaces.set(MAIN, workspace)
  expect(await host.startTerminal()).toEqual({ status: 'unavailable', reason })
  expect(await host.open(file())).toEqual({ status: 'unavailable', reason })
  expect(host.createTerminal).not.toHaveBeenCalled()
})

it('leaves a workspace alone until its own first tabs were made', async () => {
  host.layout.session = emptySession()
  const refused = { status: 'unavailable', reason: 'never_opened' }
  expect(await host.neverOpened()).toBe(true)
  expect(await host.open(file())).toEqual(refused)
  expect(await host.open(PAGE)).toEqual(refused)
  expect(await host.startTerminal()).toEqual(refused)
  expect(host.page).not.toHaveBeenCalled()
  expect(host.createTerminal).not.toHaveBeenCalled()
  // The user closed every tab it had.
  host.layout.session.defaultTerminalTabsAppliedByWorktreeId = { 'service::main': true }
  expect(await host.neverOpened()).toBe(false)
  expect(await host.open(file())).toEqual({ status: 'opened' })
})

it('finds files and terminals on a host without a window, and opens nothing there', async () => {
  host = await tabHost({ headless: true })
  await host.userOpens('main/plan.md')
  expect(await host.find(file())).toEqual({ state: 'open' })
  const noWindow = { reason: 'no_window' }
  expect(await host.find(file('notes.md'))).toEqual({ state: 'absent', ...noWindow })
  expect(await host.find(TERMINAL, { operationId: 'terminal-1' })).toEqual({
    state: 'absent',
    ...noWindow
  })
  expect(await host.find(PAGE)).toEqual({ state: 'unknown', ...noWindow })
  const refused = { status: 'unavailable', reason: 'no_window' }
  expect(await host.open(file('notes.md'))).toEqual(refused)
  expect(await host.open(PAGE)).toEqual(refused)
  expect(await host.startTerminal()).toEqual(refused)
  expect(host.createTerminal).not.toHaveBeenCalled()
})
