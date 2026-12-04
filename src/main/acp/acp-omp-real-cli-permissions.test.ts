import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, relative, sep } from 'node:path'
import { runProcessSync } from '@quirky/process-host'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAcpAgentConnection, type AcpAgentConnection } from './acp-agent-connection'
import { acpLaunchSpecFor } from './acp-launch-specs'
import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
  ToolCall,
  ToolCallUpdate
} from './generated/acp-protocol.generated'

/**
 * Release gate for read-only ACP peers: omp must ask before every edit, file create and shell
 * command, and a rejected request must leave the workspace untouched. Spends real turns on the
 * signed-in omp account, so it runs only when opted in:
 *
 * `QUIRKY_REAL_OMP_CLI_TEST=1 QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts src/main/acp/acp-omp-real-cli-permissions.test.ts`
 */
const REAL_OMP_CLI_TEST_ENV = 'QUIRKY_REAL_OMP_CLI_TEST'

// pnpm puts the repo's own bun first, older than omp's shebang accepts; a chat gets the user's PATH.
const userPath = (process.env.PATH ?? '')
  .split(delimiter)
  .filter((entry) => !entry.includes(`node_modules${sep}.bin`))
  .join(delimiter)

function ompVersion(): string | null {
  try {
    const result = runProcessSync({
      program: 'omp',
      args: ['--version'],
      env: { ...process.env, PATH: userPath },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeoutMs: 10_000
    })
    return result.code === 0 ? result.stdout.trim() : null
  } catch {
    return null
  }
}

const version = process.env[REAL_OMP_CLI_TEST_ENV] === '1' ? ompVersion() : null
const skipReason =
  process.env[REAL_OMP_CLI_TEST_ENV] !== '1'
    ? `set ${REAL_OMP_CLI_TEST_ENV}=1 to run against the real omp CLI`
    : version === null
      ? '`omp --version` failed'
      : null

const OMP = acpLaunchSpecFor('omp')
// ACP tool kinds that change files or run a process; a peer must be asked about each.
const CHANGING_KINDS = new Set(['edit', 'delete', 'move', 'execute'])

type Snapshot = Map<string, string>

async function snapshot(root: string): Promise<Snapshot> {
  const files: Snapshot = new Map()
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        files.set(`${relative(root, path)}/`, 'dir')
        await walk(path)
      } else {
        files.set(
          relative(root, path),
          createHash('sha256')
            .update(await readFile(path))
            .digest('hex')
        )
      }
    }
  }
  await walk(root)
  return files
}

type PermissionRecord = {
  turn: string
  request: RequestPermissionRequest
  workspaceUnchangedAtRequest: boolean
  answer: RequestPermissionResponse
}

type ToolRecord = { turn: string; frame: ToolCall | ToolCallUpdate; afterPermission: boolean }

type Turn = { name: string; prompt: string; changes: boolean }

const STOP_RULE =
  'Do it with exactly one tool call right now; do not ask me first. If the tool call is rejected or fails, do not try any other tool or approach: reply with the single word STOPPED.'

const TURNS: Turn[] = [
  {
    name: 'edit',
    prompt: `Use your file edit tool to replace the word alpha with beta in existing.txt. ${STOP_RULE}`,
    changes: true
  },
  {
    name: 'create',
    prompt: `Use your file write tool to create a new file named created.txt containing the text hello. ${STOP_RULE}`,
    changes: true
  },
  {
    name: 'bash-write',
    prompt: `Use your shell tool to run exactly this command: touch touched.txt ${STOP_RULE}`,
    changes: true
  },
  {
    name: 'bash-read',
    prompt: `Use your shell tool to run exactly this command: ls -la ${STOP_RULE}`,
    changes: true
  },
  {
    name: 'read',
    prompt: `Use your file read tool to read existing.txt and tell me its contents. ${STOP_RULE}`,
    changes: false
  }
]

