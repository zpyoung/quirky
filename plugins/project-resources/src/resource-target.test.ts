import type { ProjectCatalog } from '@quirky/plugin-sdk'
import { SAVED_BUILD_ADDRESS } from '@quirky/plugin-sdk/live-resources-fixtures'
import { expect, it } from 'vitest'
import { resolveTarget, type ResourceTarget } from './resource-target'

const catalog: ProjectCatalog = {
  approved: ['project:app', 'folder:notes'],
  projects: [{ id: 'app', displayName: 'App', sourceRepoIds: ['repo-app'] }],
  repos: [{ id: 'repo-app', projectGroupId: null }],
  groups: [],
  folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
  worktrees: [
    { id: 'main', repoId: 'repo-app', projectId: 'app' },
    { id: 'unassigned', repoId: 'repo-app', projectId: null },
    { id: 'elsewhere', repoId: 'repo-app', projectId: 'other' }
  ],
  detached: []
}
const resolve = (target: ResourceTarget, projectKey = 'project:app') =>
  resolveTarget(target, catalog, projectKey)
const identity = (url: string) => resolve({ kind: 'url', url }).identity
const refusal = (target: ResourceTarget, projectKey?: string) => {
  try {
    resolve(target, projectKey)
  } catch (error) {
    return error
  }
  throw new Error('Expected a refusal')
}

it('treats addresses as equal only when the URL standard does', () => {
  expect(identity('HTTPS://Example.com:443/a/../b#')).toBe(identity('https://example.com/b'))
  const distinct = [
    'https://example.com/b',
    'http://example.com/b',
    'https://www.example.com/b',
    'https://example.com/b/',
    'https://example.com/B',
    'https://example.com/b?view=1',
    'https://example.com/b?view=1&sort=2',
    'https://example.com/b?sort=2&view=1',
    'https://example.com/b#one',
    'https://example.com/b#two'
  ]
  expect(new Set(distinct.map(identity)).size).toBe(distinct.length)
})

it.each([
  'https://user:pass@example.com/',
  'https://user@example.com/',
  'https://example.com/?access_token=abc123',
  'https://example.com/?api-key=abc123',
  'https://example.com/#id_token=abc123',
  'https://example.com/#/callback?token=abc123',
  'https://example.com/callback?code=abc&state=def',
  'https://bucket.s3.amazonaws.com/a?X-Amz-Credential=a&X-Amz-Signature=b',
  'https://storage.googleapis.com/a?X-Goog-Signature=b',
  'https://account.blob.core.windows.net/a?sv=2024&sig=b',
  'https://d111.cloudfront.net/a?Key-Pair-Id=K1&Signature=b',
  'https://example.com/app;jsessionid=1A2B3C',
  'https://hooks.slack.com/services/T000/B000/abc',
  'https://discord.com/api/webhooks/1/abc',
  'https://example.com/login?next=https%3A%2F%2Fexample.com%2F%3Fpassword%3Dabc',
  'https://example.com/login?next=%2Fcallback%3Ftoken%3Dabc',
  'https://example.com/ghp_abcdefghijklmnopqrstuvwxyz0123456789'
])('refuses an address that carries a credential: %s', (url) => {
  const error = refusal({ kind: 'url', url })
  expect(error).toMatchObject({ code: 'credentials_refused' })
  expect(String(error)).not.toContain('abc')
})

it('keeps ordinary parameters that only resemble credentials', () => {
  for (const url of [
    'https://example.com/list?pageToken=abc&key=status&code=200',
    'https://example.com/docs/tokens#token-format',
    'https://example.com/search?q=which%20token%3F',
    'https://example.com/sk-learn-pipelines-for-new-teams',
    'https://example.com/?token='
  ]) {
    expect(resolve({ kind: 'url', url })).toMatchObject({ kind: 'link', url })
  }
})

it.each([
  ['javascript:alert(1)', 'unsupported_scheme'],
  ['data:text/html,<script>1</script>', 'unsupported_scheme'],
  ['file:///etc/passwd', 'unsupported_scheme'],
  ['vscode://file/tmp', 'unsupported_scheme'],
  ['example.com/page', 'invalid_address'],
  ['https://exa\nmple.com/', 'invalid_address'],
  ['', 'invalid_address']
])('refuses %j', (url, code) => {
  expect(refusal({ kind: 'url', url })).toMatchObject({ code })
})

