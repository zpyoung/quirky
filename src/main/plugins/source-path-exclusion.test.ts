import { expect, it } from 'vitest'
import { plainFolderExclusion, sourcePathExclusion } from './source-path-exclusion'

it.each([
  ['.env', 'secret'],
  ['apps/web/.ENV.production', 'secret'],
  ['.env.example', null],
  ['src/environment.ts', null],
  ['config/service-account-prod.json', 'secret'],
  ['src/secrets.ts', null],
  ['.ssh/config', 'secret'],
  ['certs/server.pem', 'secret'],
  ['.claude/.credentials.json', 'secret'],
  ['.codex/auth.json', 'secret'],
  ['node_modules/pkg/index.js', 'generated'],
  ['public/app.min.js', 'generated'],
  ['src/minify.js', null]
])('classifies %s as %s', (path, expected) => {
  expect(sourcePathExclusion(path)).toBe(expected)
})

it('also leaves build output out of a folder that has no ignore rules', () => {
  expect(plainFolderExclusion('app/dist', true)).toBe('generated')
  expect(plainFolderExclusion('app/.aws', true)).toBe('secret')
  expect(plainFolderExclusion('.config', true)).toBeNull()
  expect(plainFolderExclusion('.config/gh', true)).toBe('secret')
  expect(plainFolderExclusion('app/dist/main.js', false)).toBe('generated')
  expect(sourcePathExclusion('app/dist/main.js')).toBeNull()
})
