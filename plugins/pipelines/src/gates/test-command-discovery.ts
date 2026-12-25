import type {
  TestMetadataFacts,
  TestMetadataLockfile
} from '../contracts/workstreams-test-metadata-v1'

export type TestCommandCandidate = { command: string; evidence: string }

export type DiscoveredTestCommand =
  | ({ status: 'found' } & TestCommandCandidate)
  | {
      status: 'missing' | 'ambiguous' | 'unreadable'
      reason: string
      candidates: TestCommandCandidate[]
    }

type NodePackageManager = 'pnpm' | 'npm' | 'yarn' | 'bun'

const NODE_LOCKFILE_MANAGER: Partial<Record<TestMetadataLockfile, NodePackageManager>> = {
  'pnpm-lock.yaml': 'pnpm',
  'package-lock.json': 'npm',
  'yarn.lock': 'yarn',
  'bun.lock': 'bun',
  'bun.lockb': 'bun'
}

const NODE_TEST_COMMAND: Record<NodePackageManager, string> = {
  pnpm: 'pnpm test',
  npm: 'npm test',
  yarn: 'yarn test',
  bun: 'bun run test'
}

const PYTHON_LOCKFILE_COMMAND: Partial<Record<TestMetadataLockfile, string>> = {
  'uv.lock': 'uv run pytest',
  'poetry.lock': 'poetry run pytest'
}

function declaredManager(packageManager: string | null): NodePackageManager | null {
  const name = packageManager?.split('@')[0]
  return name === 'pnpm' || name === 'npm' || name === 'yarn' || name === 'bun' ? name : null
}

function addCandidate(candidates: TestCommandCandidate[], command: string, evidence: string): void {
  const known = candidates.find((candidate) => candidate.command === command)
  if (known) {
    known.evidence += `, ${evidence}`
  } else {
    candidates.push({ command, evidence })
  }
}

function nodeCandidates(facts: TestMetadataFacts): TestCommandCandidate[] {
  if (!facts.node?.hasTestScript) {
    return []
  }
  const candidates: TestCommandCandidate[] = []
  const declared = declaredManager(facts.node.packageManager)
  if (declared) {
    addCandidate(candidates, NODE_TEST_COMMAND[declared], 'package.json packageManager')
  }
  for (const lockfile of facts.lockfiles) {
    const manager = NODE_LOCKFILE_MANAGER[lockfile]
    if (manager) {
      addCandidate(candidates, NODE_TEST_COMMAND[manager], lockfile)
    }
  }
  return candidates.length > 0
    ? candidates
    : [{ command: NODE_TEST_COMMAND.npm, evidence: 'package.json test script' }]
}

function pythonCandidates(facts: TestMetadataFacts): TestCommandCandidate[] {
  const configuredIn = facts.python?.pytestConfiguredIn ?? []
  if (configuredIn.length === 0) {
    return []
  }
  const candidates: TestCommandCandidate[] = []
  for (const lockfile of facts.lockfiles) {
    const command = PYTHON_LOCKFILE_COMMAND[lockfile]
    if (command) {
      addCandidate(candidates, command, lockfile)
    }
  }
  return candidates.length > 0
    ? candidates
    : [{ command: 'pytest', evidence: configuredIn.join(', ') }]
}

/** Picks a root test command from manifest facts; two different answers are never guessed between. */
export function discoverTestCommand(facts: TestMetadataFacts): DiscoveredTestCommand {
  const candidates = [
    ...nodeCandidates(facts),
    ...pythonCandidates(facts),
    ...(facts.cargo
      ? [
          {
            command: facts.cargo.workspace ? 'cargo test --workspace' : 'cargo test',
            evidence: 'Cargo.toml'
          }
        ]
      : [])
  ]
  if (facts.unreadable.length > 0) {
    return {
      status: 'unreadable',
      reason: `Quirky could not read ${facts.unreadable.join(', ')}.`,
      candidates
    }
  }
  const [only, ...others] = candidates
  if (!only) {
    return {
      status: 'missing',
      reason: 'No test script, pytest configuration or Cargo.toml was found in the root folder.',
      candidates
    }
  }
  if (others.length > 0) {
    return {
      status: 'ambiguous',
      reason: `Several test commands fit: ${candidates.map((c) => `${c.command} (${c.evidence})`).join('; ')}.`,
      candidates
    }
  }
  return { status: 'found', ...only }
}