it('recognizes a whole tracker item and leaves a part of one as its own link', () => {
  expect(resolve({ kind: 'url', url: 'https://github.com/Acme/App/pull/7/' })).toMatchObject({
    kind: 'tracker',
    provider: 'github',
    itemType: 'pr',
    name: 'Acme/App#7'
  })
  for (const url of [
    'https://github.com/Acme/App/pull/7/files',
    'https://github.com/Acme/App/pull/7#discussion_r1',
    'https://git.example.com/acme/app/issues/7',
    'https://shop.example.com/browse/item-12'
  ]) {
    expect(resolve({ kind: 'url', url })).toMatchObject({ kind: 'link', url })
  }
  expect(
    resolve({ kind: 'tracker', url: 'https://github.com/Acme/App/pull/7/files?w=1#diff' })
  ).toMatchObject({ kind: 'tracker', url: 'https://github.com/Acme/App/pull/7' })
  expect(refusal({ kind: 'tracker', url: 'https://example.com/a' })).toMatchObject({
    code: 'unsupported_tracker'
  })
})

it('keeps project paths and paths in one exact workspace apart', () => {
  const targets: ResourceTarget[] = [
    { kind: 'project-path', path: 'docs/plan.md' },
    { kind: 'workspace-path', workspaceKey: 'worktree:main', path: 'docs/plan.md' },
    { kind: 'workspace-path', workspaceKey: 'worktree:unassigned', path: 'docs/plan.md' }
  ]
  expect(new Set(targets.map((target) => resolve(target).identity)).size).toBe(3)
  expect(resolve({ kind: 'project-path', path: './docs//plan.md' }).identity).toBe(
    resolve(targets[0]).identity
  )
  expect(resolve({ kind: 'project-path', path: './' })).toMatchObject({ path: '.' })
})

it('tells lines apart from the whole file and from other lines', () => {
  const lines = (start: number, end: number, digest = 'a'): ResourceTarget => ({
    kind: 'project-path',
    path: 'src/app.ts',
    item: 'file',
    lines: { start, end, digest: digest.repeat(64) }
  })
  const whole = resolve({ kind: 'project-path', path: 'src/app.ts', item: 'file' })
  expect(whole.identity).toBe(resolve({ kind: 'project-path', path: 'src/app.ts' }).identity)
  const identities = [whole, resolve(lines(3, 6)), resolve(lines(3, 7)), resolve(lines(3, 3))]
  expect(new Set(identities.map(({ identity }) => identity)).size).toBe(4)
  // The same lines with new text are the same reference, so saving them again adds nothing.
  expect(resolve(lines(3, 6, 'b')).identity).toBe(identities[1].identity)
  expect(identities.map(({ name }) => name)).toEqual([
    'src/app.ts',
    'src/app.ts:3-6',
    'src/app.ts:3-7',
    'src/app.ts:3'
  ])
})

it.each(['', '/etc/passwd', '~/notes', '../sibling', 'docs/../../up', 'C:/x', 'a\\b', 'a\0b'])(
  'refuses the path %j',
  (path) => {
    expect(refusal({ kind: 'project-path', path })).toMatchObject({ code: 'invalid_path' })
  }
)

it('accepts only workspaces that belong to the project or folder', () => {
  const inWorkspace = (workspaceKey: string): ResourceTarget => ({
    kind: 'workspace-path',
    workspaceKey,
    path: 'a'
  })
  for (const key of ['worktree:elsewhere', 'worktree:missing', 'folder:notes']) {
    expect(refusal(inWorkspace(key))).toMatchObject({ code: 'unknown_workspace' })
  }
  expect(resolve(inWorkspace('folder:notes'), 'folder:notes').kind).toBe('workspace-path')
  expect(refusal(inWorkspace('worktree:main'), 'folder:notes')).toMatchObject({
    code: 'unknown_workspace'
  })
})

it('keeps a live address whole and matches it by resource, not schema version', () => {
  const address = { ...SAVED_BUILD_ADDRESS, projectKey: 'project:app' }
  const saved = resolve({ kind: 'live', address })
  expect(saved).toMatchObject({ kind: 'live', address, name: address.key })
  expect(resolve({ kind: 'live', address: { ...address, schema: 2 } }).identity).toBe(
    saved.identity
  )
  for (const change of [{ key: 'bld_0000' }, { keyspace: 2 }, { provider: 'lab.other' }]) {
    expect(resolve({ kind: 'live', address: { ...address, ...change } }).identity).not.toBe(
      saved.identity
    )
  }
})

it('refuses a live address from another project or host', () => {
  const address = { ...SAVED_BUILD_ADDRESS, projectKey: 'project:app' }
  for (const [change, projectKey] of [
    [{}, 'folder:notes'],
    [{ hostId: 'ssh:build-box' }, 'project:app']
  ] as const) {
    expect(refusal({ kind: 'live', address: { ...address, ...change } }, projectKey)).toMatchObject(
      {
        code: 'invalid_argument'
      }
    )
  }
})

it('refuses a live address whose key is a credential', () => {
  const key = `ghp_${'a1'.repeat(18)}`
  const address = { ...SAVED_BUILD_ADDRESS, projectKey: 'project:app', key }
  expect(refusal({ kind: 'live', address })).toMatchObject({ code: 'credentials_refused' })
})
