import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { readReleaseMacBuildWorkflowOptions } from './run-release-mac-build-workflow.mjs'

const projectDir = resolve(import.meta.dirname, '../..')
const readWorkflow = (file) =>
  parse(readFileSync(join(projectDir, '.github/workflows', file), 'utf8'))
const release = readWorkflow('release-cut.yml')
const mac = readWorkflow('release-mac-build.yml')

function evaluate(source, context) {
  return runInNewContext(
    source
      .trim()
      .replace(/^\$\{\{\s*|\s*\}\}$/g, '')
      .replace(/needs\.([a-z][a-z0-9-]*)/g, 'needs["$1"]'),
    context
  )
}

function result(status = 'success', outputs = {}) {
  return { result: status, outputs }
}

const buildNeeds = {
  cut: result('success', { should_release: 'true', ships_quirkyd_template: 'true' }),
  'create-release': result(),
  'quirkyd-template': result(),
  'terminal-rendering-golden': result(),
  'release-javascript': result(),
  'candidate-regression': result(),
  'candidate-updater': result(),
  'candidate-chat': result()
}
const publishNeeds = {
  cut: buildNeeds.cut,
  'build-mac': result('success', { proof_run_id: '111' }),
  'terminal-rendering-golden': result()
}

function canRun(job, needs, cancelled = false) {
  return evaluate(job.if, { needs, cancelled: () => cancelled })
}

