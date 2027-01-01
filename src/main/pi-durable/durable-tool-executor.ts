import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import {
  canonicalEffectInput,
  decideEffect,
  type EffectIdentity,
  type EffectObservation
} from '../../packages/plugin-sdk/effect-receipts'
import { namesRepositoryMetadata } from '../../shared/plugins/source-snapshots'
import { writePluginFileAtomically } from '../plugins/plugin-atomic-file-write'
import {
  PiDurableToolRefusal,
  durableScopeKey,
  type PiDurableToolScope
} from './durable-tool-scope'
import type { PiDurableToolReceipts } from './durable-tool-receipts'

export const MAX_TOOL_FILE_BYTES = 256 * 1024

export type PiDurableWriteRequest = {
  operationId: string
  taskId: string
  path: string
  content: string
  expectedDigest: string | null
  inputDigest: string
}

export type PiDurableWriteOutcome = {
  status: 'applied' | 'replayed'
  path: string
  preimageDigest: string | null
  postimageDigest: string
  bytes: number
}

export type PiDurableReadOutcome = {
  path: string
  content: string
  digest: string
  bytes: number
}

export function digestOfText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** The digest a write approval binds to: the whole normalized request, never a model summary. */
export function writeInputDigest(request: {
  path: string
  content: string
  expectedDigest: string | null
}): string {
  return createHash('sha256')
    .update(
      canonicalEffectInput({
        tool: 'write_file',
        path: request.path,
        content: request.content,
        expectedDigest: request.expectedDigest
      })
    )
    .digest('hex')
}

function refusal(code: PiDurableToolRefusal['code'], message: string): PiDurableToolRefusal {
  return new PiDurableToolRefusal(code, message)
}

