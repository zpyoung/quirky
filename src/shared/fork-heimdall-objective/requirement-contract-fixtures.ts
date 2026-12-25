import type {
  RequirementMappingReport,
  RequirementReference,
  RequirementRevision,
  RequirementSnapshot
} from './requirement-contract'
import type { RequirementReferences } from './requirement-references'

/**
 * Published examples of the version 1 requirement contract, for services that read approved scope.
 * The host's own tests rebuild them from the brief, so they cannot drift from what it stores.
 */
export const REQUIREMENT_FIXTURE_BRIEF = [
  'Add an export command.',
  '',
  '- EXP-1: The export command writes a CSV file.',
  '- EXP-2: The export command writes a JSON file.',
  '- EXP-3: The export command reports how many rows it wrote.',
  '- EXP-4: Existing import behaviour remains unchanged.'
].join('\n')

export const REQUIREMENT_FIXTURE_TASK_KEYS = ['csv', 'json', 'rows'] as const

/** Every task is mapped, yet R4 has none: this plan is incomplete however its tasks turn out. */
export const REQUIREMENT_FIXTURE_INCOMPLETE_MAPPING: RequirementMappingReport = {
  version: 1,
  approvedRevision: 1,
  mappings: [
    { taskKey: 'csv', criterionIndex: 0, requirementIds: ['R1'] },
    { taskKey: 'json', criterionIndex: 0, requirementIds: ['R2'] },
    { taskKey: 'rows', criterionIndex: 0, requirementIds: ['R3'] }
  ]
}
export const REQUIREMENT_FIXTURE_UNCOVERED_IDS = ['R4']

const SOURCE = {
  kind: 'brief',
  sourceId: 'objective-text',
  revision: null,
  digest: '071eae3d107956d6da6e223b601dae0806ce0622a23a29f1b663fbe7fdb68fb0'
} as const

export const REQUIREMENT_FIXTURE_REVISION: RequirementRevision = {
  version: 1,
  projectId: 'repo',
  objectiveId: 'watcher-1',
  revision: 1,
  predecessor: null,
  sources: [SOURCE],
  sourceDigest: 'e73848fbf790f326b62007206f394d49a0c95e3c85351e9a96f7ab03f5471b0c',
  requirements: [
    {
      id: 'R1',
      kind: 'deliver',
      required: true,
      text: 'EXP-1: The export command writes a CSV file.',
      verification: null,
      digest: 'a00bbf7e55dbb3a0395e51bbebfbbdab1f964d0849374fcbf4e3f91dae254724',
      source: {
        ...SOURCE,
        itemId: 'id:EXP-1',
        range: { startLine: 3, endLine: 3 },
        itemDigest: 'a75e11aea78deb8c198b88520139e659bc7458e88f7c9adbfc56b62d1dee833d'
      }
    },
    {
      id: 'R2',
      kind: 'deliver',
      required: true,
      text: 'EXP-2: The export command writes a JSON file.',
      verification: null,
      digest: 'ec2ff49736bc18b31c4af73082db324e47ecaa65ef84ea5e605d93f79836e063',
      source: {
        ...SOURCE,
        itemId: 'id:EXP-2',
        range: { startLine: 4, endLine: 4 },
        itemDigest: '6a6d886804122a27b9cfe5ca6fb2b27257ac49128b46e1010e0ee5ff246ff06d'
      }
    },
    {
      id: 'R3',
      kind: 'deliver',
      required: true,
      text: 'EXP-3: The export command reports how many rows it wrote.',
      verification: null,
      digest: '88c51498d20431e1150a91ee0703ed6916df8728f28fc49bb6df4b82d8433582',
      source: {
        ...SOURCE,
        itemId: 'id:EXP-3',
        range: { startLine: 5, endLine: 5 },
        itemDigest: 'f9a12a1bc55eb1af498fd47a93ccd3330e652712a083083a7b9735a899bf46a8'
      }
    },
    {
      id: 'R4',
      kind: 'preserve',
      required: true,
      text: 'EXP-4: Existing import behaviour remains unchanged.',
      verification: null,
      digest: 'a05f2f8a662066886f533ff85d3bf4e4299a7fa34500413337b8da1ccc1ece4f',
      source: {
        ...SOURCE,
        itemId: 'id:EXP-4',
        range: { startLine: 6, endLine: 6 },
        itemDigest: 'e83c56f0eacf06f5e76b15eaf2d83bece1f90834b93c80d68ca7c114fc6a16f4'
      }
    }
  ],
  retired: [],
  highestIssuedId: 4,
  approval: {
    actor: { kind: 'approval-command', approvalEventId: 'event-1' },
    reason: 'Derived from the enrolled brief and imported plan',
    approvedAtMs: 2_000
  }
}

/** What an adaptive loop evaluates progress against. */
export const REQUIREMENT_FIXTURE_SNAPSHOT: RequirementSnapshot = {
  version: 1,
  objectiveId: 'watcher-1',
  revision: 1,
  required: [
    { id: 'R1', digest: 'a00bbf7e55dbb3a0395e51bbebfbbdab1f964d0849374fcbf4e3f91dae254724' },
    { id: 'R2', digest: 'ec2ff49736bc18b31c4af73082db324e47ecaa65ef84ea5e605d93f79836e063' },
    { id: 'R3', digest: '88c51498d20431e1150a91ee0703ed6916df8728f28fc49bb6df4b82d8433582' },
    { id: 'R4', digest: 'a05f2f8a662066886f533ff85d3bf4e4299a7fa34500413337b8da1ccc1ece4f' }
  ]
}

/** The optional field a run record or tracker item carries to name the scope it served. */
export const REQUIREMENT_FIXTURE_REFERENCE: RequirementReference = {
  version: 1,
  objectiveId: 'watcher-1',
  approvalRevision: 1,
  requirementIds: ['R1', 'R4']
}

/** What a caller sees when it may use the IDs but was granted neither the wording nor the source. */
export const REQUIREMENT_FIXTURE_WITHHELD_REFERENCES: RequirementReferences = {
  version: 1,
  objectiveId: 'watcher-1',
  approvalRevision: 1,
  current: true,
  entries: REQUIREMENT_FIXTURE_REVISION.requirements.map(({ id, kind, required, digest }) => ({
    id,
    kind,
    required,
    digest,
    verification: null,
    state: 'approved',
    supersededBy: null,
    intent: null,
    source: null
  }))
}
