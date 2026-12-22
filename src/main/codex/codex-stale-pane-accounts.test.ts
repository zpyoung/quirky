import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GlobalSettings } from '../../shared/global-settings-types'
import {
  _internals,
  forgetCodexPaneAccount,
  getCodexPaneAccount,
  hasRecordedLegacySharedCodexPane,
  hasRecordedManagedHostCodexPane,
  isCodexPaneHomeRouteProvenAwayFromSharedHome,
  reconcileCodexPaneAccountsWithLivePtys,
  recordCodexPaneAccount
} from './codex-pane-account-registry'
import { forgetStaleCodexPanes, listStaleCodexPanes } from './codex-stale-pane-accounts'

let userDataPath: string
let previousUserDataPath: string | undefined

function settingsWithSelection(
  host: string | null,
  wsl: Record<string, string | null> = {}
): GlobalSettings {
  return {
    activeCodexManagedAccountId: host,
    activeCodexManagedAccountIdsByRuntime: { host, wsl }
  } as GlobalSettings
}

beforeEach(() => {
  previousUserDataPath = process.env.QUIRKY_USER_DATA_PATH
  userDataPath = mkdtempSync(join(tmpdir(), 'quirky-codex-pane-accounts-'))
  process.env.QUIRKY_USER_DATA_PATH = userDataPath
  _internals.resetCache()
})

afterEach(() => {
  rmSync(userDataPath, { recursive: true, force: true })
  if (previousUserDataPath === undefined) {
    delete process.env.QUIRKY_USER_DATA_PATH
  } else {
    process.env.QUIRKY_USER_DATA_PATH = previousUserDataPath
  }
  _internals.resetCache()
})