describe('Electron runtime package contract', () => {
  it('keeps signing in an isolated GitHub-hosted child with time to finish its longest job', () => {
    const dispatchJob = release.jobs['build-mac']
    const dispatch = dispatchJob.steps.find((step) => step.env?.RELEASE_MAC_BUILD_WORKFLOW)
    expect(dispatchJob['runs-on']).toBe('ubuntu-latest')
    expect(dispatchJob.permissions).toEqual({ actions: 'write', contents: 'read' })
    expect(dispatch.env.RELEASE_MAC_BUILD_WORKFLOW).toBe('release-mac-build.yml')
    expect(dispatch.env.RELEASE_MAC_BUILD_TAG).toBe('${{ needs.cut.outputs.tag }}')
    expect(mac.on.workflow_call).toBeUndefined()
    for (const job of [mac.jobs['build-mac'], mac.jobs['standalone-quirkyd']]) {
      expect(job['runs-on']).toBe('macos-15')
    }
    const { timeoutMinutes } = readReleaseMacBuildWorkflowOptions({
      GITHUB_REPOSITORY: 'zpyoung/quirky',
      GITHUB_RUN_ID: '777',
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_TOKEN: 'test-token',
      RELEASE_MAC_BUILD_REF: 'main',
      RELEASE_MAC_BUILD_TAG: 'v2026.1216.0',
      ...dispatch.env
    })
    expect(timeoutMinutes).toBeGreaterThan(mac.jobs['build-mac']['timeout-minutes'])
    expect(dispatchJob['timeout-minutes']).toBeGreaterThan(timeoutMinutes)
  })

  it('rejects signing uploads from manual or rerun child dispatches without blocking qualification', () => {
    const github = {
      repository: 'zpyoung/quirky',
      ref: 'refs/heads/main',
      actor: 'github-actions[bot]',
      run_attempt: '1'
    }
    const context = {
      github,
      cancelled: () => false,
      inputs: { qualification_only: false, standalone_only: false },
      needs: { 'qualification-template': result('skipped') }
    }
    for (const job of [mac.jobs['build-mac'], mac.jobs['standalone-quirkyd']]) {
      expect(evaluate(job.if, context)).toBe(true)
      for (const changed of [
        { actor: 'operator' },
        { ref: 'refs/heads/not-main' },
        { run_attempt: '2' },
        { repository: 'someone/quirky' }
      ]) {
        expect(evaluate(job.if, { ...context, github: { ...github, ...changed } })).toBe(false)
      }
      expect(
        evaluate(job.if, {
          ...context,
          github: { ...github, actor: 'operator', ref: 'refs/heads/qualification' },
          inputs: { ...context.inputs, qualification_only: true },
          needs: { 'qualification-template': result() }
        })
      ).toBe(true)
    }
  })

  it('signs only after the exact candidate passed regression, wire, updater, chat and golden gates', () => {
    const job = release.jobs['build-mac']
    expect(canRun(job, buildNeeds)).toBe(true)
    expect(canRun(job, buildNeeds, true)).toBe(false)
    for (const name of Object.keys(buildNeeds)) {
      expect(job.needs).toContain(name)
      for (const failure of ['failure', 'cancelled', 'skipped']) {
        expect(canRun(job, { ...buildNeeds, [name]: result(failure) })).toBe(false)
      }
    }
    expect(
      canRun(job, {
        ...buildNeeds,
        cut: result('success', { should_release: 'true', ships_quirkyd_template: 'false' }),
        'quirkyd-template': result('skipped')
      })
    ).toBe(true)
    expect(
      canRun(job, { ...buildNeeds, cut: result('success', { should_release: 'false' }) })
    ).toBe(false)
    expect(job.needs).not.toContain('terminal-rendering-release-evidence')
  })

  it('publishes only after the verified signing child and golden passed, regardless of advisory evidence', () => {
    const job = release.jobs['publish-release']
    expect(canRun(job, publishNeeds)).toBe(true)
    expect(canRun(job, publishNeeds, true)).toBe(false)
    expect(
      canRun(job, { ...publishNeeds, 'build-mac': result('success', { proof_run_id: '' }) })
    ).toBe(false)
    for (const name of Object.keys(publishNeeds)) {
      expect(job.needs).toContain(name)
      for (const failure of ['failure', 'cancelled', 'skipped']) {
        expect(canRun(job, { ...publishNeeds, [name]: result(failure) })).toBe(false)
      }
    }
    expect(job.needs).not.toContain('terminal-rendering-release-evidence')
  })

  it('does not let scheduled main proofs cancel a release qualification', () => {
    const github = { ref: 'refs/heads/main', run_id: 777, event: { pull_request: {} } }
    const format = (pattern, replacement) => pattern.replace('{0}', replacement)
    for (const file of ['macos-updater-tests.yml', 'chat-workflow-proof.yml']) {
      const concurrency = readWorkflow(file).concurrency
      const expression = concurrency.group.slice(concurrency.group.indexOf('${{'))
      const group = (candidate_sha) =>
        evaluate(expression, { format, github, inputs: { candidate_sha } })
      expect(group('')).toBe(github.ref)
      expect(group('a'.repeat(40))).not.toBe(group(''))
    }
  })

  it('keeps frozen chat evidence usable by run ID after a failed attempt', () => {
    const { steps } = readWorkflow('chat-workflow-proof.yml').jobs.packaged
    const uploads = steps.filter((step) => step.uses?.startsWith('actions/upload-artifact@'))
    const download = steps.find((step) => step.with?.['run-id'] === '${{ inputs.frozen_run }}')
    const frozen = uploads.find((step) => step.with.name === download.with.name)
    const report = uploads.find((step) => step.if === 'always()')
    expect(frozen.with.overwrite).toBe(true)
    expect(report.with.overwrite).toBe(true)
  })

  it('routes dry runs around every write job without competing with a live cut', () => {
    const main = { repository: 'zpyoung/quirky', ref: 'refs/heads/main' }
    const previewBranch = { ...main, ref: 'refs/heads/preview' }
    const context = (github, dry_run) => ({ github, inputs: { dry_run } })
    const { cut, preview } = release.jobs
    expect(evaluate(cut.if, context(main, false))).toBe(true)
    expect(evaluate(cut.if, context(main, true))).toBe(false)
    expect(evaluate(cut.if, context(previewBranch, false))).toBe(false)
    expect(evaluate(preview.if, context(previewBranch, true))).toBe(true)
    expect(evaluate(preview.if, context(main, false))).toBe(false)
    expect(preview.permissions).toEqual({ contents: 'read' })
    expect(preview.outputs).toBeUndefined()
    expect(evaluate(release.concurrency.group, context(main, true))).not.toBe(
      evaluate(release.concurrency.group, context(main, false))
    )
  })
})
