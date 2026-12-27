import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSessionHistoryResult } from '../../src/shared/agent-session-wire'
import {
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY
} from '../../src/shared/agent-session-runtime-capabilities'
import {
  PiCandidatePreviewSchema,
  PiCandidateRecordResultSchema,
  PiCandidateRestoreResultSchema,
  piCandidateObjectiveRevision,
  type PiCandidateRestoreResult
} from '../../src/shared/pi-candidate-checkpoint'
import {
  createStructuredAgentSessionId,
  structuredAgentSessionCreateParams
} from '../../src/shared/structured-agent-session-create'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../src/shared/structured-agent-session-mutation'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../src/shared/structured-agent-session-send-mutation'
import { MOBILE_RUNTIME_CLIENT_CAPABILITIES } from '../../mobile/src/transport/mobile-runtime-client-capabilities'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { pairMobileClient, type PairedMobileClient } from './helpers/paired-mobile-client'
import { expect } from './helpers/quirky-app'
import { test } from './helpers/structured-claude-stub'

const operationId = () => createStructuredAgentSessionOperationId(randomUUID)

async function chatOnPhone(phone: PairedMobileClient, workspace: string) {
  const sessionId = createStructuredAgentSessionId('claude', randomUUID)
  const created = await phone.call(
    'agentSession.create',
    structuredAgentSessionCreateParams({
      sessionId,
      worktree: `path:${workspace}`,
      agent: 'claude',
      randomUuid: randomUUID
    })
  )
  expect(created).toMatchObject({ ok: true })
  const read = async () => {
    const history = await phone.call<AgentSessionHistoryResult>('agentSession.history', {
      sessionId,
      direction: 'tail',
      limit: 50
    })
    if (history.page.fence === undefined) {
      throw new Error('expected the host to own the chat')
    }
    return { fence: history.page.fence, items: history.page.items }
  }
  return {
    sessionId,
    read,
    send: async (text: string) =>
      phone.call(
        'agentSession.send',
        structuredAgentSessionMessageSendMutation({
          sessionId,
          clientOperationId: operationId(),
          expectedRuntimeFence: (await read()).fence,
          body: structuredAgentSessionSendBody(text, [])
        })
      )
  }
}

const REV = piCandidateObjectiveRevision()
const OTHER_REV = 'rev-other'

