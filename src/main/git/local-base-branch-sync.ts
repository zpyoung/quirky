import { resolve } from 'node:path'
import { isSafeGitRefName } from '../../shared/git-status-upstream-ref'
import { isShowRefNoMatchError } from '../../shared/git-show-ref-no-match'
import { parseWorktreeList } from '../../shared/git-worktree-porcelain-parser'
import { isBranchReservedByWorktreeOperation } from '../../shared/git-worktree-admin'
import type {
  LocalBaseBranchSyncAction,
  LocalBaseBranchSyncResult,
  LocalBaseOnlyCommits
} from '../../shared/worktree/base-ref-drift-types'
import { gitExecFileAsync } from './runner'
import { acquireGitAdmission } from './command-runner/git-subprocess-admission'
import { runWithGitReadCacheInvalidation } from './status'
import { foldGitRefNameCase } from './repo-branch-conflict'
import type { GitRuntimeOptions } from './git-runtime-options'

const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const TIMEOUT = 10_000
const LIFETIME_MS = 60 * 60_000
const MAX_RECEIPTS = 32

type Snapshot = Omit<LocalBaseOnlyCommits, 'ahead'> & { localBranch: string }
type Receipt = {
  caller: string
  repository: Promise<string>
  snapshot: Snapshot
  result: Promise<LocalBaseBranchSyncResult>
  createdAt: number
  running: boolean
  undoing: boolean
  undone: boolean
  reconciliation?: Promise<LocalBaseBranchSyncResult>
  reconciled?: LocalBaseBranchSyncResult
}

const receipts = new Map<string, Receipt>()

export async function runLocalBaseBranchSync(
  cwd: string,
  caller: string,
  action: LocalBaseBranchSyncAction,
  options: GitRuntimeOptions
): Promise<LocalBaseBranchSyncResult> {
  const gitOptions = { cwd, ...options, timeout: TIMEOUT, admissionTier: 'interactive' as const }
  const commonDir = async (): Promise<string> => {
    const { stdout } = await gitExecFileAsync(['rev-parse', '--git-common-dir'], gitOptions)
    return resolve(cwd, stdout.replace(/\r?\n$/, ''))
  }
  const at = Date.now()
  for (const [id, receipt] of receipts) {
    if (
      !receipt.running &&
      !receipt.undoing &&
      !receipt.reconciliation &&
      at - receipt.createdAt > LIFETIME_MS
    ) {
      receipts.delete(id)
    }
  }
  const previous = receipts.get(action.operationId)
  if (previous) {
    if (
      previous.caller !== caller ||
      !(await previous.repository
        .then(async (path) => path === (await commonDir()))
        .catch(() => false))
    ) {
      return { status: 'failed', reason: 'unknown' }
    }
    if (receipts.get(action.operationId) !== previous) {
      return { status: 'failed', reason: 'unknown' }
    }
    if (action.kind === 'status' && previous.running) {
      return { status: 'running' }
    }
    let result = previous.reconciled ?? (await previous.result)
    if (result.status === 'uncertain' && result.backupBranch && action.kind === 'status') {
      const backupBranch = result.backupBranch
      const { localBranch, localOid, remoteOid } = previous.snapshot
      previous.reconciliation ??= gitExecFileAsync(
        ['rev-parse', '--verify', `refs/heads/${localBranch}`],
        gitOptions
      )
        .then(async ({ stdout }) => {
          if (
            stdout.trim() === remoteOid &&
            (
              await gitExecFileAsync(
                ['rev-parse', '--verify', `refs/heads/${backupBranch}`],
                gitOptions
              )
            ).stdout.trim() === localOid
          ) {
            previous.reconciled = { status: 'synced', backupBranch }
            return previous.reconciled
          }
          return { status: 'uncertain', backupBranch } as const
        })
        .catch(() => ({ status: 'uncertain', backupBranch }) as const)
        .finally(() => {
          previous.reconciliation = undefined
        })
      result = await previous.reconciliation
    }
    if (action.kind !== 'undo') {
      return result
    }
    if (result.status !== 'synced' || previous.undoing || previous.undone) {
      return { status: 'failed', reason: 'unknown' }
    }
    previous.undoing = true
    try {
      const restored = await writeBranchSync(previous.snapshot, gitOptions, result.backupBranch)
      previous.undone = restored.status === 'restored' || restored.status === 'uncertain'
      return restored
    } finally {
      previous.undoing = false
    }
  }
  if (action.kind !== 'sync') {
    return { status: 'failed', reason: 'unknown' }
  }
  if (receipts.size >= MAX_RECEIPTS) {
    for (const [id, receipt] of receipts) {
      if (!receipt.running && !receipt.undoing && !receipt.reconciliation) {
        receipts.delete(id)
        break
      }
    }
  }
  if (receipts.size >= MAX_RECEIPTS) {
    return { status: 'failed', reason: 'busy' }
  }
  const repository = commonDir()
  const snapshot = action.snapshot
  const result = repository
    .then(() => writeBranchSync(snapshot, gitOptions))
    .catch((): LocalBaseBranchSyncResult => ({ status: 'failed', reason: 'unverifiable' }))
  const receipt: Receipt = {
    caller,
    repository,
    snapshot,
    result,
    createdAt: at,
    running: true,
    undoing: false,
    undone: false
  }
  receipts.set(action.operationId, receipt)
  return result.finally(() => {
    receipt.running = false
  })
}

