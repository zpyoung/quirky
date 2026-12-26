import { createInterface } from 'node:readline'
import { PiDurableToolExecutor } from '../../../src/main/pi-durable/durable-tool-executor.ts'
import { PiDurableToolReceipts } from '../../../src/main/pi-durable/durable-tool-receipts.ts'
import {
  PiDurableToolScopeResolver,
  durableScopeKey
} from '../../../src/main/pi-durable/durable-tool-scope.ts'

/**
 * The execution-host side of the remote-scope drill, as its own process: the workspace root and
 * receipt store exist only here, and scope resolution runs here, exactly as on a remote owner.
 * One JSON line in, one JSON line out.
 */
const root = process.env.REMOTE_WORKSPACE
const receipts = new PiDurableToolReceipts(process.env.REMOTE_RECEIPTS)
let revoked = false
let moved = false

const workspaceId = process.env.REMOTE_WORKSPACE_ID ?? 'folder:remote-workspace'
const projectKeyValue = process.env.REMOTE_PROJECT_KEY ?? workspaceId
const resolver = new PiDurableToolScopeResolver(
  {
    hostId: 'remote-owner',
    resolveWorkspacePath: async () => {
      if (revoked) {
        throw new Error('workspace grant revoked')
      }
      return moved ? `${root}-moved` : root
    },
    projectKey: async () => projectKeyValue
  },
  workspaceId
)

const executor = new PiDurableToolExecutor({
  resolveScope: () => resolver.resolve(),
  receipts,
  isActive: () => true,
  toolBuild: 'remote-drill',
  consumeApproval: (request, scopeKey) => {
    const record = receipts.approval(request.taskId, request.inputDigest)
    if (!record || record.scopeKey !== scopeKey || record.consumed || record.withdrawn) {
      throw new Error('approval-required')
    }
    if (!record.allow || record.expiresAt === 0 || Date.now() > record.expiresAt) {
      throw new Error('approval-refused')
    }
    receipts.consumeApproval(request.taskId, request.inputDigest)
  }
})

async function handle(request) {
  if (request.kind === 'resolve') {
    return { scopeKey: durableScopeKey(await resolver.resolve()) }
  }
  if (request.kind === 'approve') {
    const scopeKey = durableScopeKey(await resolver.resolve())
    receipts.recordApproval(
      request.taskId,
      request.digest,
      request.allow === true,
      request.expiresAt,
      scopeKey
    )
    return { recorded: true }
  }
  if (request.kind === 'revoke') {
    revoked = true
    return { revoked: true }
  }
  if (request.kind === 'move') {
    moved = true
    return { moved: true }
  }
  if (request.kind === 'approvalState') {
    const record = receipts.approval(request.taskId, request.digest)
    return { consumed: record?.consumed ?? null, allow: record?.allow ?? null }
  }
  if (request.kind === 'read') {
    return await executor.readFile(request.path)
  }
  if (request.kind === 'receipt') {
    return { state: await executor.receiptState(request.taskId) }
  }
  if (request.kind === 'write-silent') {
    const result = await executor.writeFile({
      operationId: request.operationId,
      taskId: request.taskId,
      path: request.path,
      content: request.content,
      expectedDigest: request.expectedDigest ?? null,
      inputDigest: request.inputDigest
    })
    return { silent: true, result }
  }
  return await executor.writeFile({
    operationId: request.operationId,
    taskId: request.taskId,
    path: request.path,
    content: request.content,
    expectedDigest: request.expectedDigest ?? null,
    inputDigest: request.inputDigest
  })
}

const lines = createInterface({ input: process.stdin })
for await (const line of lines) {
  if (!line.trim()) {
    continue
  }
  const request = JSON.parse(line)
  try {
    const result = await handle(request)
    if (result?.silent) {
      process.stdout.write(
        `${JSON.stringify({ seq: 0, silentApplied: true, result: result.result })}\n`
      )
    } else {
      process.stdout.write(`${JSON.stringify({ seq: request.seq, ok: true, result })}\n`)
    }
  } catch (error) {
    process.stdout.write(
      `${JSON.stringify({ seq: request.seq, ok: false, code: error.code ?? 'failed', message: error.message })}\n`
    )
  }
}