test('a paired phone records, previews, restores, exports and cleans up candidates', async ({
  claudeStub
}) => {
  test.setTimeout(420_000)
  const folder = await mkdtemp(join(tmpdir(), 'quirky-e2e-candidates-folder-'))
  const repo = await mkdtemp(join(tmpdir(), 'quirky-e2e-candidates-repo-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  await writeFile(join(repo, 'a.txt'), 'a start\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'start')
  const host = await launchHeadlessPairedRuntimeHost({
    pairingScope: 'mobile',
    pinnedServePort: true,
    initialSettings: {
      agentCmdOverrides: { claude: buildFakeAgentCommandOverride(claudeStub.command) }
    }
  })
  const phone = pairMobileClient(host.offer)
  try {
    await host.client.call('repo.add', { path: repo, kind: 'git' })
    await host.client.call('repo.add', { path: folder, kind: 'folder' })
    await test.step('record, change files, preview, then restore only with say-so', async () => {
      const chat = await chatOnPhone(phone, repo)
      const recorded = await phone.call<{
        ok: boolean
        candidate?: { reference: { candidate: number } }
      }>(
        'agentSession.candidateCheckpointRecord',
        { sessionId: chat.sessionId, objectiveRevision: REV },
        60_000
      )
      expect(recorded.ok).toBe(true)
      const seq = recorded.candidate?.reference.candidate
      expect(seq).toBe(1)
      const recordedResult = PiCandidateRecordResultSchema.parse(recorded)
      if (!recordedResult.ok) {
        throw new Error('candidate record was refused')
      }
      const objective = recordedResult.candidate.reference.objectiveRevision
      expect(objective).toBe(REV)

      await writeFile(join(repo, 'a.txt'), 'a changed\n')
      const preview = await phone.call<{
        ok: boolean
        previewId?: string
        files?: { path: string; state: string; owner: string }[]
        losses?: string[]
      }>(
        'agentSession.candidateCheckpointPreview',
        { sessionId: chat.sessionId, objectiveRevision: REV, candidate: seq },
        60_000
      )
      expect(preview.ok).toBe(true)
      expect(preview.files).toContainEqual(
        expect.objectContaining({ path: 'a.txt', owner: 'unknown', state: 'needs-consent' })
      )
      expect(preview.losses).toContain('a.txt')
      let sentOperationId = ''

      const restore = async (previewId: string, extra: Record<string, unknown> = {}) =>
        phone.call(
          'agentSession.candidateCheckpointRestore',
          {
            envelope: {
              sessionId: chat.sessionId,
              clientOperationId: sentOperationId || operationId(),
              expectedRuntimeFence: (await chat.read()).fence,
              payloadFingerprint: structuredAgentSessionPayloadFingerprint({
                method: 'agentSession.candidateCheckpointRestore',
                sessionId: chat.sessionId,
                fields: {
                  objectiveRevision: REV,
                  candidate: seq,
                  previewId,
                  paths: ['a.txt'],
                  ...extra
                }
              })
            },
            objectiveRevision: REV,
            candidate: seq,
            previewId,
            paths: ['a.txt'],
            ...extra
          },
          60_000
        )
      const restoreValue = (response: unknown): PiCandidateRestoreResult => {
        const value =
          typeof response === 'object' && response !== null && 'value' in response
            ? response.value
            : response
        return PiCandidateRestoreResultSchema.parse(value)
      }
      // An unowned file named without the say-so is refused, and nothing is written.
      expect(restoreValue(await restore(preview.previewId as string))).toMatchObject({
        ok: false,
        reason: 'changed'
      })
      expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('a changed\n')
      // The refused preview is spent: preview again, then the say-so restores exactly that file.
      const fresh = await phone.call<{ ok: boolean; previewId?: string }>(
        'agentSession.candidateCheckpointPreview',
        { sessionId: chat.sessionId, objectiveRevision: REV, candidate: seq },
        60_000
      )
      expect(fresh.ok).toBe(true)
      const before = await chat.read()
      sentOperationId = operationId()
      const firstValue = restoreValue(
        await restore(fresh.previewId as string, { includeNotOwned: true })
      )
      expect(firstValue).toMatchObject({ ok: true, files: [{ path: 'a.txt', state: 'restored' }] })
      const successfulOperationId = sentOperationId
      expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('a start\n')
      const after = await chat.read()
      const spoken = (items: Awaited<ReturnType<typeof chat.read>>['items']) =>
        items.filter(
          ({ body }) =>
            body.kind === 'message' && (body.role === 'user' || body.role === 'assistant')
        ).length
      expect(spoken(after.items)).toBe(spoken(before.items))
      // Another objective revision or candidate cannot take this preview's restore.
      const firstFields = {
        objectiveRevision: objective,
        candidate: seq,
        previewId: fresh.previewId as string,
        paths: ['a.txt'],
        includeNotOwned: true
      }
      const restoreAs = async (
        fields: { objectiveRevision: string; candidate: number },
        operation: string
      ) =>
        phone.call(
          'agentSession.candidateCheckpointRestore',
          {
            envelope: {
              sessionId: chat.sessionId,
              clientOperationId: operation,
              expectedRuntimeFence: (await chat.read()).fence,
              payloadFingerprint: structuredAgentSessionPayloadFingerprint({
                method: 'agentSession.candidateCheckpointRestore',
                sessionId: chat.sessionId,
                fields: { ...firstFields, ...fields }
              })
            },
            ...firstFields,
            ...fields
          },
          60_000
        )
      expect(
        await phone.call(
          'agentSession.candidateCheckpointPreview',
          { sessionId: chat.sessionId, objectiveRevision: OTHER_REV, candidate: seq },
          60_000
        )
      ).toMatchObject({ ok: false, reason: 'stale-objective' })
      expect(
        restoreValue(
          await restoreAs({ objectiveRevision: OTHER_REV, candidate: seq ?? 1 }, operationId())
        )
      ).toMatchObject({ ok: false, reason: 'changed' })
      expect(
        restoreValue(
          await restoreAs({ objectiveRevision: REV, candidate: (seq ?? 1) + 1 }, operationId())
        )
      ).toMatchObject({ ok: false, reason: 'changed' })
      expect(
        await restoreAs(
          { objectiveRevision: OTHER_REV, candidate: seq ?? 1 },
          successfulOperationId
        )
      ).toMatchObject({ ok: false })
      expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('a start\n')
      // An invented revision cannot become the objective: recording under it is refused, and
      // only the owner's explicit choice advances the host objective.
      expect(
        PiCandidateRecordResultSchema.parse(
          await phone.call(
            'agentSession.candidateCheckpointRecord',
            { sessionId: chat.sessionId, objectiveRevision: OTHER_REV },
            60_000
          )
        )
      ).toEqual({ ok: false, reason: 'stale-objective' })
      const objectiveState = await phone.call<{
        current: { revision: string }
      }>('agentSession.candidateCheckpointObjective', { sessionId: chat.sessionId }, 60_000)
      expect(objectiveState.current.revision).toBe(objective)
      const advanced = await phone.call<{
        ok: boolean
        objective?: { revision: string }
      }>(
        'agentSession.candidateCheckpointObjectiveSet',
        { sessionId: chat.sessionId, expectedCurrent: objective, label: 'Second goal' },
        60_000
      )
      expect(advanced).toMatchObject({ ok: true, objective: { revision: 'host-obj-1' } })
      const newObjective = advanced.objective?.revision as string
      expect(
        PiCandidateRecordResultSchema.parse(
          await phone.call(
            'agentSession.candidateCheckpointRecord',
            { sessionId: chat.sessionId, objectiveRevision: objective },
            60_000
          )
        )
      ).toEqual({ ok: false, reason: 'stale-objective' })
      const changedRecord = PiCandidateRecordResultSchema.parse(
        await phone.call(
          'agentSession.candidateCheckpointRecord',
          { sessionId: chat.sessionId, objectiveRevision: newObjective },
          60_000
        )
      )
      if (!changedRecord.ok) {
        throw new Error('changed objective record was refused')
      }
      expect(changedRecord.candidate.reference.objectiveRevision).toBe(newObjective)
      expect(changedRecord.candidate.roles).not.toContain('best')
      const changedPreview = PiCandidatePreviewSchema.parse(
        await phone.call(
          'agentSession.candidateCheckpointPreview',
          { sessionId: chat.sessionId, objectiveRevision: newObjective, candidate: 1 },
          60_000
        )
      )
      if (!changedPreview.ok) {
        throw new Error('changed objective preview was refused')
      }
      const staleFields = {
        objectiveRevision: objective,
        candidate: 1,
        previewId: changedPreview.previewId,
        paths: ['a.txt'],
        includeNotOwned: true
      }
      const staleReply = await phone.call(
        'agentSession.candidateCheckpointRestore',
        {
          envelope: {
            sessionId: chat.sessionId,
            clientOperationId: operationId(),
            expectedRuntimeFence: (await chat.read()).fence,
            payloadFingerprint: structuredAgentSessionPayloadFingerprint({
              method: 'agentSession.candidateCheckpointRestore',
              sessionId: chat.sessionId,
              fields: staleFields
            })
          },
          ...staleFields
        },
        60_000
      )
      expect(restoreValue(staleReply)).toMatchObject({ ok: false, reason: 'changed' })
      // The attempt above consumed that preview, so take a second still-valid one under the
      // same objective before advancing; the stranded assertion below must meet a live preview.
      const strandedPreview = PiCandidatePreviewSchema.parse(
        await phone.call(
          'agentSession.candidateCheckpointPreview',
          { sessionId: chat.sessionId, objectiveRevision: newObjective, candidate: 1 },
          60_000
        )
      )
      if (!strandedPreview.ok) {
        throw new Error('second changed objective preview was refused')
      }
      // Advancing again strands the preview made under the previous objective.
      expect(
        await phone.call(
          'agentSession.candidateCheckpointObjectiveSet',
          { sessionId: chat.sessionId, expectedCurrent: newObjective },
          60_000
        )
      ).toMatchObject({ ok: true, objective: { revision: 'host-obj-2' } })
      const strandedFields = {
        ...staleFields,
        objectiveRevision: newObjective,
        previewId: strandedPreview.previewId
      }
      const strandedReply = await phone.call(
        'agentSession.candidateCheckpointRestore',
        {
          envelope: {
            sessionId: chat.sessionId,
            clientOperationId: operationId(),
            expectedRuntimeFence: (await chat.read()).fence,
            payloadFingerprint: structuredAgentSessionPayloadFingerprint({
              method: 'agentSession.candidateCheckpointRestore',
              sessionId: chat.sessionId,
              fields: strandedFields
            })
          },
          ...strandedFields
        },
        60_000
      )
      expect(restoreValue(strandedReply)).toMatchObject({ ok: false, reason: 'stale-objective' })
      expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('a start\n')
      // After a host restart, the same request replays on phone and desktop without writing again.
      await writeFile(join(repo, 'a.txt'), 'a newer work\n')
      await host.restartServeProcess()
      expect(
        await phone.call<{
          current: { revision: string }
          objectives: { revision: string }[]
        }>('agentSession.candidateCheckpointObjective', { sessionId: chat.sessionId }, 60_000)
      ).toMatchObject({
        current: { revision: 'host-obj-2' },
        objectives: [
          { revision: objective },
          { revision: 'host-obj-1' },
          { revision: 'host-obj-2' }
        ]
      })
      expect(
        await phone.call(
          'agentSession.candidateCheckpoints',
          { sessionId: chat.sessionId, objectiveRevision: objective },
          60_000
        )
      ).toMatchObject({
        candidates: expect.arrayContaining([
          expect.objectContaining({
            reference: expect.objectContaining({ candidate: seq })
          })
        ]),
        restores: expect.any(Array)
      })
      const beforeReplay = await chat.read()
      const replayed = await restoreAs(
        { objectiveRevision: REV, candidate: seq ?? 1 },
        successfulOperationId
      )
      expect(replayed).toMatchObject({ ok: true, replayed: true })
      expect(restoreValue(replayed)).toEqual(firstValue)
      expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('a newer work\n')
      expect(spoken((await chat.read()).items)).toBe(spoken(beforeReplay.items))
      const desktop = await host.client.call(
        'agentSession.candidateCheckpointRestore',
        {
          envelope: {
            sessionId: chat.sessionId,
            clientOperationId: successfulOperationId,
            expectedRuntimeFence: (await chat.read()).fence,
            payloadFingerprint: structuredAgentSessionPayloadFingerprint({
              method: 'agentSession.candidateCheckpointRestore',
              sessionId: chat.sessionId,
              fields: firstFields
            })
          },
          ...firstFields
        },
        { timeoutMs: 60_000 }
      )
      expect(desktop.result).toMatchObject({ ok: true })
      expect(restoreValue(desktop.result)).toEqual(firstValue)
      expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('a newer work\n')
    })
    await test.step('a stale preview is refused, and a disposable copy cleans up safely', async () => {
      const chat2 = await chatOnPhone(phone, repo)
      const recorded = await phone.call<{ ok: boolean }>(
        'agentSession.candidateCheckpointRecord',
        { sessionId: chat2.sessionId, objectiveRevision: REV },
        60_000
      )
      expect(recorded.ok).toBe(true)
      await writeFile(join(repo, 'a.txt'), 'a newer\n')
      const stale = await phone.call<{ ok: boolean; previewId?: string }>(
        'agentSession.candidateCheckpointPreview',
        { sessionId: chat2.sessionId, objectiveRevision: REV, candidate: 1 },
        60_000
      )
      expect(stale.ok).toBe(true)
      await writeFile(join(repo, 'a.txt'), 'a newest\n')
      const fields = {
        objectiveRevision: REV,
        candidate: 1,
        previewId: stale.previewId,
        paths: ['a.txt'],
        includeNotOwned: true
      }
      const staleReply = await phone.call(
        'agentSession.candidateCheckpointRestore',
        {
          envelope: {
            sessionId: chat2.sessionId,
            clientOperationId: operationId(),
            expectedRuntimeFence: (await chat2.read()).fence,
            payloadFingerprint: structuredAgentSessionPayloadFingerprint({
              method: 'agentSession.candidateCheckpointRestore',
              sessionId: chat2.sessionId,
              fields
            })
          },
          ...fields
        },
        60_000
      )
      const staleValue =
        typeof staleReply === 'object' && staleReply !== null && 'value' in staleReply
          ? staleReply.value
          : staleReply
      expect(PiCandidateRestoreResultSchema.parse(staleValue)).toMatchObject({
        ok: false,
        reason: 'changed'
      })
      expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('a newest\n')

      const exported = await phone.call<{
        ok: boolean
        export?: { id: string; path: string }
      }>(
        'agentSession.candidateCheckpointExport',
        { sessionId: chat2.sessionId, objectiveRevision: REV, candidate: 1 },
        60_000
      )
      expect(exported.ok).toBe(true)
      const copyPath = exported.export?.path as string
      expect(existsSync(join(copyPath, 'a.txt'))).toBe(true)
      const listed = await phone.call<{ exports: { id: string }[] }>(
        'agentSession.candidateCheckpointExports',
        { sessionId: chat2.sessionId, objectiveRevision: REV },
        60_000
      )
      expect(listed.exports.map((entry) => entry.id)).toContain(exported.export?.id)
      await writeFile(join(copyPath, 'mine.txt'), 'my own work\n')
      expect(
        await phone.call('agentSession.candidateCheckpointExportCleanup', {
          sessionId: chat2.sessionId,
          exportId: exported.export?.id
        })
      ).toMatchObject({ ok: false, reason: 'changed' })
      expect(existsSync(join(copyPath, 'mine.txt'))).toBe(true)
      // No override removes the person's files: they remove the copy by hand, then cleanup settles.
      execFileSync('git', ['worktree', 'remove', '--force', '--', copyPath], {
        cwd: repo,
        encoding: 'utf8'
      })
      expect(
        await phone.call('agentSession.candidateCheckpointExportCleanup', {
          sessionId: chat2.sessionId,
          exportId: exported.export?.id
        })
      ).toMatchObject({ ok: true })
      expect(existsSync(copyPath)).toBe(false)
    })
    await test.step('a phone without the capability is refused, and folders stay view-only', async () => {
      const older = pairMobileClient(
        host.offer,
        MOBILE_RUNTIME_CLIENT_CAPABILITIES.filter(
          (capability) =>
            capability !== AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY &&
            capability !== AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY
        )
      )
      try {
        const refused = await older.request('agentSession.candidateCheckpoints', {
          sessionId: 'whatever',
          objectiveRevision: REV
        })
        expect(refused.ok).toBe(false)
      } finally {
        older.dispose()
      }
      const folderChat = await chatOnPhone(phone, folder)
      const recorded = await phone.call<{
        ok: boolean
        candidate?: { recovery: { state: string } }
      }>(
        'agentSession.candidateCheckpointRecord',
        { sessionId: folderChat.sessionId, objectiveRevision: REV },
        60_000
      )
      expect(recorded.ok).toBe(true)
      expect(recorded.candidate?.recovery.state).toBe('none')
      expect(
        await phone.call('agentSession.candidateCheckpointPreview', {
          sessionId: folderChat.sessionId,
          objectiveRevision: REV,
          candidate: 1
        })
      ).toMatchObject({ ok: false, reason: 'view-only' })
      expect(
        await phone.call('agentSession.candidateCheckpointExport', {
          sessionId: folderChat.sessionId,
          objectiveRevision: REV,
          candidate: 1
        })
      ).toMatchObject({ ok: false, reason: 'view-only' })
    })
  } finally {
    phone.dispose()
    await host.dispose()
    await rm(folder, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})
