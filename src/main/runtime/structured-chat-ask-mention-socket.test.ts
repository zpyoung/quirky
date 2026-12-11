import './rpc/unused-default-rpc-methods.test-fixture'
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { QUIRKY_AGENT_SESSION_ID_ENV } from '../../shared/agent-session-caller-env'
import { terminalMentionHandleStore } from './agent-mentions/terminal-mention-handle-store'
import { createRootDispatch } from './orchestration/db/root-dispatch-test-fixture'
import type { RpcRequest } from './rpc/core'
import { RpcDispatcher } from './rpc/dispatcher'
import { ORCHESTRATION_METHODS } from './rpc/methods/orchestration'
import { STATUS_METHODS } from './rpc/methods/status'
import { isRecord, resultOf } from './rpc/orchestration-session-caller-test-fixture'
import { UnixSocketTransport } from './rpc/unix-socket-transport'
import {
  COORDINATOR,
  PEER_CHAT,
  WORKER_PANE,
  call,
  coordinatorRunAndTask,
  db,
  host,
  openChat,
  root,
  runtime
} from './structured-chat-coordinator-mail-rig.test-fixture'

const WORKER = 'term_worker'
const bun = createRequire(resolve('package.json')).resolve('bun/bin/bun.exe')
const cli = resolve('src/cli/index.ts')
const runCli = promisify(execFile)
const QUESTION = 'Proceed with the inert fixture?'
const ANSWER = 'Proceed once.'

async function invoke(args: string[], sessionId?: string) {
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: root,
    XDG_CONFIG_HOME: root,
    XDG_DATA_HOME: root,
    XDG_STATE_HOME: root,
    XDG_CACHE_HOME: root,
    QUIRKY_USER_DATA_PATH: root,
    QUIRKY_DISABLE_MACOS_LOGIN_SHELL: '1',
    ...(sessionId
      ? { [QUIRKY_AGENT_SESSION_ID_ENV]: sessionId }
      : { QUIRKY_TERMINAL_HANDLE: WORKER })
  }
  let exit = 0
  const { stdout } = await runCli(bun, [cli, 'orchestration', ...args, '--json'], {
    cwd: root,
    env,
    timeout: 10_000
  }).catch((error: unknown) => {
    if (!isRecord(error) || typeof error.code !== 'number' || typeof error.stdout !== 'string') {
      throw error
    }
    exit = error.code
    return { stdout: error.stdout }
  })
  const response: unknown = JSON.parse(stdout)
  return { exit, response }
}

async function withAskSocket(body: (runId: string, dispatchId: string) => Promise<void>) {
  await openChat(COORDINATOR)
  await openChat(PEER_CHAT)
  await host.deps.store.assignMentionHandle(COORDINATOR, () => 'neon')
  await host.deps.store.assignMentionHandle(PEER_CHAT, () => 'kelp')
  const { runId, taskId } = await coordinatorRunAndTask()
  const dispatch = createRootDispatch(
    db,
    taskId,
    WORKER,
    WORKER_PANE,
    undefined,
    `runtime_test:${WORKER}:1`
  )
  const kind = 'unix'
  const endpoint = join(root, 'ask.sock')
  const transport = new UnixSocketTransport({ endpoint, kind })
  const router = new RpcDispatcher({
    runtime,
    methods: [...STATUS_METHODS, ...ORCHESTRATION_METHODS]
  })
  transport.onMessage((raw, reply, context) => {
    const request: RpcRequest = JSON.parse(raw)
    return router.dispatch(request, context).then((response) => reply(JSON.stringify(response)))
  })
  await transport.start()
  try {
    await writeFile(
      join(root, 'quirky-runtime.json'),
      JSON.stringify({
        runtimeId: runtime.getRuntimeId(),
        pid: process.pid,
        startedAt: 1,
        authToken: 'ask-fixture-token',
        transports: [{ kind, endpoint }]
      })
    )
    await body(runId, dispatch.id)
  } finally {
    await transport.stop()
  }
}

function ask(to: string) {
  return invoke(['ask', '--to', to, '--question', QUESTION, '--options', 'yes, no'])
}