async function writeBranchSync(
  snapshot: Snapshot,
  options: GitRuntimeOptions & { cwd: string; timeout: number },
  undoBackup?: string
): Promise<LocalBaseBranchSyncResult> {
  const { localBranch, localOid, remoteOid, remoteTrackingRef } = snapshot
  const ref = `refs/heads/${localBranch}`
  if (
    !isSafeGitRefName(ref) ||
    !remoteTrackingRef.startsWith('refs/remotes/') ||
    !isSafeGitRefName(remoteTrackingRef) ||
    !OID.test(localOid) ||
    !OID.test(remoteOid) ||
    /^0+$/.test(localOid) ||
    /^0+$/.test(remoteOid) ||
    localOid.length !== remoteOid.length
  ) {
    return { status: 'failed', reason: 'not_eligible' }
  }
  const argv = ['-c', 'core.hooksPath=/dev/null', 'update-ref', '--no-deref', '--stdin']
  const grant = await acquireGitAdmission({
    args: argv,
    cwd: options.cwd,
    tier: 'interactive',
    wslDistro: options.wslDistro
  })
  let backupBranch = undoBackup
  let writeStarted = false
  try {
    const run = (args: string[]) => gitExecFileAsync(args, { ...options, admissionExempt: true })
    try {
      await run(['symbolic-ref', '--quiet', ref])
      return { status: 'failed', reason: 'not_eligible' }
    } catch (error) {
      if (!isShowRefNoMatchError(error)) {
        throw error
      }
    }
    if (!undoBackup) {
      const { stdout: shallow } = await run(['rev-parse', '--is-shallow-repository'])
      const { stdout: ahead } = await run(['rev-list', '--count', `${remoteOid}..${localOid}`])
      if (shallow.trim() !== 'false' || !(Number(ahead.trim()) > 0)) {
        return { status: 'failed', reason: 'not_eligible' }
      }
      const { stdout: refs } = await run([
        'for-each-ref',
        '--format=%(refname:lstrip=2)',
        'refs/heads/'
      ])
      const taken = refs.split(/\r?\n/).filter(Boolean).map(foldGitRefNameCase)
      for (let i = 1; i <= 100; i++) {
        const candidate = `${localBranch}-backup${i > 1 ? `-${i}` : ''}`
        const folded = foldGitRefNameCase(candidate)
        if (
          isSafeGitRefName(`refs/heads/${candidate}`) &&
          !taken.some(
            (name) =>
              name === folded || name.startsWith(`${folded}/`) || folded.startsWith(`${name}/`)
          )
        ) {
          backupBranch = candidate
          break
        }
      }
    }
    if (!backupBranch) {
      return { status: 'failed', reason: 'not_eligible' }
    }
    const backupRef = `refs/heads/${backupBranch}`
    const { stdout } = await run(['worktree', 'list', '--porcelain'])
    const rows = parseWorktreeList(stdout)
    if (!rows.length) {
      return { status: 'failed', reason: 'unverifiable' }
    }
    if (
      rows.some((row) => foldGitRefNameCase(row.branch) === foldGitRefNameCase(ref)) ||
      (await isBranchReservedByWorktreeOperation(options.cwd, localBranch, rows, {
        ...options,
        signal: AbortSignal.timeout(TIMEOUT)
      }))
    ) {
      return { status: 'failed', reason: 'checked_out' }
    }
    const stdin = undoBackup
      ? `verify ${backupRef} ${localOid}\nupdate ${ref} ${localOid} ${remoteOid}\n`
      : `verify ${remoteTrackingRef} ${remoteOid}\ncreate ${backupRef} ${localOid}\nupdate ${ref} ${remoteOid} ${localOid}\n`
    writeStarted = true
    await runWithGitReadCacheInvalidation(() =>
      gitExecFileAsync(argv, { ...options, stdin, admissionExempt: true, terminationBarrier: true })
    )
    return undoBackup ? { status: 'restored', backupBranch } : { status: 'synced', backupBranch }
  } catch (error) {
    if (!writeStarted) {
      return { status: 'failed', reason: 'unverifiable' }
    }
    if (
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'number' &&
      error.code > 0
    ) {
      return { status: 'failed', reason: 'changed' }
    }
    return { status: 'uncertain', backupBranch }
  } finally {
    grant.release()
  }
}
