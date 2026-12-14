export type CheckStatus = 'success' | 'failure' | 'pending' | 'neutral' | 'none'
export type PRInfo = {
  number: number
  url: string
  title: string
  state: 'open' | 'draft' | 'closed' | 'merged'
  checksStatus: CheckStatus
  headRefName?: string | null
  updatedAt?: string
  mergeable?: string
}
