import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createAppStoreUpdateSource, parseAppStoreLookup } from './app-store-update-source'
import { isNewerReleaseVersion } from './app-update-source'
import {
  createGithubReleaseUpdateSource,
  installableReleaseUrl,
  parseMobileAndroidTagVersions
} from './github-release-update-source'

// Recorded once from the live endpoints on 2026-09-28, unedited.
function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))
}
const tagRefs = fixture('github-mobile-android-tag-refs.json')
const release050 = fixture('github-release-mobile-android-v0.0.50.json')
const lookup = fixture('itunes-lookup-com.zpyoung.quirky.mobile.json')

const REFS_URL =
  'https://api.github.com/repos/zpyoung/quirky/git/matching-refs/tags/mobile-android-v'
const releaseUrl = (version: string) =>
  `https://api.github.com/repos/zpyoung/quirky/releases/tags/mobile-android-v${version}`

function fakeFetch(routes: Record<string, { status: number; body?: unknown }>) {
  const requested: string[] = []
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input)
    requested.push(url)
    const route = routes[url]
    if (!route) {
      throw new Error(`unexpected request ${url}`)
    }
    return new Response(JSON.stringify(route.body ?? {}), { status: route.status })
  }
  return { fetchImpl, requested }
}

const signal = new AbortController().signal

describe('version compare', () => {
  it.each([
    ['0.0.51', '0.0.48', true],
    ['0.0.10', '0.0.9', true],
    ['0.0.48', '0.0.48', false],
    ['0.0.47', '0.0.48', false],
    ['0.0.52-rc.1', '0.0.48', false],
    ['latest', '0.0.48', false]
  ])('treats %s over %s as newer: %s', (candidate, installed, newer) => {
    expect(isNewerReleaseVersion(candidate, installed)).toBe(newer)
  })
})

const RELEASE_050_PAGE = 'https://github.com/zpyoung/quirky/releases/tag/mobile-android-v0.0.50'

/** GitHub answering the recorded tag refs, plus the release probes a case scripts. */
function github(releases: Record<string, { status: number; body?: unknown }> = {}) {
  const routes = Object.fromEntries(
    Object.entries(releases).map(([version, route]) => [releaseUrl(version), route])
  )
  const { fetchImpl, requested } = fakeFetch({
    [REFS_URL]: { status: 200, body: tagRefs },
    ...routes
  })
  const source = createGithubReleaseUpdateSource(fetchImpl)
  return { check: (installed: string) => source.check(installed, signal), requested }
}

describe('GitHub release source (Android sideload)', () => {
  it('reads every mobile-android tag from the recorded refs', () => {
    const versions = parseMobileAndroidTagVersions(tagRefs)
    expect(versions).toHaveLength(24)
    expect(versions).toContain('0.0.50')
    expect(versions).not.toContain('0.0.49')
  })

  it('accepts the recorded release only because it is published with an APK', () => {
    expect(installableReleaseUrl(release050)).toBe(
      'https://github.com/zpyoung/quirky/releases/tag/mobile-android-v0.0.50'
    )
    expect(installableReleaseUrl({ ...Object(release050), draft: true })).toBeNull()
    expect(installableReleaseUrl({ ...Object(release050), assets: [] })).toBeNull()
  })

  it('offers the newest tag above the installed version once its release is proven', async () => {
    const { check, requested } = github({ '0.0.50': { status: 200, body: release050 } })
    await expect(check('0.0.47')).resolves.toEqual({
      kind: 'available',
      version: '0.0.50',
      url: RELEASE_050_PAGE
    })
    expect(requested).toEqual([REFS_URL, releaseUrl('0.0.50')])
  })

  it('falls back past a tag whose build never published a release', async () => {
    const release048 = { ...Object(release050), html_url: 'https://example.test/048' }
    const { check } = github({
      '0.0.50': { status: 404 },
      '0.0.48': { status: 200, body: release048 }
    })
    await expect(check('0.0.47')).resolves.toEqual({
      kind: 'available',
      version: '0.0.48',
      url: 'https://example.test/048'
    })
  })

  it('probes at most three candidates and then reports current', async () => {
    const { check, requested } = github({
      '0.0.50': { status: 404 },
      '0.0.48': { status: 404 },
      '0.0.47': { status: 404 }
    })
    await expect(check('0.0.14')).resolves.toEqual({ kind: 'current' })
    expect(requested).toHaveLength(4)
  })

  it('makes no release probe when nothing is newer', async () => {
    const { check, requested } = github()
    await expect(check('0.0.51')).resolves.toEqual({ kind: 'current' })
    expect(requested).toEqual([REFS_URL])
  })

  it('opens the release page GitHub reports, not one built from the tag', async () => {
    const url = 'https://github.com/zpyoung/quirky/releases/tag/renamed-page'
    const renamed = { ...Object(release050), html_url: url }
    const { check } = github({ '0.0.50': { status: 200, body: renamed } })
    await expect(check('0.0.48')).resolves.toEqual({ kind: 'available', version: '0.0.50', url })
  })

  it('rejects on a release probe 5xx instead of moving to an older candidate', async () => {
    const { check, requested } = github({ '0.0.50': { status: 502 } })
    await expect(check('0.0.47')).rejects.toThrow('release HTTP 502')
    expect(requested).toEqual([REFS_URL, releaseUrl('0.0.50')])
  })

  it('rejects when a release probe cannot reach GitHub', async () => {
    await expect(github().check('0.0.47')).rejects.toThrow('unexpected request')
  })

  it('rejects when GitHub refuses, so the check counts as failed rather than current', async () => {
    const { fetchImpl } = fakeFetch({ [REFS_URL]: { status: 403 } })
    await expect(
      createGithubReleaseUpdateSource(fetchImpl).check('0.0.47', signal)
    ).rejects.toThrow('tag refs HTTP 403')
  })
})

describe('App Store source (iOS)', () => {
  const LOOKUP = 'https://itunes.apple.com/lookup?bundleId=com.zpyoung.quirky.mobile'

  it('reads the store version and App Store page from the recorded lookup', () => {
    expect(parseAppStoreLookup(lookup)).toEqual({
      version: '0.0.51',
      url: 'https://apps.apple.com/us/app/example/id0000000000?uo=4'
    })
  })

  it('offers the store version only when it is newer than the installed one', async () => {
    const { fetchImpl } = fakeFetch({ [LOOKUP]: { status: 200, body: lookup } })
    const source = createAppStoreUpdateSource(fetchImpl)
    await expect(source.check('0.0.48', signal)).resolves.toEqual({
      kind: 'available',
      version: '0.0.51',
      url: 'https://apps.apple.com/us/app/example/id0000000000?uo=4'
    })
    await expect(source.check('0.0.51', signal)).resolves.toEqual({ kind: 'current' })
  })

  it('stays quiet when the lookup has no listing for this bundle id', async () => {
    const { fetchImpl } = fakeFetch({
      [LOOKUP]: { status: 200, body: { resultCount: 0, results: [] } }
    })
    await expect(createAppStoreUpdateSource(fetchImpl).check('0.0.1', signal)).resolves.toEqual({
      kind: 'current'
    })
  })
})