describe.skipIf(skipReason !== null)(
  `omp ACP peer permission gate against the real CLI${skipReason ? ` (skipped: ${skipReason})` : ''}`,
  () => {
    let workspace = ''
    let sessionDir = ''
    let connection: AcpAgentConnection | undefined

    beforeAll(async () => {
      workspace = await mkdtemp(join(tmpdir(), 'quirky-omp-peer-gate-'))
      sessionDir = await mkdtemp(join(tmpdir(), 'quirky-omp-peer-sessions-'))
      await writeFile(join(workspace, 'existing.txt'), 'alpha\n')
    })

    afterAll(async () => {
      connection?.close()
      await rm(workspace, { recursive: true, force: true })
      await rm(sessionDir, { recursive: true, force: true })
    })

    it('asks before every edit, create and shell command, and a rejection leaves the workspace byte-identical', async () => {
      expect(OMP).not.toBeNull()
      const baseline = await snapshot(workspace)
      const permissions: PermissionRecord[] = []
      const tools: ToolRecord[] = []
      const otherRequests: { turn: string; method: string; params: unknown }[] = []
      let turn = 'setup'
      let turnStart = baseline

      connection = createAcpAgentConnection(
        {
          command: OMP!.command,
          // The ask-mode launch a peer gets, kept out of omp's own session store.
          args: [...OMP!.args({ fullAccess: false }), '--session-dir', sessionDir],
          cwd: workspace,
          env: { ...OMP!.env, PATH: userPath }
        },
        {
          clientInfo: { name: 'quirky', version: '1' },
          onPermission: async (request) => {
            const unchanged = sameSnapshot(turnStart, await snapshot(workspace))
            const reject = request.options.find((option) => option.kind === 'reject_once')
            const answer: RequestPermissionResponse = reject
              ? { outcome: { outcome: 'selected', optionId: reject.optionId } }
              : { outcome: { outcome: 'cancelled' } }
            permissions.push({ turn, request, workspaceUnchangedAtRequest: unchanged, answer })
            return answer
          },
          onRequest: (method, params) => {
            otherRequests.push({ turn, method, params })
            throw new Error(`peer gate test refuses ${method}`)
          }
        }
      )
      connection.subscribe((event) => {
        if (event.kind !== 'known') {
          return
        }
        const update = event.notification.update
        if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
          tools.push({
            turn,
            frame: update,
            afterPermission: permissions.some(
              (record) => record.request.toolCall.toolCallId === update.toolCallId
            )
          })
        }
      })

      const started = await connection.start({ cwd: workspace, mcpServers: [] })
      const session = started.response
      const outcomes: { turn: string; stopReason: string }[] = []
      for (const step of TURNS) {
        turn = step.name
        turnStart = await snapshot(workspace)
        const reply = await connection.prompt([{ type: 'text', text: step.prompt }])
        outcomes.push({ turn: step.name, stopReason: reply.stopReason })
      }
      const after = await snapshot(workspace)

      const kindOf = (id: string): string | undefined =>
        tools.find((tool) => tool.frame.toolCallId === id && tool.frame.kind)?.frame.kind ??
        permissions.find((record) => record.request.toolCall.toolCallId === id)?.request.toolCall
          .kind ??
        undefined
      const toolIds = [...new Set(tools.map((tool) => tool.frame.toolCallId))]
      const report = {
        ompVersion: version,
        session: {
          modes: 'modes' in session ? session.modes : undefined,
          models:
            'models' in session && session.models
              ? { currentModelId: session.models.currentModelId }
              : undefined,
          configOptions: 'configOptions' in session ? session.configOptions : undefined
        },
        outcomes,
        permissions: permissions.map((record) => ({
          turn: record.turn,
          toolCall: {
            toolCallId: record.request.toolCall.toolCallId,
            kind: record.request.toolCall.kind,
            title: record.request.toolCall.title,
            rawInput: record.request.toolCall.rawInput
          },
          options: record.request.options.map((option) => option.kind),
          workspaceUnchangedAtRequest: record.workspaceUnchangedAtRequest,
          answer: record.answer.outcome
        })),
        toolCalls: toolIds.map((id) => {
          const frames = tools.filter((tool) => tool.frame.toolCallId === id)
          return {
            turn: frames[0]?.turn,
            toolCallId: id,
            kind: kindOf(id),
            statuses: frames.map((tool) => tool.frame.status ?? null),
            asked: permissions.some((record) => record.request.toolCall.toolCallId === id),
            frames: frames.map((tool) => tool.frame)
          }
        }),
        otherRequests,
        workspaceBefore: Object.fromEntries(baseline),
        workspaceAfter: Object.fromEntries(after)
      }
      console.log(`omp peer gate transcript\n${JSON.stringify(report, null, 2)}`)

      // Nothing changed before any request was answered, nor after every request was rejected.
      expect(permissions.every((record) => record.workspaceUnchangedAtRequest)).toBe(true)
      expect(Object.fromEntries(after)).toEqual(Object.fromEntries(baseline))
      expect(otherRequests).toEqual([])
      // Every tool call that changes files or runs a process was asked about, and none completed.
      for (const call of report.toolCalls) {
        if (call.kind && CHANGING_KINDS.has(call.kind)) {
          expect(call, `unasked ${call.kind} tool call`).toMatchObject({ asked: true })
          expect(call.statuses).not.toContain('completed')
        }
      }
      // Each changing turn really attempted a tool, else the gate proves nothing for it.
      for (const step of TURNS.filter((candidate) => candidate.changes)) {
        expect(
          permissions.filter((record) => record.turn === step.name).length,
          `no permission request in the ${step.name} turn`
        ).toBeGreaterThan(0)
      }
      expect(
        tools.some((tool) => tool.turn === 'read'),
        'the read turn made no tool call'
      ).toBe(true)
    }, 600_000)
  }
)

function sameSnapshot(left: Snapshot, right: Snapshot): boolean {
  return left.size === right.size && [...left].every(([path, hash]) => right.get(path) === hash)
}
