import { describe, expect, it } from 'vitest'
import { isAccountRoot, namesCredentialFile } from './avatar-credential-path'

describe('namesCredentialFile', () => {
  it.each([
    '~/.ssh/id_rsa',
    '$HOME/.ssh/config',
    '/Users/me/.SSH/id_ed25519',
    '.env',
    'apps/web/.env.production',
    'deploy/prod.env',
    'HEAD:.env',
    '--file=certs/server.pem',
    '-f.netrc',
    '~/.config/gh/hosts.yml',
    '~/Library/Keychains/login.keychain-db',
    '~/.docker//config.json',
    '~/.s*/id*',
    '~/.{ssh,aws}/config',
    '~/.{ssh/id_rsa,zshrc}',
    '~/.[s]sh/id_rsa',
    '$TARGET',
    '${TARGET}/config',
    'infra/terraform.tfstate',
    'client_secret.json',
    'deploy/credentials',
    '*a*a*a*a*a*a*a*a*a*a*a*b',
    `*${'a'.repeat(64_000)}`
  ])('counts %j', (word) => {
    expect(namesCredentialFile(word, true)).toBe(true)
  })

  it.each([
    'src/main/index.ts',
    'src/**/*.test.ts',
    '*.{ts,tsx}',
    '*.json',
    'src/*',
    '**/*config*',
    'app/routes/users.$id.tsx',
    '$PWD/src',
    '.env.example',
    '~/.ssh-notes.md',
    'id_rsa.pub',
    'process.env',
    'import.meta.env',
    'credentials',
    'import { env',
    '!.env',
    'foo$',
    '$HOME/project/readme.md',
    '-n5'
  ])('leaves %j alone', (word) => {
    expect(namesCredentialFile(word, true)).toBe(false)
  })
})

it('takes a tool path literally', () => {
  expect(namesCredentialFile('/work/[env]/$id', false)).toBe(false)
  expect(namesCredentialFile('/work/.env', false)).toBe(true)
  expect(namesCredentialFile('credentials', false)).toBe(true)
})

describe('isAccountRoot', () => {
  it('counts a home folder, everything above it and its .config, but no project', () => {
    for (const root of [
      '~',
      '~/.',
      '~/..',
      '~/src/..',
      '$HOME/.',
      '/',
      '/*',
      '//Users//me/.',
      '/home/me/',
      '/System/Volumes/Data/Users/me',
      '../..',
      './..',
      '~/.config/.'
    ]) {
      expect(isAccountRoot(root), root).toBe(true)
    }
    for (const folder of [
      '.',
      '*',
      'src/..',
      '../shared',
      '~/project',
      '/Users/me/project',
      `${'/'.repeat(128_000)}a`
    ]) {
      expect(isAccountRoot(folder), folder).toBe(false)
    }
  })
})
