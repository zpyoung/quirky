import type { ProjectCatalog } from '@quirky/plugin-sdk'
import type { OwnershipMap } from '@quirky/plugin-sdk/ownership'
import { OwnershipDb } from './store/ownership-db'
import { projectLedger } from './store/project-ledger'

export const PROJECT = 'project:notes'
export const REPO = 'notes-repo'
export const COMMIT = 'c'.repeat(40)
export const SAVE_PATH = 'plugins/notes/src/save.ts'

const map: OwnershipMap = {
  version: 1,
  id: 'notes-map',
  revision: 3,
  sourceRevision: COMMIT,
  scope: { project: PROJECT, member: { key: REPO, host: 'local' } },
  mechanisms: [
    {
      id: 'notes.save',
      domain: 'notes',
      revision: 1,
      behavior: 'Save a note once',
      aliases: ['save-note'],
      authority: {
        modules: [{ path: SAVE_PATH, declares: ['saveNote'], digest: 'd'.repeat(64) }],
        provider: { plugin: 'lab.notes', version: 1, operations: ['notes.save'] }
      },
      readers: [],
      constraints: ['Reuse the operation ID after a lost reply.'],
      reviewRule: { id: 'rule:notes-save', text: 'Confirm that a retry saves one note.' },
      exceptions: []
    }
  ]
}

/** One project with an accepted map, one domain and the evidence for one commit. */
export function notesProject() {
  const db = new OwnershipDb(null)
  const ledger = projectLedger(db, PROJECT)
  const domains = [{ id: 'notes', label: 'Notes', roots: ['plugins/notes/'], contracts: [] }]
  ledger.maps.put(`adopted:${REPO}`, {
    state: 'adopted',
    map,
    memberKey: REPO,
    integrationRef: 'refs/remotes/origin/main',
    domains,
    path: 'ownership-map.json',
    actor: 'owner',
    at: 0
  })
  ledger.saveSettings({
    domains: domains.map((domain) => ({
      ...domain,
      memberKey: REPO,
      enforced: true,
      owner: { agent: 'claude', model: null }
    })),
    automaticConsultation: true,
    consultationTurnedOn: { actor: 'owner', at: 0, reviewedChanges: 5 }
  })
  ledger.saveEvidence(REPO, COMMIT, { [SAVE_PATH]: 'd'.repeat(64) })
  const catalog: ProjectCatalog = {
    approved: [PROJECT],
    projects: [{ id: 'notes', displayName: 'Notes', sourceRepoIds: [REPO] }],
    repos: [{ id: REPO, projectGroupId: null }],
    groups: [],
    folders: [],
    worktrees: [{ id: 'tree-1', repoId: REPO, projectId: 'notes' }],
    detached: []
  }
  return { db, ledger, catalog }
}
