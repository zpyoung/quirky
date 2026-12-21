import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveSelection } from '../main/local-modules/selection'
import type { LocalModuleActivationPlan } from '../shared/local-modules/activation-plan'
import type { LocalModuleStatus } from '../shared/local-modules/control'
import { main } from './index'
import { callLocalModules } from './local-modules-client'

vi.mock('./local-modules-client', () => ({ callLocalModules: vi.fn() }))

const desktop = 'desktop-1234'
const sidebar = 'src/renderer/src/components/sidebar'
const status: LocalModuleStatus = {
  available: true,
  enabled: true,
  instance: desktop,
  revision: 7,
  bindings: [],
  windows: []
}
const planId = 'a'.repeat(64)
const plan: LocalModuleActivationPlan = {
  version: 1,
  id: planId,
  installedBuild: 'b'.repeat(64),
  graphRevision: 7,
  sources: [],
  groups: [
    {
      moduleIds: [`${sidebar}/SidebarFilter.tsx`],
      action: 'reload-windows',
      reason: 'Exports a store read by the preload bridge',
      chain: [`${sidebar}/SidebarFilter.tsx`, 'src/preload/index.ts'],
      chains: [],
      owners: ['sidebar-filter'],
      windows: ['index'],
      services: [],
      stateAtRisk: ['unsaved-draft'],
      missingCapabilities: [],
      alternatives: ['remount']
    }
  ],
  action: 'reload-windows',
  consent: ['reset-state', 'reload-windows'],
  automatic: false
}
const socket = vi.mocked(callLocalModules)
let fixture: string | undefined
let originalExitCode: typeof process.exitCode

function sourceRoot(name: string, linkedWorktree = false): string {
  fixture ??= realpathSync(mkdtempSync(join(tmpdir(), 'quirky-dev-cli-')))
  const root = join(fixture, name)
  mkdirSync(join(root, sidebar), { recursive: true })
  if (linkedWorktree) {
    writeFileSync(join(root, '.git'), 'gitdir: /fixture/worktree\n')
  }
  return root
}

function output(): unknown {
  return JSON.parse(String(vi.mocked(console.log).mock.lastCall?.[0]))
}

beforeEach(() => {
  originalExitCode = process.exitCode
  process.exitCode = undefined
  vi.stubEnv('QUIRKY_CLI_CWD', undefined)
  vi.stubEnv('QUIRKY_OUTPUT', undefined)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  socket.mockReset()
  socket.mockResolvedValue({ status })
})

afterEach(() => {
  process.exitCode = originalExitCode
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  if (fixture !== undefined) {
    rmSync(fixture, { recursive: true, force: true })
    fixture = undefined
  }
})

