import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  appendWorkstreamLog,
  createWorkstreamFolder,
  readWorkstreamDoc,
  seedWorkstreamDocs,
  workstreamsRootForWorkspaceDir
} from './workstream-folder'

describe('workstream folder', () => {
  let root: string
  let workspaceDir: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-folder-'))
    workspaceDir = join(root, 'quirky', 'workspaces')
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('derives the root from the workspace directory setting, beside it', () => {
    expect(workstreamsRootForWorkspaceDir(workspaceDir)).toBe(join(root, 'quirky', 'workstreams'))
  })

  it('creates the folder under the derived root', async () => {
    const created = await createWorkstreamFolder({
      workspaceDir,
      slug: 'acme-412-checkout-tax',
      takenSlugs: new Set()
    })

    expect(created).toEqual({
      slug: 'acme-412-checkout-tax',
      folderPath: join(root, 'quirky', 'workstreams', 'acme-412-checkout-tax')
    })
  })

  it('suffixes a slug that another record or an existing folder already uses', async () => {
    mkdirSync(join(root, 'quirky', 'workstreams', 'tax'), { recursive: true })
    const takenByRecord = await createWorkstreamFolder({
      workspaceDir,
      slug: 'tax',
      takenSlugs: new Set(['tax-2'])
    })
    const next = await createWorkstreamFolder({ workspaceDir, slug: 'tax', takenSlugs: new Set() })

    expect(takenByRecord.slug).toBe('tax-3')
    expect(next.slug).toBe('tax-2')
  })

  it('seeds the brief from the ticket and gives plan and log short headers', async () => {
    const { folderPath } = await createWorkstreamFolder({
      workspaceDir,
      slug: 'acme-412',
      takenSlugs: new Set()
    })
    await seedWorkstreamDocs({
      folderPath,
      name: 'ACME-412 Charge sales tax',
      tracker: {
        provider: 'jira',
        key: 'ACME-412',
        url: 'https://acme.example/browse/ACME-412',
        title: 'Charge sales tax at checkout'
      },
      details: {
        description: 'Tax must be calculated per region.',
        acceptanceCriteria: '- EU rates'
      }
    })

    const brief = await readWorkstreamDoc(folderPath, 'brief')
    expect(brief).toContain('# ACME-412 Charge sales tax')
    expect(brief).toContain('Charge sales tax at checkout')
    expect(brief).toContain('Tax must be calculated per region.')
    expect(brief).toContain('- EU rates')
    expect(await readWorkstreamDoc(folderPath, 'plan')).toMatch(/^# Plan/)
    expect(await readWorkstreamDoc(folderPath, 'log')).toMatch(/^# Log/)
  })

  it('seeds a Quirky issue brief without an empty url and with its facts', async () => {
    const { folderPath } = await createWorkstreamFolder({
      workspaceDir,
      slug: 'qrk-12',
      takenSlugs: new Set()
    })
    await seedWorkstreamDocs({
      folderPath,
      name: 'QRK-12 Fix reattach',
      tracker: { provider: 'quirky', key: 'QRK-12', url: '', title: 'Fix reattach' },
      details: { description: 'Quarantine every swap path.', facts: ['Kind: bug'] }
    })

    expect(await readWorkstreamDoc(folderPath, 'brief')).toBe(
      '# QRK-12 Fix reattach\n\nTicket: QRK-12\n\nTitle: Fix reattach\n\nKind: bug\n\n## Description\n\nQuarantine every swap path.\n'
    )
  })

  it('seeds the brief from the name alone when there is no ticket', async () => {
    const { folderPath } = await createWorkstreamFolder({
      workspaceDir,
      slug: 'cleanup',
      takenSlugs: new Set()
    })
    await seedWorkstreamDocs({ folderPath, name: 'Cleanup', tracker: null, details: null })

    expect(await readWorkstreamDoc(folderPath, 'brief')).toBe('# Cleanup\n')
  })

  it('never overwrites a doc that already exists', async () => {
    const { folderPath } = await createWorkstreamFolder({
      workspaceDir,
      slug: 'keep',
      takenSlugs: new Set()
    })
    await seedWorkstreamDocs({ folderPath, name: 'Keep', tracker: null, details: null })
    await appendWorkstreamLog(folderPath, 'decided X', '2026-12-01T10:00:00.000Z')

    await seedWorkstreamDocs({ folderPath, name: 'Other', tracker: null, details: null })

    expect(readFileSync(join(folderPath, 'brief.md'), 'utf8')).toBe('# Keep\n')
    expect(await readWorkstreamDoc(folderPath, 'log')).toContain(
      '- 2026-12-01T10:00:00.000Z decided X'
    )
  })

  it('reads a missing doc as empty', async () => {
    expect(await readWorkstreamDoc(join(root, 'nowhere'), 'plan')).toBe('')
  })
})