describe('codex pane account registry', () => {
  it.each([
    ['real-home', true],
    ['account-home', true],
    ['shared-home', false],
    [undefined, false]
  ] as const)('classifies whether %s proves a pane avoided the shared home', (route, expected) => {
    expect(isCodexPaneHomeRouteProvenAwayFromSharedHome(route)).toBe(expected)
  })

  it('survives a process restart so a daemon-backed shell stays attributable', () => {
    recordCodexPaneAccount('pty-1', {
      selectionKey: 'host',
      accountId: 'account-a',
      homeRoute: 'account-home'
    })

    _internals.resetCache()

    expect(getCodexPaneAccount('pty-1')).toEqual({
      selectionKey: 'host',
      accountId: 'account-a',
      homeRoute: 'account-home'
    })
  })

  it('keeps pre-route records readable without inventing provenance', () => {
    writeFileSync(
      join(userDataPath, 'codex-pane-accounts.json'),
      JSON.stringify({
        version: 1,
        panes: { 'pty-1': { selectionKey: 'host', accountId: null } }
      })
    )
    _internals.resetCache()

    expect(getCodexPaneAccount('pty-1')).toEqual({ selectionKey: 'host', accountId: null })
    expect(hasRecordedLegacySharedCodexPane()).toBe(true)
  })

  it('reads a custom-home record from an older build as the shared home it was', () => {
    writeFileSync(
      join(userDataPath, 'codex-pane-accounts.json'),
      JSON.stringify({
        version: 2,
        panes: { 'pty-1': { selectionKey: 'host', accountId: null, homeRoute: 'custom-home' } }
      })
    )
    _internals.resetCache()

    expect(getCodexPaneAccount('pty-1')).toEqual({
      selectionKey: 'host',
      accountId: null,
      homeRoute: 'shared-home'
    })
  })

  it('remembers an automatic route without treating it as stale until the manual choice changes', () => {
    const destination = {
      id: 'other',
      email: 'other@example.invalid',
      managedHomePath: '/test/other',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }
    recordCodexPaneAccount('pty-auto', {
      selectionKey: 'host',
      accountId: destination.id,
      homeRoute: 'account-home',
      autoRoutedFromAccountId: 'exhausted'
    })
    _internals.resetCache()
    expect(
      listStaleCodexPanes({
        ptyIds: ['pty-auto'],
        settings: { ...settingsWithSelection('exhausted'), codexManagedAccounts: [destination] }
      })
    ).toEqual([])
    expect(
      listStaleCodexPanes({
        ptyIds: ['pty-auto'],
        settings: { ...settingsWithSelection('manual'), codexManagedAccounts: [destination] }
      })
    ).toEqual([{ ptyId: 'pty-auto', launchAccountId: 'other', activeAccountId: 'manual' }])
  })

  it('runs legacy reconciliation only for host panes that may use the shared home', () => {
    recordCodexPaneAccount('pty-real', {
      selectionKey: 'host',
      accountId: null,
      homeRoute: 'real-home'
    })
    recordCodexPaneAccount('pty-account', {
      selectionKey: 'host',
      accountId: 'account-a',
      homeRoute: 'account-home'
    })
    recordCodexPaneAccount('pty-wsl', {
      selectionKey: 'wsl:Ubuntu',
      accountId: null
    })

    expect(hasRecordedLegacySharedCodexPane()).toBe(false)

    recordCodexPaneAccount('pty-shared', {
      selectionKey: 'host',
      accountId: null,
      homeRoute: 'shared-home'
    })

    expect(hasRecordedLegacySharedCodexPane()).toBe(true)
  })

  it('requests startup inventory only for managed host panes', () => {
    recordCodexPaneAccount('pty-real', {
      selectionKey: 'host',
      accountId: null,
      homeRoute: 'real-home'
    })
    recordCodexPaneAccount('pty-wsl', {
      selectionKey: 'wsl:Ubuntu',
      accountId: 'account-wsl',
      homeRoute: 'account-home'
    })

    expect(hasRecordedManagedHostCodexPane()).toBe(false)

    recordCodexPaneAccount('pty-shared', {
      selectionKey: 'host',
      accountId: null,
      homeRoute: 'shared-home'
    })

    expect(hasRecordedManagedHostCodexPane()).toBe(true)

    forgetCodexPaneAccount('pty-shared')
    expect(hasRecordedManagedHostCodexPane()).toBe(false)

    recordCodexPaneAccount('pty-account', {
      selectionKey: 'host',
      accountId: 'account-host',
      homeRoute: 'account-home'
    })

    expect(hasRecordedManagedHostCodexPane()).toBe(true)
  })

  it('drops leaked records that are absent from the authoritative daemon inventory', () => {
    recordCodexPaneAccount('pty-live', {
      selectionKey: 'host',
      accountId: null,
      homeRoute: 'shared-home'
    })
    recordCodexPaneAccount('pty-dead', {
      selectionKey: 'host',
      accountId: null,
      homeRoute: 'shared-home'
    })

    reconcileCodexPaneAccountsWithLivePtys(['pty-live'])
    _internals.resetCache()

    expect(getCodexPaneAccount('pty-live')).not.toBeNull()
    expect(getCodexPaneAccount('pty-dead')).toBeNull()
    expect(hasRecordedLegacySharedCodexPane()).toBe(true)

    reconcileCodexPaneAccountsWithLivePtys([])
    expect(hasRecordedLegacySharedCodexPane()).toBe(false)
  })

  it('forgets a PTY so a reused id cannot inherit a dead pane account', () => {
    recordCodexPaneAccount('pty-1', { selectionKey: 'host', accountId: 'account-a' })

    forgetCodexPaneAccount('pty-1')
    _internals.resetCache()

    expect(getCodexPaneAccount('pty-1')).toBeNull()
  })

  it('keeps every record below the tracking cap', () => {
    for (let index = 0; index < 20; index += 1) {
      recordCodexPaneAccount(`pty-${index}`, { selectionKey: 'host', accountId: 'account-a' })
    }
    _internals.resetCache()

    expect(getCodexPaneAccount('pty-0')).not.toBeNull()
    expect(getCodexPaneAccount('pty-19')).not.toBeNull()
  })

  it('reads back nothing when the registry file is missing', () => {
    recordCodexPaneAccount('pty-1', { selectionKey: 'host', accountId: 'account-a' })
    rmSync(join(userDataPath, 'codex-pane-accounts.json'))
    _internals.resetCache()

    expect(getCodexPaneAccount('pty-1')).toBeNull()
  })

  it.each([
    ['unparseable JSON', '{ not json'],
    ['a non-object document', '"panes"'],
    ['an array document', '[]'],
    ['a missing panes map', '{"version":1}'],
    ['a non-object panes map', '{"version":1,"panes":[]}']
  ])('reads back nothing and still records when the file holds %s', (_label, contents) => {
    writeFileSync(join(userDataPath, 'codex-pane-accounts.json'), contents)
    _internals.resetCache()

    expect(getCodexPaneAccount('pty-1')).toBeNull()
    // Why: a corrupt file must not wedge the registry — the next spawn has to
    // still be attributable, or fix-3 prompts silently die on one bad write.
    recordCodexPaneAccount('pty-1', { selectionKey: 'host', accountId: 'account-a' })
    _internals.resetCache()
    expect(getCodexPaneAccount('pty-1')).toEqual({ selectionKey: 'host', accountId: 'account-a' })
  })

  it('drops a malformed record without discarding its valid siblings', () => {
    writeFileSync(
      join(userDataPath, 'codex-pane-accounts.json'),
      JSON.stringify({
        version: 1,
        panes: {
          'pty-bad': { selectionKey: 7, accountId: 'account-a' },
          'pty-good': { selectionKey: 'host', accountId: 'account-a' }
        }
      })
    )
    _internals.resetCache()

    expect(getCodexPaneAccount('pty-bad')).toBeNull()
    expect(getCodexPaneAccount('pty-good')).toEqual({
      selectionKey: 'host',
      accountId: 'account-a'
    })
  })
})

