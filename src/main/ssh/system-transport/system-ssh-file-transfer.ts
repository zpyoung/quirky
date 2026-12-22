import { DirectoryTransferBudget } from '../ssh-directory-transfer-budget'
import { spawn } from 'node:child_process'
import { lstat, opendir } from 'node:fs/promises'
import { join as pathJoin } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { SshTarget } from '../../../shared/ssh-types'
import { quotePosixShell } from '../../../shared/shell-argument-quoting'
import { wrapRemoteCommandForPosixShell } from '../ssh-posix-command-wrapper'
import { findSystemSsh } from './system-ssh-binary'
import { buildSshArgs, type SystemSshBuildArgsOptions } from './system-ssh-args'
import { terminateSystemSsh } from './system-ssh-termination'
import { joinRemotePath, type RemoteHostPlatform } from '../ssh-remote-platform'
import {
  awaitWithSystemSshAbort,
  killProcess,
  throwIfAborted,
  waitForProcess,
  type ProcessResult
} from './system-ssh-operation-lifecycle'
import { writeBufferViaSystemSsh } from './system-ssh-file-binary-transfer'

type SystemSshOperationOptions = SystemSshBuildArgsOptions & {
  signal?: AbortSignal
  hostPlatform?: RemoteHostPlatform
}

export async function uploadDirectoryViaSystemSsh(
  target: SshTarget,
  localDir: string,
  remoteDir: string,
  options?: SystemSshOperationOptions
): Promise<void> {
  throwIfAborted(options?.signal)

  const sshPath = findSystemSsh()
  if (!sshPath) {
    throw new Error('No system ssh binary found. Install OpenSSH to use system SSH transport.')
  }

  const tarCreate = spawn('tar', ['-czf', '-', '-C', localDir, '.'], {
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const remoteCommand = `mkdir -p ${quotePosixShell(remoteDir)} && tar -xzf - -C ${quotePosixShell(remoteDir)}`
  const sshExtract = spawn(
    sshPath,
    [...buildSshArgs(target, options), wrapRemoteCommandForPosixShell(remoteCommand)],
    {
      stdio: ['pipe', 'pipe', 'pipe']
    }
  )

  let tarResult: ProcessResult | null = null
  let sshResult: ProcessResult | null = null
  try {
    ;[tarResult, sshResult] = await awaitWithSystemSshAbort(
      options?.signal,
      () => {
        killProcess(tarCreate)
        terminateSystemSsh(sshExtract)
      },
      settleUploadPipeline(
        waitForProcess(tarCreate, 'local tar relay upload'),
        waitForProcess(sshExtract, 'system ssh relay upload', 'remote'),
        pipeline(tarCreate.stdout!, sshExtract.stdin!)
      )
    )
  } catch (err) {
    killProcess(tarCreate)
    terminateSystemSsh(sshExtract)
    throw err
  }

  if (tarResult?.stderr.trim()) {
    console.warn(`[ssh-system] ${tarResult.label} stderr: ${tarResult.stderr.trim()}`)
  }
  if (sshResult?.stderr.trim()) {
    console.warn(`[ssh-system] ${sshResult.label} stderr: ${sshResult.stderr.trim()}`)
  }
}

/** Local tar can fail downstream only after the far end stops reading, which rejects the pipe first; any other tar failure caused the remote EOF. */
async function settleUploadPipeline(
  local: Promise<ProcessResult>,
  remote: Promise<ProcessResult>,
  pipe: Promise<void>
): Promise<readonly [ProcessResult, ProcessResult]> {
  const [tar, ssh, piped] = await Promise.allSettled([local, remote, pipe])
  if (tar.status === 'rejected') {
    throw ssh.status === 'rejected' && piped.status === 'rejected' ? ssh.reason : tar.reason
  }
  if (ssh.status === 'rejected') {
    throw ssh.reason
  }
  if (piped.status === 'rejected') {
    throw piped.reason
  }
  return [tar.value, ssh.value]
}

export async function writeFileViaSystemSsh(
  target: SshTarget,
  remotePath: string,
  contents: string,
  options?: SystemSshOperationOptions
): Promise<void> {
  throwIfAborted(options?.signal)
  await writeBufferViaSystemSsh(target, remotePath, Buffer.from(contents, 'utf-8'), options)
}

export type LocalUploadPlan = {
  directories: string[]
  files: { localPath: string; remotePath: string }[]
}

/** The plan carries paths only; the bytes go per file. */
export async function collectLocalUploadPlan(
  localDir: string,
  remoteDir: string,
  signal: AbortSignal | undefined,
  plan: LocalUploadPlan = { directories: [], files: [] },
  budget = new DirectoryTransferBudget(),
  depth = 0
): Promise<LocalUploadPlan> {
  throwIfAborted(signal)
  budget.record([localDir, remoteDir], depth)
  plan.directories.push(remoteDir)
  for await (const entry of await opendir(localDir)) {
    throwIfAborted(signal)
    const localPath = pathJoin(localDir, entry.name)
    const remotePath = joinRemotePath(remoteDir, entry.name)
    const statResult = await lstat(localPath)
    if (statResult.isSymbolicLink() || (!statResult.isFile() && !statResult.isDirectory())) {
      continue
    }
    if (statResult.isDirectory()) {
      await collectLocalUploadPlan(localPath, remotePath, signal, plan, budget, depth + 1)
      continue
    }
    budget.record([localPath, remotePath], depth + 1)
    plan.files.push({ localPath, remotePath })
  }
  return plan
}