function inside(root: string, candidate: string): boolean {
  if (candidate === root) {
    return true
  }
  const rel = relative(root, candidate)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`)
}

type ContainedPath = { absolute: string; relativePath: string }

/**
 * Checks a workspace-relative path against the scope root. Existing ancestors are resolved
 * through links; a link that leaves the root, a linked final file, and any `.git` segment are
 * refused. A missing final file is fine: its parent must still resolve inside.
 */
export async function containedToolPath(
  scope: PiDurableToolScope,
  relativePath: string
): Promise<ContainedPath> {
  if (
    !relativePath ||
    relativePath.includes('\0') ||
    relativePath.startsWith('/') ||
    relativePath.startsWith('~')
  ) {
    throw refusal('path-escape', 'That path is not inside this workspace.')
  }
  const segments = relativePath.split('/')
  if (
    namesRepositoryMetadata(relativePath) ||
    segments.some((segment) => segment === '' || segment === '.')
  ) {
    throw refusal('path-escape', 'That path is not inside this workspace.')
  }
  const candidate = resolve(scope.root, relativePath)
  if (!inside(scope.root, candidate)) {
    throw refusal('path-escape', 'That path is not inside this workspace.')
  }
  const final = await lstat(candidate).catch(() => null)
  if (final?.isSymbolicLink()) {
    throw refusal('symlink', 'That file is a link, so no tool touched it.')
  }
  let ancestor = final ? candidate : dirname(candidate)
  for (;;) {
    const info = await lstat(ancestor).catch(() => null)
    if (info) {
      const real = await realpath(ancestor)
      if (!inside(scope.root, real)) {
        throw refusal('symlink', 'That path passes through a link out of this workspace.')
      }
      break
    }
    if (ancestor === scope.root) {
      break
    }
    ancestor = dirname(ancestor)
  }
  return { absolute: candidate, relativePath: relative(scope.root, candidate).split(sep).join('/') }
}

async function readContainedText(
  scope: PiDurableToolScope,
  relativePath: string
): Promise<{ text: string; digest: string; bytes: number; mode: number }> {
  const { absolute } = await containedToolPath(scope, relativePath)
  let info
  try {
    info = await stat(absolute)
  } catch {
    throw refusal('file-missing', 'That file does not exist in this workspace.')
  }
  if (!info.isFile()) {
    throw refusal('not-a-file', 'That is not a file in this workspace.')
  }
  if (info.size > MAX_TOOL_FILE_BYTES) {
    throw refusal('file-too-large', 'That file is too large for a tool to read or write.')
  }
  const bytes = await readFile(absolute)
  if (bytes.includes(0)) {
    throw refusal('binary-file', 'That file is not text, so no tool read it.')
  }
  const text = bytes.toString('utf8')
  return { text, digest: digestOfText(text), bytes: bytes.byteLength, mode: info.mode & 0o7777 }
}

export type PiDurableToolExecutorDeps = {
  resolveScope: () => Promise<PiDurableToolScope>
  receipts: PiDurableToolReceipts
  /** False once the chat was stopped, replaced or closed; checked before every effect. */
  isActive: () => boolean
  /**
   * Identity of the activity epoch a call is admitted under, captured when the call arrives
   * (before any lock queue or filesystem await) and rechecked at every effect gate. A stop
   * followed by the revive that re-arms a later dispatch replaces it, so a call admitted
   * under the stopped epoch can never land merely because the chat is active again.
   */
  activityToken?: () => unknown
  /** The pinned worker build; a write planned under another build cannot replay. */
  toolBuild: string
  /** Consumes the owner approval for this exact write digest; throws a refusal when none holds. */
  consumeApproval?: (request: PiDurableWriteRequest, scopeKey: string) => void
  onReceiptFailed?: (error: unknown) => void
}

/**
 * Runs the scoped tools on the execution host. Every operation re-resolves the workspace,
 * rechecks authority, and (for writes) records an intent before the effect and its outcome
 * after it. A write is a compare-and-swap on the preimage digest, applied atomically.
 */
export class PiDurableToolExecutor {
  private readonly locks = new Map<string, Promise<unknown>>()

  constructor(private readonly deps: PiDurableToolExecutorDeps) {}

  async readFile(path: string): Promise<PiDurableReadOutcome> {
    const token = this.deps.activityToken?.()
    const scope = await this.deps.resolveScope()
    this.requireActive(token)
    const { text, digest, bytes } = await readContainedText(scope, path)
    this.requireActive(token)
    return { path, content: text, digest, bytes }
  }

  /** Whether an earlier write by this task is proven applied, proven not applied, or unknown. */
  async receiptState(taskId: string): Promise<'applied' | 'not-applied' | 'unknown'> {
    const scope = await this.deps.resolveScope().catch(() => null)
    if (!scope) {
      return 'unknown'
    }
    let state: 'applied' | 'not-applied' | 'unknown' = 'unknown'
    for (const effect of this.deps.receipts.byTask(taskId)) {
      if (effect.state === 'succeeded') {
        return 'applied'
      }
      if (effect.state === 'failed') {
        state = 'not-applied'
        continue
      }
      const observed = await this.observe(scope, effect.meta.path, effect.meta)
      if (observed === 'applied') {
        return 'applied'
      }
      if (observed === 'not-applied') {
        state = 'not-applied'
      }
    }
    return state
  }

  async writeFile(request: PiDurableWriteRequest): Promise<PiDurableWriteOutcome> {
    const token = this.deps.activityToken?.()
    return this.locked(request.path, () => this.writeLocked(request, token))
  }

  private async locked<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve()
    const current = previous.catch(() => undefined).then(run)
    this.locks.set(key, current)
    try {
      return await current
    } finally {
      if (this.locks.get(key) === current) {
        this.locks.delete(key)
      }
    }
  }

  /** Re-resolves the scope after an awaited phase and refuses unless the grant and exact scope key still hold. */
  private async revalidateScope(scope: PiDurableToolScope, token?: unknown): Promise<void> {
    const fresh = await this.deps.resolveScope()
    this.requireActive(token)
    if (!fresh.grantEstablished || durableScopeKey(fresh) !== durableScopeKey(scope)) {
      throw refusal(
        'scope-unavailable',
        'This host no longer has an approved workspace grant for this chat, so no edit ran.'
      )
    }
  }

  private requireActive(token?: unknown): void {
    const admitted =
      this.deps.isActive() && (token === undefined || this.deps.activityToken?.() === token)
    if (!admitted) {
      throw refusal('stopped', 'This chat was stopped, so no tool ran.')
    }
  }

  private identity(request: PiDurableWriteRequest, scope: PiDurableToolScope): EffectIdentity {
    return {
      v: 1,
      kind: 'pi-durable.write_file',
      operationId: request.operationId,
      hostId: scope.hostId,
      workspaceId: scope.workspaceId,
      taskId: request.taskId,
      attempt: null,
      inputDigest: createHash('sha256')
        .update(
          canonicalEffectInput({ inputDigest: request.inputDigest, build: this.deps.toolBuild })
        )
        .digest('hex'),
      observedRevision: null,
      authorizedBy: { kind: 'owner', id: request.taskId, epoch: null },
      policy: 'after-failure'
    }
  }

  private async observe(
    scope: PiDurableToolScope,
    path: string,
    meta: { preimageDigest: string | null; postimageDigest: string }
  ): Promise<'applied' | 'not-applied' | 'unknown'> {
    let digest: string | null = null
    try {
      digest = (await readContainedText(scope, path)).digest
    } catch (error) {
      if (error instanceof PiDurableToolRefusal && error.code === 'file-missing') {
        digest = null
      } else {
        return 'unknown'
      }
    }
    if (digest === meta.postimageDigest) {
      return 'applied'
    }
    return digest === meta.preimageDigest ? 'not-applied' : 'unknown'
  }

  private async writeLocked(
    request: PiDurableWriteRequest,
    token?: unknown
  ): Promise<PiDurableWriteOutcome> {
    const contentBytes = Buffer.byteLength(request.content, 'utf8')
    if (contentBytes > MAX_TOOL_FILE_BYTES) {
      throw refusal('file-too-large', 'That edit is too large for a tool to write.')
    }
    if (request.content.includes('\0')) {
      throw refusal('binary-file', 'That edit is not text, so no tool wrote it.')
    }
    // The worker's digest is a claim: recompute it from the arguments actually received and
    // refuse anything the owner did not approve under that exact digest.
    const boundDigest = writeInputDigest({
      path: request.path,
      content: request.content,
      expectedDigest: request.expectedDigest
    })
    if (boundDigest !== request.inputDigest) {
      throw refusal(
        'operation-conflict',
        'This edit changed since it was approved, so it did not run.'
      )
    }
    const scope = await this.deps.resolveScope()
    this.requireActive(token)
    if (!scope.grantEstablished) {
      throw refusal(
        'scope-unavailable',
        'This host has no approved workspace grant for this chat, so no edit ran.'
      )
    }
    const postimageDigest = digestOfText(request.content)
    const identity = this.identity(request, scope)
    const stored = this.deps.receipts.stored(request.operationId)

    if (stored) {
      const observed = await this.observe(scope, stored.meta.path, stored.meta)
      const observation: EffectObservation =
        observed === 'applied' ? 'started' : observed === 'not-applied' ? 'not-started' : 'unknown'
      const decision = decideEffect({
        stored: { identity: stored.identity, state: stored.state },
        current: identity,
        observed: stored.state === 'executing' ? observation : undefined
      })
      if (decision === 'conflict') {
        throw refusal(
          'operation-conflict',
          'This operation was already planned differently, so it did not run again.'
        )
      }
      if (decision === 'replay') {
        if (observed === 'applied') {
          try {
            this.deps.receipts.recordApplied(request.operationId, stored.meta.postimageDigest)
          } catch (error) {
            this.deps.onReceiptFailed?.(error)
          }
          return {
            status: 'replayed',
            path: request.path,
            preimageDigest: stored.meta.preimageDigest,
            postimageDigest: stored.meta.postimageDigest,
            bytes: contentBytes
          }
        }
        if (stored.state === 'succeeded') {
          return {
            status: 'replayed',
            path: request.path,
            preimageDigest: stored.meta.preimageDigest,
            postimageDigest: stored.postimageDigest ?? stored.meta.postimageDigest,
            bytes: contentBytes
          }
        }
        throw refusal('approval-consumed', 'This edit already ran, so it was not repeated.')
      }
      if (decision === 'hold' || decision === 'reconcile') {
        throw refusal(
          'outcome-unknown',
          'An earlier attempt at this edit cannot be proven either way, so it was not repeated.'
        )
      }
      if (stored.meta.path !== request.path) {
        throw refusal(
          'operation-conflict',
          'This operation was already planned for another path, so it did not run.'
        )
      }
    }

    const { absolute } = await containedToolPath(scope, request.path)
    let preimageDigest: string | null = null
    let existingMode: number | undefined
    try {
      const current = await readContainedText(scope, request.path)
      preimageDigest = current.digest
      existingMode = current.mode
    } catch (error) {
      if (!(error instanceof PiDurableToolRefusal && error.code === 'file-missing')) {
        throw error
      }
    }
    // Null expects the file absent: a file created after approval is never overwritten blind.
    if (request.expectedDigest !== preimageDigest) {
      throw refusal(
        'preimage-mismatch',
        'That file changed since it was read, so the edit was not applied.'
      )
    }
    if (stored && stored.meta.preimageDigest !== preimageDigest) {
      throw refusal(
        'preimage-mismatch',
        'That file changed since the first attempt, so the edit was not retried.'
      )
    }
    await this.revalidateScope(scope, token)
    this.deps.consumeApproval?.(request, durableScopeKey(scope))
    if (!this.deps.receipts.stored(request.operationId)) {
      this.deps.receipts.recordIntent(identity, {
        path: request.path,
        preimageDigest,
        postimageDigest
      })
    }
    this.requireActive(token)
    try {
      await writePluginFileAtomically(absolute, request.content, {
        mode: existingMode,
        beforeRenameAsync: async () => {
          await this.revalidateScope(scope, token)
        },
        beforeRename: () => {
          // The rename is the effect: authority, root, containment and the preimage are all
          // rechecked synchronously against it, so an editor racing the write wins instead
          // of being overwritten.
          this.requireActive(token)
          if (realpathSync(scope.root) !== scope.root) {
            throw refusal('moved-root', 'This chat\u2019s workspace moved during the edit.')
          }
          const parent = realpathSync(dirname(absolute))
          if (!inside(scope.root, parent)) {
            throw refusal('symlink', 'That path passes through a link out of this workspace.')
          }
          let nowDigest: string | null = null
          if (existsSync(absolute)) {
            if (lstatSync(absolute).isSymbolicLink()) {
              throw refusal('symlink', 'That file is a link, so no tool touched it.')
            }
            nowDigest = digestOfText(readFileSync(absolute, 'utf8'))
          }
          if (nowDigest !== preimageDigest) {
            throw refusal(
              'preimage-mismatch',
              'That file changed while the edit was written, so it was not applied.'
            )
          }
        }
      })
    } catch (error) {
      this.deps.receipts.recordFailed(request.operationId, String(error))
      throw error
    }
    try {
      this.deps.receipts.recordApplied(request.operationId, postimageDigest)
    } catch (error) {
      this.deps.onReceiptFailed?.(error)
    }
    return {
      status: 'applied',
      path: request.path,
      preimageDigest,
      postimageDigest,
      bytes: contentBytes
    }
  }
}
