import { stat } from 'node:fs/promises'
import path from 'node:path'
import { gitStreamStdout } from '../../git/command-runner/git-stream-stdout'
import {
  buildCheckpointEnv,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'

export function isPathWithinCheckpointRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate)
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`))
}

export async function listPopulatedSubmodules(target: CheckpointGitTarget): Promise<string[]> {
  const result = await runCheckpointGit(target, ['submodule', 'status', '--recursive'], {
    allowNonZeroExit: true
  })
  if (result.exitCode !== 0 || !result.stdout.trim()) {
    return []
  }
  const baseRoot = path.resolve(target.cwd)
  const resolveSubPath = (rel: string): string => path.resolve(baseRoot, rel)
  const pathExistsOnHost = async (candidate: string): Promise<boolean> => {
    return stat(candidate).then(
      () => true,
      () => false
    )
  }
  const paths: string[] = []
  for (const line of result.stdout.split(/\r?\n/)) {
    // Leading '-' marks uninitialized submodules; skip them.
    const match = /^[ +U][0-9a-f]{40,64} (.+)$/.exec(line)
    if (!match?.[1]) {
      continue
    }
    const raw = match[1]
    const stripped = raw.replace(/ \([^()]+\)$/, '')
    let resolved = resolveSubPath(raw)
    if (stripped !== raw && !(await pathExistsOnHost(resolved))) {
      resolved = resolveSubPath(stripped)
    }
    if (isPathWithinCheckpointRoot(baseRoot, resolved)) {
      paths.push(resolved)
    }
  }
  return paths
}

/** Stream-check whether `commitOid` contains at least one file under `target.cwd` (never unioning live `.git/index`). */
export async function hasTrackedFilesInCheckpoint(
  target: CheckpointGitTarget,
  commitOid: string
): Promise<boolean> {
  let found = false
  await gitStreamStdout(['ls-tree', '-r', '--name-only', '-z', commitOid, '--', '.'], {
    cwd: target.cwd,
    ...(target.signal ? { signal: target.signal } : {}),
    ...(target.timeoutMs !== undefined ? { timeoutMs: target.timeoutMs } : {}),
    env: buildCheckpointEnv(),
    admissionTier: 'interactive',
    onStdout: (chunk) => {
      if (chunk.length > 0) {
        found = true
        return true
      }
      return undefined
    }
  })
  return found
}

export async function listManualSparseSkipWorktreeEntries(
  target: CheckpointGitTarget,
  env: NodeJS.ProcessEnv
): Promise<DiffFileEntry[]> {
  try {
    const skippedByPath = new Map<string, DiffFileEntry>()
    let buffer = ''
    await gitStreamStdout(['ls-files', '--full-name', '--sparse', '-v', '-s', '-z', '--', '.'], {
      cwd: target.cwd,
      env,
      ...(target.signal ? { signal: target.signal } : {}),
      admissionTier: 'interactive',
      onStdout: (chunk) => {
        buffer += chunk
        let nul = buffer.indexOf('\0')
        while (nul !== -1) {
          const record = buffer.slice(0, nul)
          buffer = buffer.slice(nul + 1)
          const tag = record.charCodeAt(0)
          if (tag === 83 || tag === 115) {
            const tab = record.indexOf('\t')
            if (tab > 2) {
              const entry = record.slice(tab + 1)
              const [srcMode = '', srcOid = ''] = record.slice(2, tab).split(' ')
              if (
                entry &&
                !entry.endsWith('/') &&
                !entry.includes('\uFFFD') &&
                srcMode !== '160000' &&
                srcMode !== '040000'
              ) {
                const expectedBlobOid =
                  /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(srcOid) && !/^0+$/.test(srcOid)
                    ? srcOid
                    : undefined
                skippedByPath.set(entry, { relFromTop: entry, expectedBlobOid, srcMode })
              }
            }
          }
          nul = buffer.indexOf('\0')
        }
      }
    })
    if (skippedByPath.size === 0) {
      return []
    }
    const stdin = `${[...skippedByPath.keys()].join('\0')}\0`
    const rules = await runCheckpointGit(target, ['sparse-checkout', 'check-rules', '-z'], {
      stdin,
      env,
      maxBuffer: Math.max(Buffer.byteLength(stdin) + 1024, 65_536)
    })
    const matched: DiffFileEntry[] = []
    for (const relPath of rules.stdout.split('\0')) {
      if (!relPath) {
        continue
      }
      const entry = skippedByPath.get(relPath)
      if (entry) {
        matched.push(entry)
      }
    }
    return matched
  } catch {
    return []
  }
}

export async function listCheckpointGitlinkPaths(
  target: CheckpointGitTarget,
  commitOid: string
): Promise<Set<string>> {
  const result = await runCheckpointGit(target, ['ls-tree', '-r', '-z', commitOid, '--', '.'], {
    allowNonZeroExit: true
  })
  const gitlinks = new Set<string>()
  if (result.exitCode !== 0 || !result.stdout) {
    return gitlinks
  }
  const baseRoot = path.resolve(target.cwd)
  for (const record of result.stdout.split('\0')) {
    if (!record.startsWith('160000 ')) {
      continue
    }
    const tab = record.indexOf('\t')
    if (tab !== -1) {
      const subPath = record.slice(tab + 1)
      gitlinks.add(path.resolve(baseRoot, subPath))
    }
  }
  return gitlinks
}

export type DiffFileEntry = {
  relFromTop: string
  expectedBlobOid: string | undefined
  srcMode: string
}

export function parseDiffFilesRaw(stdout: string): DiffFileEntry[] {
  const entries: DiffFileEntry[] = []
  const parts = stdout.split('\0')
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i]!
    const relFromTop = parts[i + 1]!
    if (!relFromTop || meta.startsWith(':160000 ')) {
      continue
    }
    if (relFromTop.includes('\uFFFD')) {
      throw new Error('Cannot restore checkpoint with non-UTF-8 tracked path names.')
    }
    const metaFields = meta.slice(1).split(' ')
    const srcMode = metaFields[0] ?? ''
    const srcOid = metaFields[2]
    const expectedBlobOid =
      srcOid && /^[0-9a-f]{40,64}$/.test(srcOid) && !/^0+$/.test(srcOid) ? srcOid : undefined
    entries.push({ relFromTop, expectedBlobOid, srcMode })
  }
  return entries
}