describe('listStaleCodexPanes', () => {
  it('reports a pane launched under a now-deselected account', () => {
    recordCodexPaneAccount('pty-1', { selectionKey: 'host', accountId: 'account-a' })

    expect(
      listStaleCodexPanes({
        ptyIds: ['pty-1'],
        settings: settingsWithSelection('account-b')
      })
    ).toEqual([
      {
        ptyId: 'pty-1',
        launchAccountId: 'account-a',
        activeAccountId: 'account-b'
      }
    ])
  })

  it('reports a managed pane after the selection drops to the system default', () => {
    recordCodexPaneAccount('pty-1', { selectionKey: 'host', accountId: 'account-a' })

    expect(
      listStaleCodexPanes({ ptyIds: ['pty-1'], settings: settingsWithSelection(null) })
    ).toEqual([
      {
        ptyId: 'pty-1',
        launchAccountId: 'account-a',
        activeAccountId: null
      }
    ])
  })

  it('leaves a pane alone when its launch account is still selected', () => {
    recordCodexPaneAccount('pty-1', { selectionKey: 'host', accountId: 'account-a' })

    expect(
      listStaleCodexPanes({ ptyIds: ['pty-1'], settings: settingsWithSelection('account-a') })
    ).toEqual([])
  })

  it('leaves a pane on an older Codex home alone while its account is unchanged', () => {
    recordCodexPaneAccount('pty-1', {
      selectionKey: 'host',
      accountId: null,
      homeRoute: 'shared-home'
    })

    expect(
      listStaleCodexPanes({ ptyIds: ['pty-1'], settings: settingsWithSelection(null) })
    ).toEqual([])
  })

  it('never reports an unrecorded PTY, so an upgrade cannot invent a prompt', () => {
    expect(
      listStaleCodexPanes({ ptyIds: ['pty-unknown'], settings: settingsWithSelection('account-b') })
    ).toEqual([])
  })

  it('stops reporting a pane the user chose to keep on the old account', () => {
    recordCodexPaneAccount('pty-1', { selectionKey: 'host', accountId: 'account-a' })
    recordCodexPaneAccount('pty-2', { selectionKey: 'host', accountId: 'account-a' })

    forgetStaleCodexPanes(['pty-1'])
    _internals.resetCache()

    // Why: the dismissal must outlive the app, or the startup sweep re-raises it.
    expect(
      listStaleCodexPanes({
        ptyIds: ['pty-1', 'pty-2'],
        settings: settingsWithSelection('account-b')
      })
    ).toEqual([
      {
        ptyId: 'pty-2',
        launchAccountId: 'account-a',
        activeAccountId: 'account-b'
      }
    ])
  })
})
