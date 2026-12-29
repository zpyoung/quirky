import assert from 'node:assert/strict'
import test from 'node:test'
import { distributionScope } from './pr-distribution-scope.mjs'

function plan(file, diff = '', flags = {}) {
  return distributionScope({ files: [file], lines: new Map([[file, diff]]), ...flags })
}

test('ordinary host edits keep extraction without qualifying an artifact or packing SDKs', () => {
  assert.deepEqual(plan('src/main/plugins/plugin-sessions.ts'), {
    server: false,
    pack: false,
    extraction: true
  })
  assert.deepEqual(plan('plugins/pi-bolt/src/worker.ts'), {
    server: false,
    pack: false,
    extraction: true
  })
})

test('web-only tsconfig changes do not package the server or SDK, unlike SDK aliases', () => {
  const config = 'config/tsconfig.web.json'
  assert.deepEqual(plan(config, '"@renderer/*": ["../src/renderer/src/*"]'), {
    server: false,
    pack: false,
    extraction: true
  })
  assert.equal(
    plan(config, '"@quirky/plugin-sdk": ["../src/packages/plugin-sdk/index.ts"]').pack,
    true
  )
  assert.equal(plan(config, '  "../src/packages/process-host/entry.ts"').pack, true)
})

test('distribution manifest and isolated consumer changes pack the SDK', () => {
  for (const file of [
    'plugins/pi-bolt/quirky-plugin.json',
    'plugins/example-provider/package-lock.json',
    'examples/plugins/check-in/package.json',
    'tests/e2e/packed-contracts/worker.test.ts',
    'config/scripts/build-plugin-sdk.mjs',
    'config/scripts/build-bundled-plugins.mjs'
  ]) {
    assert.equal(plan(file).pack, true, file)
  }
  assert.equal(plan('.github/workflows/chat-workflow-proof.yml').extraction, true)
})

test('server entry points, deployment boundaries and artifact tests qualify', () => {
  for (const file of [
    'src/main/plugins/plugin-host-entry.ts',
    'src/main/managed-server/managed-session.ts',
    'src/main/ssh/ssh-linux-connection.ts',
    'src/shared/pty-running-work-probe.test.ts',
    'config/scripts/build-quirkyd-template.mjs',
    'src/main/rpc/migrations/profile-v2.ts'
  ]) {
    assert.equal(plan(file).server, true, file)
  }
})

test('lockfile path is not proof of shipped dependency changes', () => {
  assert.deepEqual(plan('pnpm-lock.yaml'), { server: false, pack: false, extraction: false })
  assert.equal(plan('pnpm-lock.yaml', '', { runtime: true }).server, true)
  assert.equal(plan('pnpm-lock.yaml', '', { runtime: true }).pack, true)
})

test('an RPC permission edit qualifies even when the handler path did not change', () => {
  const file = 'src/main/runtime/rpc/methods/accounts.ts'
  assert.equal(plan(file, 'return listAccounts()').server, false)
  assert.equal(plan(file, "permission: 'accounts-admin',").server, true)
})