describe('Ask by mention handle through the local CLI and RPC socket', () => {
  it('delivers one typed question to the owning chat and returns only its durable answer', async () => {
    await withAskSocket(async (runId, dispatchId) => {
      const asked = await ask('@Neon')
      expect(asked.exit, JSON.stringify(asked.response)).toBe(0)
      const { messageId } = resultOf(asked.response)
      expect(typeof messageId).toBe('string')
      const id = String(messageId)
      expect(resultOf(asked.response)).toMatchObject({ pending: true, answer: null })

      const peerCheck = await invoke(['check', '--run', runId, '--peek'], PEER_CHAT)
      expect(peerCheck.response).toMatchObject({ ok: false, error: { code: 'consumer_fenced' } })
      expect(JSON.stringify(peerCheck.response)).not.toContain(QUESTION)
      const peerReply = await invoke(['reply', '--id', id, '--body', 'Do not accept.'], PEER_CHAT)
      expect(peerReply.response).toMatchObject({ ok: false, error: { code: 'consumer_fenced' } })
      expect(db.getQuestion(id)).toMatchObject({ status: 'pending' })

      const delivered = await invoke(['check', '--run', runId], COORDINATOR)
      expect(delivered.exit, JSON.stringify(delivered.response)).toBe(0)
      const receipt = resultOf(delivered.response)
      expect(receipt).toMatchObject({
        count: 1,
        messages: [
          {
            id,
            thread_id: id,
            from_handle: `dispatch:${dispatchId}`,
            to_handle: `run:${runId}`,
            type: 'question',
            body: QUESTION
          }
        ]
      })
      const [message] = Array.isArray(receipt.messages) ? receipt.messages : []
      expect(isRecord(message) ? JSON.parse(String(message.payload)) : null).toMatchObject({
        dispatchId,
        question: QUESTION,
        options: ['yes', 'no']
      })

      const replied = await invoke(['reply', '--id', id, '--body', ANSWER], COORDINATOR)
      expect(replied.exit, JSON.stringify(replied.response)).toBe(0)
      expect(resultOf(replied.response)).toMatchObject({
        message: {
          from_handle: `run:${runId}`,
          to_handle: `dispatch:${dispatchId}`,
          thread_id: id
        },
        question: { status: 'answered', answer_body: ANSWER }
      })
      const resumed = await invoke(['ask', '--resume', id, '--timeout-ms', '1000'])
      expect(resumed.exit, JSON.stringify(resumed.response)).toBe(0)
      expect(resultOf(resumed.response)).toMatchObject({ messageId: id, answer: ANSWER })
      expect(db.getInbox(20).filter((message) => message.type === 'question')).toHaveLength(1)
    })
  }, 45_000)

  it('refuses unresolved or unauthorized handles without group fallback or a durable question', async () => {
    await withAskSocket(async (runId) => {
      const { exit, response } = await ask('@neo')
      expect(exit).not.toBe(0)
      expect(response).toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: 'Ask handle does not name the current coordinator of your owning Run.'
        }
      })
      if (!isRecord(response)) {
        throw new Error('Expected JSON refusal')
      }
      const { error } = response
      const assertSameRefusal = async (to: string) => {
        const denied = await ask(to)
        expect(denied.exit).toBe(exit)
        expect(denied.response).toMatchObject({ ok: false, error })
      }

      await assertSameRefusal('@kelp')
      terminalMentionHandleStore(db).save('retired-test-pane', 'old-pty')
      await assertSameRefusal('@old-pty')
      await host.deps.store.assignMentionHandle(PEER_CHAT, () => 'neon')
      await assertSameRefusal('@neon')
      await host.deps.store.assignMentionHandle(PEER_CHAT, () => 'kelp')
      await host.deps.store.setSessionTabVisibility(COORDINATOR, false)
      await assertSameRefusal('@neon')
      await host.deps.store.setSessionTabVisibility(COORDINATOR, true)
      await host.deps.store.assignMentionHandle(COORDINATOR, () => 'new-neon')
      await assertSameRefusal('@neon')
      terminalMentionHandleStore(db).save('legacy-test-pane', 'new-neon')
      await assertSameRefusal('@new-neon')
      await host.deps.store.assignMentionHandle(COORDINATOR, () => 'neon')
      db.db
        .prepare('UPDATE runs SET consumer_generation = consumer_generation + 1 WHERE id = ?')
        .run(runId)
      await assertSameRefusal('@neon')

      const group = await ask('@all')
      expect(group.response).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument', message: expect.stringContaining('group addresses') }
      })
      expect(db.getInbox(20).filter((message) => message.type === 'question')).toEqual([])
      await call('orchestration.runUse', { id: runId }, { sessionId: COORDINATOR })
      const direct = await ask(`run:${runId}`)
      expect(direct.exit, JSON.stringify(direct.response)).toBe(0)
      expect(db.getInbox(20)).toMatchObject([{ type: 'question', to_handle: `run:${runId}` }])
    })
  }, 45_000)
})
