import type { Context } from '@quirky/plugin-sdk'
import { CaseStore } from '../dataset/case-store'
import { DatasetExperiments } from '../dataset/dataset-experiments'
import type { CaseFacts, EvaluationCase } from '../dataset/evaluation-case'
import { EvaluationWorkspaces, type HostFolders } from '../dataset/evaluation-workspaces'
import { EvaluatorVault } from '../dataset/evaluator-vault'
import { FamilyPartitions } from '../dataset/family-partitions'
import type { RepositoryBases } from '../dataset/participant-repository'
import { EvaluationsDb } from '../store/evaluations-db'

const noRepositories: RepositoryBases = {
  export: async () => {
    throw new Error('This case has no repository')
  }
}

/** The dataset modules over a database in memory, unless told otherwise, and a secret store that works. */
export async function openDatasetFixture(
  db = new EvaluationsDb(null),
  projectKey = 'project:shop',
  hostFolders: HostFolders | null = null,
  externalSecrets?: Context['secrets']
) {
  const stored = new Map<string, string>()
  const secrets: Parameters<typeof EvaluatorVault.create>[0] = {
    get: async (key) => ({ value: stored.get(key) ?? null }),
    set: async (key, value) => {
      stored.set(key, value)
      return { ok: true }
    },
    delete: async (key) => {
      stored.delete(key)
      return { ok: true }
    }
  }
  const secretStore = externalSecrets ?? secrets
  const vault = await EvaluatorVault.create(secretStore, false)
  const cases = new CaseStore(db, vault, projectKey)
  const partitions = new FamilyPartitions(cases, vault)
  const workspaces = new EvaluationWorkspaces(db, projectKey, noRepositories, hostFolders)
  const experiments = new DatasetExperiments(cases, partitions, vault, workspaces, noRepositories)
  return {
    db,
    secrets: secretStore,
    vault,
    cases,
    partitions,
    workspaces,
    experiments,
    repositories: noRepositories,
    /** Adds a case and admits it, as if its checks had passed. */
    admit(value: EvaluationCase, caseKey?: string): string {
      const added = cases.add(value, { by: 'owner', caseKey })
      const passed = [{ part: 'base', passed: true, detail: 'rebuilt' }]
      cases.saveChecks(added.caseKey, added.revision, passed, 'owner')
      cases.review(added.caseKey, added.revision, 'admitted', 'owner', 'Read it.')
      return added.caseKey
    }
  }
}

/** A private one-line case. `answer` is what the function must return. */
export function smallCase(
  family: string,
  label: CaseFacts['label'],
  answer = 1,
  issue: string | null = null
): EvaluationCase {
  const file = (value: number) => ({
    kind: 'files' as const,
    files: [{ path: 'answer.js', text: `export const ${family} = () => ${value}\n` }]
  })
  const isDefect = label === 'defect'
  return {
    format: 'quirky.evaluation-case',
    version: 1,
    participant: {
      requirements: `${family}() returns ${answer}.`,
      base: { kind: 'files', files: [{ path: 'package.json', text: '{ "type": "module" }' }] },
      change: file(isDefect ? answer + 1 : answer),
      environment: { runtime: 'node', minimumMajor: null, notes: null }
    },
    facts: {
      title: `${family} ${answer}`,
      family,
      label,
      taskClass: 'review',
      risk: 'low',
      difficulty: 'easy',
      repository: 'shop/service',
      answersPublishedAt: null,
      provenance: {
        origin: 'synthetic',
        sources: issue ? [{ kind: 'issue', id: issue, digest: null }] : [],
        confirmation: null,
        notes: null
      }
    },
    answers: {
      expected: `Returns ${answer}`,
      tests: [
        {
          path: 'hidden.js',
          text: `import { writeFileSync } from 'node:fs'
import { ${family} } from './answer.js'
writeFileSync(process.env.QUIRKY_CHECK_REPORT, JSON.stringify({ checks: { right: ${family}() === ${answer} } }))
`
        }
      ],
      command: ['node', 'hidden.js'],
      timeoutSeconds: 20,
      checks: ['right'],
      defects: isDefect
        ? [
            {
              id: 'wrong-answer',
              path: 'answer.js',
              line: 1,
              severity: 'high',
              expected: `${answer}`,
              observed: `${answer + 1}`,
              failsChecks: ['right']
            }
          ]
        : [],
      reference: isDefect ? file(answer) : null
    }
  }
}
