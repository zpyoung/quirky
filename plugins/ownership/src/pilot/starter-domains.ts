import type { DomainPaths } from '../store/ownership-records'

const plugin = (id: string, label: string, contracts: string[] = []): DomainPaths => ({
  id,
  label,
  roots: [`plugins/${id}/`],
  contracts: [
    `plugins/${id}/src/contracts/`,
    `plugins/${id}/quirky-plugin.json`,
    ...contracts.map((path) => `plugins/${id}/${path}`)
  ]
})

/** The three domains the first map covers. A project with another map names its own. */
export const STARTER_DOMAINS: DomainPaths[] = [
  plugin('issues', 'Issues', ['src/pipeline-contract.ts']),
  plugin('pipelines', 'Pipelines'),
  plugin('workstreams', 'Workstreams')
]