describe('quirky dev', () => {
  it('attaches a cwd-relative file in a linked worktree without relying on the desktop cwd', async () => {
    const root = sourceRoot('linked worktree', true)
    const cwd = join(root, sidebar)
    writeFileSync(join(cwd, 'Sidebar Filter.tsx'), 'export const heading = "Projects"')
    socket.mockResolvedValueOnce({ status, bindingId: 'sidebar-filter' })

    await main(['dev', 'attach', './Sidebar Filter.tsx', '--instance', desktop, '--json'], cwd)

    expect(socket).toHaveBeenCalledExactlyOnceWith(
      { action: 'attach', root, selection: `${sidebar}/Sidebar Filter.tsx` },
      desktop
    )
    expect(output()).toMatchObject({ ok: true, result: { bindingId: 'sidebar-filter' } })
  })

  it('previews the current subtree inside an enclosing non-Git folder', async () => {
    const root = sourceRoot('folder workspace')
    const cwd = join(root, sidebar)
    writeFileSync(join(cwd, 'SidebarFilter.tsx'), 'export const heading = "Projects"')
    socket.mockImplementationOnce(async (command) => {
      if (command.action !== 'preview') {
        throw new Error('Preview must not request an attachment')
      }
      const selected = await resolveSelection({
        cwd: command.root,
        root: command.root,
        selectors: [command.selection]
      })
      return {
        status,
        preview: {
          root: selected.root,
          selection: command.selection,
          moduleIds: selected.files.map(({ id }) => id)
        }
      }
    })

    await main(['dev', 'preview', './', '--json'], cwd)

    expect(output()).toMatchObject({
      ok: true,
      result: { preview: { root, moduleIds: [`${sidebar}/SidebarFilter.tsx`] } }
    })
  })

  it.each(['attach', 'preview'])(
    'resolves an explicit relative root for %s and preserves the observed revision 0',
    async (action) => {
      const cwd = sourceRoot('shell workspace', true)
      const root = sourceRoot('other folder')

      await main(
        [
          'dev',
          action,
          '--root',
          '../other folder',
          `'./${sidebar}/*.tsx'`,
          '--replace',
          'old_binding',
          '--expected-revision',
          '0',
          '--json'
        ],
        cwd
      )

      expect(socket).toHaveBeenCalledExactlyOnceWith(
        {
          action,
          root,
          selection: `${sidebar}/*.tsx`,
          replaceId: 'old_binding',
          expectedRevision: 0
        },
        undefined
      )
    }
  )

  it('returns the live graph and failed attempt together in status JSON', async () => {
    socket.mockResolvedValueOnce({
      status: {
        ...status,
        error: 'Last edit could not compile',
        bindings: [
          {
            id: 'sidebar-filter',
            root: '/Users/fixture/checkout',
            selection: `${sidebar}/SidebarFilter.tsx`,
            moduleIds: [`${sidebar}/SidebarFilter.tsx`],
            state: 'error',
            activeRevision: 6,
            pendingRevision: 7,
            diagnostics: [
              { message: 'Unexpected token', moduleId: `${sidebar}/SidebarFilter.tsx` }
            ],
            timing: { compileMs: 4 }
          }
        ],
        windows: [{ id: 4, entry: 'space', activeRevision: 6, pendingRevision: 7 }]
      }
    })

    await main(['dev', 'status', '--json'])

    expect(output()).toMatchObject({
      ok: true,
      result: {
        status: {
          instance: desktop,
          revision: 7,
          error: 'Last edit could not compile',
          bindings: [{ activeRevision: 6, diagnostics: [{ message: 'Unexpected token' }] }],
          windows: [{ id: 4, entry: 'space', activeRevision: 6, pendingRevision: 7 }]
        }
      }
    })
    expect(process.exitCode).toBeUndefined()
  })

  it.each([
    { args: ['mode', 'on'], command: { action: 'mode', enabled: true } },
    { args: ['mode', 'off'], command: { action: 'mode', enabled: false } },
    { args: ['rollback', 'binding-1'], command: { action: 'rollback', id: 'binding-1' } },
    { args: ['resume', 'binding-1'], command: { action: 'resume', id: 'binding-1' } },
    {
      args: ['detach', '--cascade', 'binding-1'],
      command: { action: 'detach', id: 'binding-1', cascade: true }
    },
    { args: ['reset'], command: { action: 'reset' } }
  ])('sends $args as one explicit coordinator request', async ({ args, command }) => {
    await main(['dev', ...args, '--json'])

    expect(socket).toHaveBeenCalledExactlyOnceWith(command, undefined)
    expect(output()).toMatchObject({ ok: true, result: { status: { instance: desktop } } })
  })

  it('keeps detach blockers in the failure envelope without silently cascading', async () => {
    const error = 'Cannot detach child: parent needs a source-only export.'
    socket.mockResolvedValueOnce({ status: { ...status, error }, blockers: ['parent-binding'] })

    await main(['dev', 'detach', 'child-binding', '--json'])

    expect(socket).toHaveBeenCalledExactlyOnceWith(
      { action: 'detach', id: 'child-binding' },
      undefined
    )
    expect(output()).toMatchObject({
      ok: false,
      error: {
        message: error,
        data: { status: { revision: 7, error }, blockers: ['parent-binding'] }
      }
    })
    expect(process.exitCode).toBeGreaterThan(0)
  })

  it.each([
    { args: ['attach'], reason: /<selection>/u },
    {
      args: ['preview', '/Users/fixture/src/shared/a.ts'],
      reason: /relative local module selection/u
    },
    { args: ['attach', './src/shared/../main/a.ts'], reason: /parent traversal/u },
    {
      args: ['preview', './src/shared/a.ts', '--root', 'ssh://dev/checkout'],
      reason: /native local folder/u
    },
    { args: ['attach', './src/shared/a.ts', '--root='], reason: /--root/u },
    { args: ['attach', './src/shared/a.ts', '--replace', 'old'], reason: /together/u },
    { args: ['preview', './src/shared/a.ts', '--expected-revision', '2'], reason: /together/u },
    {
      args: [
        'attach',
        './src/shared/a.ts',
        '--replace',
        'old',
        '--expected-revision',
        '9007199254740992'
      ],
      reason: /integer/u
    },
    { args: ['attach', './src/shared/a.ts', '--yes'], reason: /Unknown flag --yes/u },
    { args: ['detach', 'invalid/id'], reason: /Invalid local module command/u },
    {
      args: ['detach', 'binding-1', '--cascade=false'],
      reason: /--cascade does not take a value/u
    },
    { args: ['mode', 'maybe'], reason: /mode on.*mode off/u },
    { args: ['reset', '--instance='], reason: /--instance/u },
    { args: ['status', '--instance', 'runtime:remote'], reason: /local desktop ID/u },
    { args: ['status', '--environment', 'remote'], reason: /does not retarget/u },
    { args: ['status', '--pairing-code', 'not-a-code'], reason: /does not retarget/u },
    { args: ['status', '--host', 'runtime:remote'], reason: /Unknown flag --host/u }
  ])('rejects $args before contacting a desktop instance', async ({ args, reason }) => {
    await main(['dev', ...args, '--json'], process.cwd())

    expect(output()).toMatchObject({ ok: false, error: { message: expect.stringMatching(reason) } })
    expect(process.exitCode).toBeGreaterThan(0)
    expect(socket).not.toHaveBeenCalled()
  })

  it('refuses a relayed cwd rather than treating a remote shell path as local source', async () => {
    vi.stubEnv('QUIRKY_CLI_CWD', '/Users/remote/checkout')

    await main(['dev', 'attach', './src/shared/a.ts', '--json'])

    expect(output()).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('SSH CLI relay') }
    })
    expect(socket).not.toHaveBeenCalled()
  })

  it('describes safe replace syntax without discovering an instance for help', async () => {
    await main(['dev', 'attach', '--help'])

    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('--replace <id> --expected-revision <n>')
    )
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('the CLI cannot approve it for you')
    )
    expect(socket).not.toHaveBeenCalled()
  })

  it('explains a cwd-relative file against the enclosing root', async () => {
    const root = sourceRoot('explain checkout', true)
    const cwd = join(root, sidebar)

    await main(['dev', 'explain', './SidebarFilter.tsx', '--json'], cwd)

    expect(socket).toHaveBeenCalledExactlyOnceWith(
      { action: 'explain', root, path: `${sidebar}/SidebarFilter.tsx` },
      undefined
    )
  })

  it('explains a root-relative file when --root is given', async () => {
    const cwd = sourceRoot('shell workspace', true)
    const root = sourceRoot('other folder')

    await main(
      ['dev', 'explain', `${sidebar}/SidebarFilter.tsx`, '--root', '../other folder', '--json'],
      cwd
    )

    expect(socket).toHaveBeenCalledExactlyOnceWith(
      { action: 'explain', root, path: `${sidebar}/SidebarFilter.tsx` },
      undefined
    )
  })

  it('sends plan and apply requests with an optional route', async () => {
    await main(['dev', 'plan', 'sidebar-filter', '--json'])
    await main(['dev', 'apply', planId, '--json'])
    await main(['dev', 'apply', planId, '--route', 'remount', '--json'])

    expect(socket.mock.calls.map(([command]) => command)).toEqual([
      { action: 'plan', id: 'sidebar-filter' },
      { action: 'apply', planId },
      { action: 'apply', planId, route: 'remount' }
    ])
  })

  it.each([
    { args: ['explain', '/Users/fixture/a.ts'], reason: /relative local module selection/u },
    { args: ['explain', './src/../main/a.ts'], reason: /parent traversal/u },
    { args: ['apply', 'not-a-plan'], reason: /64-character plan ID/u },
    { args: ['apply', 'A'.repeat(64)], reason: /64-character plan ID/u },
    { args: ['apply', 'a'.repeat(64), '--route', 'blocked'], reason: /--route must be one of/u },
    { args: ['apply', 'a'.repeat(64), '--route', 'teleport'], reason: /--route must be one of/u }
  ])('rejects $args before contacting a desktop instance', async ({ args, reason }) => {
    await main(['dev', ...args, '--json'], process.cwd())

    expect(output()).toMatchObject({ ok: false, error: { message: expect.stringMatching(reason) } })
    expect(socket).not.toHaveBeenCalled()
  })

  it('prints the plan group reason, chain and alternatives', async () => {
    socket.mockResolvedValueOnce({ status, plan })

    await main(['dev', 'plan', 'sidebar-filter'])

    const text = String(vi.mocked(console.log).mock.lastCall?.[0])
    expect(text).toContain(`Plan ${planId}: reload-windows`)
    expect(text).toContain('reason: Exports a store read by the preload bridge')
    expect(text).toContain(`${sidebar}/SidebarFilter.tsx -> src/preload/index.ts`)
    expect(text).toContain('alternatives: remount')
  })

  it('shows a binding staged plan and revisions in status', async () => {
    socket.mockResolvedValueOnce({
      status: {
        ...status,
        bindings: [
          {
            id: 'sidebar-filter',
            root: '/Users/fixture/checkout',
            selection: `${sidebar}/SidebarFilter.tsx`,
            moduleIds: [`${sidebar}/SidebarFilter.tsx`],
            state: 'active',
            revisions: { staged: 7, active: 6, lastGood: 6 },
            plan
          }
        ]
      }
    })

    await main(['dev', 'status'])

    const text = String(vi.mocked(console.log).mock.lastCall?.[0])
    expect(text).toContain(`staged plan ${planId}: reload-windows`)
    expect(text).toContain('Exports a store read by the preload bridge')
    expect(text).toContain('staged r7, active r6, lastGood r6')
  })

  it('tells the user to update when the desktop rejects an unknown action', async () => {
    socket.mockRejectedValueOnce(new Error('Invalid or unauthorized local modules CLI request.'))

    await main(['dev', 'plan', 'sidebar-filter', '--json'])

    expect(output()).toMatchObject({
      ok: false,
      error: { message: 'This Quirky build does not support `quirky dev plan`; update the app.' }
    })
  })

  it('leaves the same host rejection untouched for older actions', async () => {
    socket.mockRejectedValueOnce(new Error('Invalid or unauthorized local modules CLI request.'))

    await main(['dev', 'status', '--json'])

    expect(output()).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('Invalid or unauthorized') }
    })
  })

  it('states that apply cannot approve consent', async () => {
    await main(['dev', 'apply', '--help'])

    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('the CLI cannot approve it for you')
    )
  })

  describe('--local-build-manifest', () => {
    const manifest = {
      buildId: 'c'.repeat(64),
      installedVersion: '1.2.3',
      protocols: [1],
      overlays: [],
      targetInstance: desktop
    }

    function manifestFile(content: unknown): string {
      const root = sourceRoot('manifest')
      const path = join(root, 'manifest.json')
      writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
      return path
    }

    it('passes a valid manifest to the local modules client', async () => {
      const path = manifestFile(manifest)

      await main(['dev', 'status', '--local-build-manifest', path, '--json'])

      expect(socket).toHaveBeenCalledExactlyOnceWith({ action: 'status' }, undefined, manifest)
    })

    it.each([
      { name: 'unknown fields', content: { ...manifest, extra: true } },
      {
        name: 'a malformed instance',
        content: { ...manifest, targetInstance: 'invalid instance!' }
      },
      { name: 'non-JSON text', content: 'not json' },
      { name: 'an oversized file', content: ' '.repeat(70 * 1024) }
    ])('refuses a manifest with $name before contacting a desktop', async ({ content }) => {
      const path = manifestFile(content)

      await main(['dev', 'status', '--local-build-manifest', path, '--json'])

      expect(output()).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('--local-build-manifest') }
      })
      expect(socket).not.toHaveBeenCalled()
    })

    it('refuses a missing manifest file', async () => {
      await main([
        'dev',
        'status',
        '--local-build-manifest',
        '/nonexistent/manifest.json',
        '--json'
      ])

      expect(output()).toMatchObject({ ok: false })
      expect(socket).not.toHaveBeenCalled()
    })

    it('leaves the client call unchanged without the flag', async () => {
      await main(['dev', 'status', '--instance', desktop, '--json'])

      expect(socket).toHaveBeenCalledExactlyOnceWith({ action: 'status' }, desktop)
    })
  })
})
