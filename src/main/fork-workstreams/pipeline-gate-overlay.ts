import { lstat, mkdir, rm, symlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { gitExecFileAsync } from '../git/runner'
import {
  resolveMemberRelativeFile,
  runShellCommand,
  writeUtf8NoFollow,
  type ShellCommandOutcome
} from './pipeline-gate-git'
import { fileErrorCode } from './workstream-folder'

const LINKABLE_DEPENDENCY_DIR_NAMES: Record<string, true> = {
  node_modules: true,
  '.venv': true,
  venv: true
}

const FORBIDDEN_BUILD_OUTPUT_NAMES: Record<string, true> = {
  dist: true,
  build: true,
  target: true,
  '.turbo': true,
  '.next': true
}

export async function restoreOverlayFile(memberPath: string, filePath: string): Promise<boolean> {
  const resolved = await resolveMemberRelativeFile(memberPath, filePath)
  if (!resolved) {
    return false
  }
  const inHead = await gitExecFileAsync(['cat-file', '-e', `HEAD:${resolved.gitRelPath}`], {
    cwd: memberPath
  })
    .then(() => true)
    .catch(() => false)
  await (inHead
    ? gitExecFileAsync(['checkout', 'HEAD', '--', resolved.gitRelPath], { cwd: memberPath })
    : rm(resolved.absPath, { force: true }))
  return true
}

export async function removeTempWorktree(memberPath: string, worktreePath: string): Promise<void> {
  try {
    await gitExecFileAsync(['worktree', 'remove', '--force', worktreePath], { cwd: memberPath })
  } catch {
    await rm(worktreePath, { recursive: true, force: true }).catch(() => undefined)
    await gitExecFileAsync(['worktree', 'prune'], { cwd: memberPath }).catch(() => undefined)
  }
}

export async function linkIgnoredDependencyDirs(
  memberPath: string,
  tempWorktreePath: string
): Promise<void> {
  const { stdout } = await gitExecFileAsync(
    ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory'],
    { cwd: memberPath }
  )
  const rawDirs = stdout
    .split(/\r?\n/)
    .map((line) => line.replace(/\/+$/, ''))
    .filter((line) => line.length > 0)

  for (const relDir of rawDirs) {
    const segments = relDir.split('/')
    const leaf = segments.at(-1)
    if (!leaf || !Object.hasOwn(LINKABLE_DEPENDENCY_DIR_NAMES, leaf)) {
      continue
    }
    if (segments.some((segment) => Object.hasOwn(FORBIDDEN_BUILD_OUTPUT_NAMES, segment))) {
      continue
    }
    const sourcePath = join(memberPath, relDir)
    const targetPath = join(tempWorktreePath, relDir)
    const alreadyExists = await lstat(targetPath)
      .then(() => true)
      .catch(() => false)
    if (alreadyExists) {
      continue
    }
    await mkdir(dirname(targetPath), { recursive: true })
    await symlink(sourcePath, targetPath, 'dir')
  }
}

export async function runInBaseTempWorktree(args: {
  memberPath: string
  tempWorktreePath: string
  startingCommit: string
  gitRelPath: string
  testFilePath: string
  lockedUtf8: string
  command: string
  timeoutSeconds: number
}): Promise<{ ok: true; outcome: ShellCommandOutcome } | { ok: false; summary: string }> {
  try {
    await mkdir(dirname(args.tempWorktreePath), { recursive: true })
    await gitExecFileAsync(
      ['worktree', 'add', '--detach', args.tempWorktreePath, args.startingCommit],
      { cwd: args.memberPath }
    )
    await linkIgnoredDependencyDirs(args.memberPath, args.tempWorktreePath)
    const resolvedBaseTest = await resolveMemberRelativeFile(args.tempWorktreePath, args.gitRelPath)
    if (!resolvedBaseTest) {
      return {
        ok: false,
        summary: `Base worktree test file "${args.testFilePath}" escapes worktree or traverses a symlink.`
      }
    }
    await mkdir(dirname(resolvedBaseTest.absPath), { recursive: true })
    try {
      await writeUtf8NoFollow(resolvedBaseTest.absPath, args.lockedUtf8)
    } catch (error) {
      if (fileErrorCode(error) === 'ELOOP') {
        return {
          ok: false,
          summary: `Base worktree test file "${args.testFilePath}" escapes worktree or traverses a symlink.`
        }
      }
      throw error
    }
    const outcome = await runShellCommand(args.command, args.tempWorktreePath, args.timeoutSeconds)
    return { ok: true, outcome }
  } finally {
    await removeTempWorktree(args.memberPath, args.tempWorktreePath)
  }
}

export async function writeOverlayTestFile(args: {
  memberPath: string
  memberKey: string
  gitRelPath: string
  testFilePath: string
  lockedUtf8: string
  persistOverlay: (overlay: { memberKey: string; path: string }) => Promise<void>
}): Promise<{ ok: true } | { ok: false; summary: string }> {
  const resolvedOverlayTarget = await resolveMemberRelativeFile(args.memberPath, args.gitRelPath)
  if (!resolvedOverlayTarget) {
    return {
      ok: false,
      summary: `Overlay test file "${args.testFilePath}" escapes member workspace or traverses a symlink.`
    }
  }
  await args.persistOverlay({ memberKey: args.memberKey, path: resolvedOverlayTarget.gitRelPath })
  const verifiedOverlayTarget = await resolveMemberRelativeFile(args.memberPath, args.gitRelPath)
  if (!verifiedOverlayTarget) {
    return {
      ok: false,
      summary: `Overlay test file "${args.testFilePath}" escapes member workspace or traverses a symlink.`
    }
  }
  await mkdir(dirname(verifiedOverlayTarget.absPath), { recursive: true })
  try {
    await writeUtf8NoFollow(verifiedOverlayTarget.absPath, args.lockedUtf8)
  } catch (error) {
    if (fileErrorCode(error) === 'ELOOP') {
      return {
        ok: false,
        summary: `Overlay test file "${args.testFilePath}" escapes member workspace or traverses a symlink.`
      }
    }
    throw error
  }
  return { ok: true }
}
