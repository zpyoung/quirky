import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AgentHookServer, _internals } from './server'
import { makePaneKey } from '../../shared/stable-pane-id'
import { LEAF_1 } from './server.test-fixtures'

const REMOVED = 'repo::/removed'
const KEPT = 'repo::/kept'
const PANE = makePaneKey('tab-foreign', LEAF_1)
const TOKEN = 'foreign-launch'
const HASH = createHash('sha256').update(TOKEN).digest('hex')
const working = { state: 'working', prompt: 'live', agentType: 'codex' } as const
const foreignPane = { paneKey: PANE, tabId: 'tab-foreign' }
const relayed = (worktreeId: string, launchToken?: string) => ({
  ...foreignPane,
  worktreeId,
  ...(launchToken ? { launchToken } : {}),
  payload: working
})
const terminal = (worktreeId: string, connectionId: string | null) => ({
  ...foreignPane,
  worktreeId,
  connectionId,
  payload: working
})
const attest = (
  server: AgentHookServer,
  connectionId: string | null,
  terminalProvenance: 'restored' | 'current_runtime',
  launchTokenHash = HASH
) =>
  server.attestCompatibilityAuthority({
    paneKey: PANE,
    launchTokenHash,
    connectionId,
    terminalProvenance
  })

describe('removed-worktree foreign authority', () => {
  let userDataPath: string
  beforeEach(() => {
    _internals.resetCachesForTests()
    userDataPath = mkdtempSync(join(tmpdir(), 'quirky-foreign-authority-'))
  })
  afterEach(() => rmSync(userDataPath, { recursive: true, force: true }))

  const persisted = () =>
    JSON.parse(readFileSync(join(userDataPath, 'agent-hooks', 'last-status.json'), 'utf8'))

  /** Restarts onto a status file a previous run wrote from one relayed row. */
  async function restartAfterRelaying(
    event: ReturnType<typeof relayed>,
    connectionId: string | null
  ): Promise<AgentHookServer> {
    const seed = new AgentHookServer()
    await seed.start({ env: 'production', userDataPath })
    seed.ingestRemote(event, connectionId)
    seed.flushStatusPersistSync()
    seed.stop()
    const server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    return server
  }

  it('preserves ordinary tokenless OSC after a tokened new turn revives a pane', () => {
    const server = new AgentHookServer()
    server.retirePaneAuthority(PANE)
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-foreign',
        worktreeId: KEPT,
        launchToken: TOKEN,
        source: 'codex',
        hookEventName: 'SessionStart',
        payload: working
      },
      null
    )
    server.ingestTerminalStatus({
      paneKey: PANE,
      tabId: 'tab-foreign',
      worktreeId: KEPT,
      connectionId: null,
      payload: { ...working, state: 'done' }
    })
    expect(server.getStatusSnapshot()).toMatchObject([{ worktreeId: KEPT, state: 'done' }])
    server.stop()
  })

  it('keeps foreign hydrated evidence when a removed commitment outlives its row', async () => {
    const server = await restartAfterRelaying(relayed(KEPT, TOKEN), 'user@box')
    try {
      server.ingestRemote(relayed(REMOVED, 'removed-launch'), null)
      server.ingestTerminalStatus(terminal(KEPT, 'user@box'))
      server.dropStatusEntriesForRemovedWorktree(REMOVED, 'local')
      expect(server.getStatusSnapshot()).toMatchObject([
        { worktreeId: KEPT, connectionId: 'user@box' }
      ])
      expect(attest(server, 'user@box', 'restored')).toEqual({
        paneKey: PANE,
        source: 'hydrated_commitment'
      })
      expect(server.getCurrentAuthorityObservations()).toEqual([])
      server.flushStatusPersistSync()
      expect(persisted().authorityCommitments[PANE]).toBeUndefined()
    } finally {
      server.stop()
    }
  })

  it.each([
    { owner: REMOVED, connectionId: null },
    { owner: KEPT, connectionId: 'user@box' },
    { owner: REMOVED, connectionId: 'user@box' }
  ])(
    'revokes hydrated evidence only for removed $owner on $connectionId',
    async ({ owner, connectionId }) => {
      const token = connectionId === null ? 'removed-launch' : TOKEN
      const hash = createHash('sha256').update(token).digest('hex')
      const server = await restartAfterRelaying(relayed(owner, token), connectionId)
      const attestSeeded = () => attest(server, connectionId, 'restored', hash)
      try {
        expect(attestSeeded()).toEqual({ paneKey: PANE, source: 'hydrated_commitment' })
        server.ingestRemote(relayed(KEPT, TOKEN), 'user@box')
        server.clearStatusEntriesForConnection('user@box')
        server.ingestTerminalStatus(terminal(REMOVED, null))
        server.dropStatusEntriesForRemovedWorktree(REMOVED, 'local')
        expect(attestSeeded()).toEqual(
          owner === REMOVED && connectionId === null
            ? null
            : { paneKey: PANE, source: 'hydrated_commitment' }
        )
        server.flushStatusPersistSync()
        expect(persisted().authorityCommitments[PANE]).toMatchObject({
          worktreeId: KEPT,
          connectionId: 'user@box',
          launchTokenHash: HASH
        })
        server.ingestRemote(relayed(KEPT, TOKEN), 'user@box')
        expect(attest(server, 'user@box', 'current_runtime')).toEqual({
          paneKey: PANE,
          source: 'current_hook'
        })
      } finally {
        server.stop()
      }
    }
  )

  it.each([false, true])(
    'keeps a foreign claim after removed OSC with disconnect=%s',
    async (disconnect) => {
      const server = new AgentHookServer()
      await server.start({ env: 'production', userDataPath })
      const remote = (state: 'working' | 'done') =>
        server.ingestRemote(
          {
            paneKey: PANE,
            tabId: 'tab-foreign',
            worktreeId: KEPT,
            launchToken: TOKEN,
            payload: { ...working, state }
          },
          'user@box'
        )
      const report = (worktreeId: string, connectionId: string | null) =>
        server.ingestTerminalStatus(terminal(worktreeId, connectionId))
      const attestCurrent = () => attest(server, 'user@box', 'current_runtime')
      try {
        remote('working')
        if (disconnect) {
          server.clearStatusEntriesForConnection('user@box')
        }
        report(REMOVED, null)
        if (!disconnect) {
          expect(attestCurrent()).not.toBeNull()
        }

        server.dropStatusEntriesForRemovedWorktree(REMOVED, 'local')
        if (!disconnect) {
          expect(attestCurrent()).not.toBeNull()
        }
        server.flushStatusPersistSync()
        const file = persisted()
        expect(file.authorityCommitments[PANE]).toMatchObject({
          worktreeId: KEPT,
          connectionId: 'user@box',
          launchTokenHash: HASH
        })
        expect(file.entries[PANE]).toBeUndefined()

        report(REMOVED, null)
        expect(server.getStatusSnapshot()).toHaveLength(0)
        server.ingestRemote(relayed(REMOVED), 'user@box')
        expect(server.getStatusSnapshot()).toHaveLength(0)
        server.ingestRemote(relayed(KEPT), 'user@box')
        expect(server.getStatusSnapshot()).toMatchObject([
          { worktreeId: KEPT, connectionId: 'user@box' }
        ])
        report(KEPT, 'user@box')
        expect(server.getStatusSnapshot()).toMatchObject([
          { worktreeId: KEPT, connectionId: 'user@box' }
        ])
        remote('done')
        expect(server.getStatusSnapshot()).toMatchObject([{ worktreeId: KEPT, state: 'done' }])
        expect(attestCurrent()).not.toBeNull()
      } finally {
        server.stop()
      }
    }
  )
})
