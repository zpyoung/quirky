import { describe, expect, it } from 'vitest'
import { deriveRepositoryHomepages, sanitizeRepositoryHomepages } from './repository-homepages'

const fetchRemote = (name: string, url: string): string => `${name}\t${url} (fetch)`

function derive(...remotes: [name: string, url: string][]) {
  return deriveRepositoryHomepages(remotes.map(([name, url]) => fetchRemote(name, url)).join('\n'))
}

describe('repository homepages', () => {
  it('opens the fetch origin even when upstream and a push mirror exist', () => {
    expect(
      deriveRepositoryHomepages(
        [
          fetchRemote('upstream', 'https://github.com/team/Beacon.git'),
          `${fetchRemote('origin', 'git@github.com:me/Beacon.git')} [blob:none]`,
          'origin\tgit@github.com:mirror/Beacon.git (push)'
        ].join('\n')
      )
    ).toEqual([{ remoteName: 'origin', url: 'https://github.com/me/Beacon', provider: 'github' }])
  })

  it('keeps a valid upstream when origin is local, and preserves the preferred name for duplicates', () => {
    expect(
      derive(
        ['origin', '../local.git'],
        ['backup', 'git@github.com:team/Beacon.git'],
        ['upstream', 'ssh://git@ssh.github.com:443/team/Beacon.git']
      )
    ).toEqual([
      { remoteName: 'upstream', url: 'https://github.com/team/Beacon', provider: 'github' }
    ])
  })

  it('sorts distinct custom choices and keeps one name per destination', () => {
    expect(
      derive(
        ['release', 'ssh://git@altssh.gitlab.com:443/team/subgroup/Beacon.git'],
        ['shadow', 'git@gitlab.com:team/subgroup/Beacon.git'],
        ['mirror', 'git@bitbucket.org:ops/Beacon.git']
      )
    ).toEqual([
      { remoteName: 'mirror', url: 'https://bitbucket.org/ops/Beacon', provider: 'bitbucket' },
      { remoteName: 'release', url: 'https://gitlab.com/team/subgroup/Beacon', provider: 'gitlab' }
    ])
  })

  it.each([
    ['github.com', 'github'],
    ['team.ghe.com', 'github'],
    ['gitlab.com', 'gitlab'],
    ['bitbucket.org', 'bitbucket'],
    ['codeberg.org', 'codeberg']
  ])('deduplicates www and trailing-dot aliases of %s', (host, provider) => {
    const homepages = derive(
      ['backup', `https://${host}/Team/Beacon.git`],
      ['mirror', `https://www.${host}./Team/Beacon.git`],
      ['release', `https://${host}./Team/Beacon.git`]
    )
    expect(homepages).toEqual([
      { remoteName: 'backup', url: `https://${host}/Team/Beacon`, provider }
    ])
    expect(
      sanitizeRepositoryHomepages([
        ...homepages,
        { remoteName: 'mirror', url: `https://www.${host}./Team/Beacon`, provider }
      ])
    ).toEqual(homepages)
  })

  it('recognizes an Azure organization with and without a final DNS dot', () => {
    const url = 'https://org.visualstudio.com/App/_git/Beacon'
    expect(derive(['mirror', url], ['backup', url.replace('.com/', '.com./')])).toEqual([
      {
        remoteName: 'backup',
        url: 'https://org.visualstudio.com./App/_git/Beacon',
        provider: 'azure'
      }
    ])
  })

  it('keeps distinct origins on an unrecognized host', () => {
    const homepages = derive(
      ['backup', 'https://forge.company.test/Team/Beacon.git'],
      ['mirror', 'https://www.forge.company.test/Team/Beacon.git'],
      ['release', 'https://forge.company.test./Team/Beacon.git']
    )
    expect(homepages).toEqual([
      { remoteName: 'backup', url: 'https://forge.company.test/Team/Beacon', provider: 'other' },
      {
        remoteName: 'mirror',
        url: 'https://www.forge.company.test/Team/Beacon',
        provider: 'other'
      },
      { remoteName: 'release', url: 'https://forge.company.test./Team/Beacon', provider: 'other' }
    ])
    expect(sanitizeRepositoryHomepages(homepages)).toEqual(homepages)
  })

  it.each([
    [
      'http://alice:password@gitlab.company.test:8080/tools/Team/Sub/Pr%6Fj%20A.git/?token=secret#secret',
      'http://gitlab.company.test:8080/tools/Team/Sub/Pr%6Fj%20A',
      'gitlab'
    ],
    [
      'https://code.company.test:9443/Team/Repo%2FName.git',
      'https://code.company.test:9443/Team/Repo%2FName',
      'other'
    ],
    ['https://github.com/Team/Name.git.git', 'https://github.com/Team/Name.git', 'github'],
    [
      'git@ssh.dev.azure.com:v3/Org/Project%20One/Repo',
      'https://dev.azure.com/Org/Project%20One/_git/Repo',
      'azure'
    ],
    [
      'ssh://git@vs-ssh.visualstudio.com/v3/Org/Project/Repo',
      'https://dev.azure.com/Org/Project/_git/Repo',
      'azure'
    ],
    [
      'https://Org.visualstudio.com/DefaultCollection/Project/_git/Repo',
      'https://org.visualstudio.com/DefaultCollection/Project/_git/Repo',
      'azure'
    ],
    [
      'https://build.company.test:8443/tfs/Collection/Project/_git/Repo',
      'https://build.company.test:8443/tfs/Collection/Project/_git/Repo',
      'azure'
    ],
    [
      'https://dev.azure.com/Org/scm/_git/Repo.git',
      'https://dev.azure.com/Org/scm/_git/Repo.git',
      'azure'
    ],
    [
      'https://forge.company.test/bitbucket/scm/TEAM/repo.git',
      'https://forge.company.test/bitbucket/projects/TEAM/repos/repo',
      'bitbucket'
    ],
    [
      'https://bitbucket.company.test/scm/Team/repo.git',
      'https://bitbucket.company.test/projects/Team/repos/repo',
      'bitbucket'
    ],
    [
      'https://forge.company.test/scm/Team/repo.git',
      'https://forge.company.test/scm/Team/repo',
      'other'
    ],
    [
      'https://github.company.test/Team/Beacon.git',
      'https://github.company.test/Team/Beacon',
      'github'
    ],
    ['git@codeberg.org:me/Beacon.git', 'https://codeberg.org/me/Beacon', 'codeberg'],
    [
      'https://notgitlab.company.test/team/repo.git',
      'https://notgitlab.company.test/team/repo',
      'other'
    ],
    [
      'https://github.com.attacker.test/team/repo.git',
      'https://github.com.attacker.test/team/repo',
      'other'
    ]
  ])('normalizes and revalidates %s', (clone, url, provider) => {
    const homepages = derive(['origin', clone])
    expect(homepages).toEqual([{ remoteName: 'origin', url, provider }])
    expect(sanitizeRepositoryHomepages(homepages)).toEqual(homepages)
  })

  it.each([
    'github.io',
    'www.gitlab.io.',
    'bitbucket.io',
    'github.io.company.test',
    'gitlab.io.company.test',
    'bitbucket.io.company.test',
    'github.net'
  ])('preserves unrecognized sites such as %s as generic links', (host) => {
    expect(derive(['origin', `https://${host}/team/docs/repo.git`])).toEqual([
      { remoteName: 'origin', url: `https://${host}/team/docs/repo`, provider: 'other' }
    ])
  })

  it.each([
    ['github.github.io', 'team/docs/repo'],
    ['gitlab.gitlab.io', 'team/repo'],
    ['bitbucket.bitbucket.io', 'team/repo'],
    ['github.pages.dev', 'team/repo'],
    ['codeberg.codeberg.page', 'team/repo'],
    ['www.github.github.io.', 'team/project/_git/repo'],
    ['project.bitbucket.io', 'projects/team/repos/repo'],
    ['project.pages.dev', 'bitbucket/scm/team/repo']
  ])('keeps Pages address %s/%s generic', (host, path) => {
    const url = `https://${host}/${path}`
    const homepage = { remoteName: 'origin', url, provider: 'other' }
    expect(derive(['origin', url])).toEqual([homepage])
    expect(sanitizeRepositoryHomepages([{ ...homepage, provider: 'github' }])).toEqual([homepage])
  })

  it.each([
    'file:///Team/Beacon.git',
    'javascript:alert(1)',
    '/Team/Beacon.git',
    'git@github-work:Team/Beacon.git',
    'ssh://git@gitlab.company.test/Team/Beacon.git',
    'git@github.com.attacker.test:Team/Beacon.git',
    'https://github.com./team/%2e%2e/repo.git',
    'https://github.com/team/%2e%2e%2frepo.git',
    'https://github.com/team/%2e.git',
    'https://github.com/scm/team/repo.git',
    'https://github.com/team/%0Arepo.git',
    'https://github.com/team/repo%ZZ.git',
    'https://github.com/team//repo.git',
    'https://github..com/team/repo.git',
    'https://github.com\\attacker.test/team/repo.git',
    'https://github.com/team/repo/issues/42',
    'git@ssh.dev.azure.com:v3/Org/Project',
    'https://dev.azure.com/Org/Project'
  ])('omits unusable or unsafe remote %s', (remote) => {
    expect(derive(['origin', remote])).toEqual([])
  })

  it('never uses push-only URLs or credential-shaped remote names', () => {
    expect(
      deriveRepositoryHomepages(
        [
          'origin\tgit@github.com:mirror/Beacon.git (push)',
          fetchRemote('alice:password@mirror', 'https://github.com/team/Beacon.git')
        ].join('\n')
      )
    ).toEqual([])
  })

  it('recomputes the provider of valid stored destinations', () => {
    expect(
      sanitizeRepositoryHomepages([
        { remoteName: 'origin', url: 'https://codeberg.org/Team/Beacon', provider: 'github' }
      ])
    ).toEqual([
      { remoteName: 'origin', url: 'https://codeberg.org/Team/Beacon', provider: 'codeberg' }
    ])
  })

  it('distinguishes invalid or missing saved data from a confirmed empty list', () => {
    const valid = {
      remoteName: 'origin',
      url: 'https://github.com/team/Beacon',
      provider: 'github'
    }
    expect(sanitizeRepositoryHomepages(undefined)).toBeUndefined()
    expect(sanitizeRepositoryHomepages({})).toBeUndefined()
    for (const invalid of [
      null,
      { remoteName: 'origin', url: valid.url },
      { ...valid, provider: 'unknown' },
      { ...valid, remoteName: 'token=secret' },
      { ...valid, url: 'https://alice:secret@github.com/team/Beacon' },
      { ...valid, url: `${valid.url}?token=secret` },
      { ...valid, url: `${valid.url}#secret` },
      { ...valid, url: 'https://github.com/' },
      { ...valid, url: 'https://github.com/team/Beacon/issues/42' }
    ]) {
      expect(sanitizeRepositoryHomepages([valid, invalid])).toBeUndefined()
    }
    expect(sanitizeRepositoryHomepages([])).toEqual([])
  })
})
