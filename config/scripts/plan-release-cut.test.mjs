import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { planReleaseCut, runReleaseCutPlan } from './plan-release-cut.mjs'

const published = (tag_name) => ({ tag_name, draft: false })
const draft = (tag_name) => ({ tag_name, draft: true })

async function inReleaseRepo(packageVersion, test) {
  const root = mkdtempSync(join(tmpdir(), 'quirky-release-plan-'))
  const cwd = join(root, 'source')
  try {
    mkdirSync(cwd)
    function git(...args) {
      return execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }).trim()
    }
    function commit(subject) {
      git(
        '-c',
        'user.name=Release Fixture',
        '-c',
        'user.email=release@example.test',
        'commit',
        '--allow-empty',
        '-m',
        subject
      )
    }
    git('init', '--initial-branch=main')
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ version: packageVersion }))
    git('add', 'package.json')
    commit('Source checkout')
    return await test({ cwd, root, git, commit })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('release cut version planning', () => {
  it('uses tag shape and numeric version instead of publication order or channel flags', () =>
    inReleaseRepo('1.4.3', ({ cwd }) => {
      const releases = [
        published('mobile-v99.0.0'),
        published('v1.4.110-rc.1'),
        draft('v1.4.111'),
        { ...published('v1.4.100'), prerelease: true },
        published('v1.4.50')
      ]
      expect(planReleaseCut({ cwd, kind: 'patch', releases })).toEqual({ version: '1.4.101' })
    }))

  it('resumes an unpublished stable floor but does not replace an explicit newer version with it', () =>
    inReleaseRepo('2026.1215.0', ({ cwd, git }) => {
      git('tag', 'v2026.1215.0')
      const releases = [draft('v2026.1215.0'), published('v2026.1214.0')]
      expect(planReleaseCut({ cwd, kind: 'patch', releases })).toEqual({
        recoveredTag: 'v2026.1215.0'
      })
      expect(
        planReleaseCut({ cwd, kind: 'patch', releases, explicitVersion: 'v2026.1216.0' })
      ).toEqual({ version: '2026.1216.0' })
      expect(() =>
        planReleaseCut({ cwd, kind: 'patch', releases, explicitVersion: '2026.1215.0' })
      ).toThrow(/not greater than latest stable/)
    }))

  it('resumes a tag at the source commit’s child but advances past an orphan from a different ref', () =>
    inReleaseRepo('1.4.5', ({ cwd, git, commit }) => {
      const source = git('rev-parse', 'HEAD')
      commit('release: v1.4.6')
      git('tag', 'v1.4.6')
      git('checkout', '--detach', source)
      const releases = [published('v1.4.5')]
      expect(planReleaseCut({ cwd, kind: 'patch', releases })).toEqual({ recoveredTag: 'v1.4.6' })
      commit('Different source')
      expect(planReleaseCut({ cwd, kind: 'patch', releases })).toEqual({ version: '1.4.7' })
      expect(() =>
        planReleaseCut({ cwd, kind: 'patch', releases, explicitVersion: '1.4.6' })
      ).toThrow(/cannot be recovered for this ref/)
    }))

  it('keeps an unpublished fork RC recoverable from its own ref', () =>
    inReleaseRepo('1.4.5', ({ cwd, git, commit }) => {
      const source = git('rev-parse', 'HEAD')
      commit('release: v1.4.6-rc.8.zy09')
      git('tag', 'v1.4.6-rc.8.zy09')
      git('checkout', '--detach', source)
      expect(
        planReleaseCut({
          cwd,
          kind: 'rc',
          releases: [draft('v1.4.6-rc.8.zy09'), published('v1.4.5')]
        })
      ).toEqual({
        recoveredTag: 'v1.4.6-rc.8.zy09'
      })
    }))

  it('permits a higher fixed-width suffix on the same fork RC, even after the old tag is deleted', () =>
    inReleaseRepo('1.4.5', ({ cwd, commit }) => {
      commit('release: v1.4.7-rc.8.zy09 [rc-slot:2026-06-01-03]')
      const input = {
        cwd,
        kind: 'patch',
        releases: [published('v1.4.5')],
        explicitVersion: '1.4.7-rc.8'
      }
      expect(planReleaseCut({ ...input, versionSuffix: 'zy10' })).toEqual({
        version: '1.4.7-rc.8.zy10'
      })
      expect(() => planReleaseCut({ ...input, versionSuffix: 'zy09' })).toThrow(/not above rc.8/)
      expect(() =>
        planReleaseCut({ ...input, explicitVersion: '1.4.7-rc.7', versionSuffix: 'zy99' })
      ).toThrow(/not above rc.8/)
      expect(() => planReleaseCut({ ...input, explicitVersion: '1.4.7-rc.9' })).toThrow(
        /fork \.zy release series already exists/
      )
    }))

  it.each(['1.4.6-rc.08', '1.4.6-rc.9999999999', '01.5.0', '1.4.6-rc.8.01'])(
    'rejects an explicit version npm would normalize or that could break the RC counter: %s',
    (explicitVersion) =>
      inReleaseRepo('1.4.5', ({ cwd }) => {
        expect(() =>
          planReleaseCut({ cwd, kind: 'patch', releases: [published('v1.4.5')], explicitVersion })
        ).toThrow(/version must be|version_suffix must be/)
      })
  )
})

describe('release dry run', () => {
  it('evaluates the version gate with GitHub reads but emits no cut outputs or Git changes', () =>
    inReleaseRepo('2026.1215.0', async ({ cwd, root, git }) => {
      const output = join(root, 'outputs')
      const summary = join(root, 'summary')
      const env = {
        GITHUB_REPOSITORY: 'zpyoung/quirky',
        GH_TOKEN: 'test-token',
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        KIND: 'patch',
        EXPLICIT_VERSION: '2026.1216.0'
      }
      const before = git('rev-parse', 'HEAD')
      const fetchImpl = vi.fn(async () => new Response(JSON.stringify([published('v2026.1215.0')])))
      await runReleaseCutPlan({ env, cwd, dryRun: true, fetchImpl })
      await expect(
        runReleaseCutPlan({
          env: { ...env, EXPLICIT_VERSION: '2026.1215.0' },
          cwd,
          dryRun: true,
          fetchImpl
        })
      ).rejects.toThrow(/not greater than latest stable/)
      for (const [url, init] of fetchImpl.mock.calls) {
        expect(new URL(url).pathname).toBe('/repos/zpyoung/quirky/releases')
        expect(init.method ?? 'GET').toBe('GET')
      }
      expect(readFileSync(summary, 'utf8')).toContain('Dry run: Next version: 2026.1216.0')
      expect(existsSync(output)).toBe(false)
      expect(git('rev-parse', 'HEAD')).toBe(before)
      expect(git('tag', '--list')).toBe('')
      expect(git('status', '--porcelain')).toBe('')

      // The same plan emits the handoff used by a live cut.
      await runReleaseCutPlan({ env, cwd, fetchImpl })
      expect(readFileSync(output, 'utf8').trim()).toBe('version=2026.1216.0')
    }))
})
