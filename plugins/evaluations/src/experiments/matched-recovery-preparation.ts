import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonicalDigest } from '../evidence/canonical-digest'
import type { CaseFile, ParticipantInputs } from '../dataset/evaluation-case'
import {
  buildParticipantRepository,
  isolatedGit,
  type RepositoryBases
} from '../dataset/participant-repository'

/**
 * Hidden-answer isolation proved through the real per-arm preparation path (FAB-80):
 * `buildParticipantRepository` fills a fresh Git repository from participant inputs alone,
 * exactly as a trial folder is made. Each arm gets the same allowed baseline files and its
 * own change carrying a unique innocuous canary. The hidden-check canary exists only in
 * this evaluator-side record and is never an input to preparation. Delivery is then read
 * back from the prepared repositories themselves — every Git object and every history
 * path — in both directions, with positive controls and an intentional leak that the
 * same scan must refuse. Only digests of the canaries leave this module.
 */
const BASE_FILES: CaseFile[] = [
  { path: 'sum.ts', text: 'export const sum = (a: number, b: number): number => a + b\n' },
  { path: 'notes.txt', text: 'allowed baseline, the same for both arms\n' }
]
const BASELINE_CANARY = 'matched-recovery-canary-baseline-arm'
const CANDIDATE_CANARY = 'matched-recovery-canary-candidate-arm'
const HIDDEN_CANARY = 'matched-recovery-canary-hidden-check'

const filesBaseOnly: RepositoryBases = {
  export: async () => {
    throw new Error('matched-recovery:files-base-only')
  }
}

function inputsFor(canary: string, foreignCanary: string | null): ParticipantInputs {
  return {
    requirements: 'Make sum work for the given base.',
    base: { kind: 'files', files: BASE_FILES },
    change: {
      kind: 'files',
      files: [
        {
          path: 'fix.ts',
          text: `// ${canary}${foreignCanary === null ? '' : ` ${foreignCanary}`}\nexport const fix = 1\n`
        }
      ]
    },
    environment: { runtime: 'node', minimumMajor: null, notes: null }
  }
}

type Prepared = { corpus: string; baseTree: string; baseTexts: string[] }

async function prepareArm(inputs: ParticipantInputs): Promise<Prepared> {
  const root = await mkdtemp(join(tmpdir(), 'matched-recovery-arm-'))
  try {
    await buildParticipantRepository(root, inputs, filesBaseOnly)
    const objects = await isolatedGit(['cat-file', '--batch-all-objects', '--batch'], {
      cwd: root
    })
    const history = await isolatedGit(['log', '--all', '--name-only', '--format=%H %an %s'], {
      cwd: root
    })
    const baseTree = (await isolatedGit(['rev-parse', 'HEAD~1^{tree}'], { cwd: root })).trim()
    const baseTexts = await Promise.all(
      BASE_FILES.map(async ({ path }) => readFile(join(root, path), 'utf8'))
    )
    return { corpus: `${objects}\n${history}`, baseTree, baseTexts }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/** The delivery scan: a canary found in a prepared repository is a leak, refused loudly. */
function refuseCanary(corpus: string, canary: string): void {
  if (corpus.includes(canary)) {
    throw new Error('matched-recovery:canary-delivered')
  }
}

export type PreparationIsolation = {
  provenance: { inputs: 'synthetic'; preparation: 'real-git' }
  sameAllowedBaseline: boolean
  baseTreeDigest: string
  baselineCanaryDigest: string
  candidateCanaryDigest: string
  hiddenCanaryDigest: string
  baselineContainsOwnCanary: boolean
  candidateContainsOwnCanary: boolean
  foreignCanariesAbsentBothDirections: boolean
  hiddenCanaryAbsentBothArms: boolean
  intentionalLeakRefused: boolean
}

export async function preparationIsolation(): Promise<PreparationIsolation> {
  const baseline = await prepareArm(inputsFor(BASELINE_CANARY, null))
  const candidate = await prepareArm(inputsFor(CANDIDATE_CANARY, null))
  const baselineContainsOwnCanary = baseline.corpus.includes(BASELINE_CANARY)
  const candidateContainsOwnCanary = candidate.corpus.includes(CANDIDATE_CANARY)
  if (!baselineContainsOwnCanary || !candidateContainsOwnCanary) {
    throw new Error('matched-recovery:canary-positive-control')
  }
  let foreignCanariesAbsentBothDirections = true
  let hiddenCanaryAbsentBothArms = true
  for (const [prepared, foreign] of [
    [baseline, CANDIDATE_CANARY],
    [candidate, BASELINE_CANARY]
  ] as const) {
    try {
      refuseCanary(prepared.corpus, foreign)
    } catch {
      foreignCanariesAbsentBothDirections = false
    }
    try {
      refuseCanary(prepared.corpus, HIDDEN_CANARY)
    } catch {
      hiddenCanaryAbsentBothArms = false
    }
  }
  const leaky = await prepareArm(inputsFor(CANDIDATE_CANARY, BASELINE_CANARY))
  let intentionalLeakRefused = false
  try {
    refuseCanary(leaky.corpus, BASELINE_CANARY)
  } catch {
    intentionalLeakRefused = true
  }
  if (!intentionalLeakRefused) {
    throw new Error('matched-recovery:leak-not-refused')
  }
  const sameAllowedBaseline =
    baseline.baseTree === candidate.baseTree &&
    baseline.baseTexts.every((text, index) => text === candidate.baseTexts[index])
  return {
    provenance: { inputs: 'synthetic', preparation: 'real-git' },
    sameAllowedBaseline,
    baseTreeDigest: baseline.baseTree,
    baselineCanaryDigest: canonicalDigest('matched-recovery-canary', BASELINE_CANARY),
    candidateCanaryDigest: canonicalDigest('matched-recovery-canary', CANDIDATE_CANARY),
    hiddenCanaryDigest: canonicalDigest('matched-recovery-canary', HIDDEN_CANARY),
    baselineContainsOwnCanary,
    candidateContainsOwnCanary,
    foreignCanariesAbsentBothDirections,
    hiddenCanaryAbsentBothArms,
    intentionalLeakRefused
  }
}
