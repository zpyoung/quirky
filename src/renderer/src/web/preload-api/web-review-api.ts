import type { PreloadApi } from '../../../../preload/api-types'

export function createHooksApi(): NonNullable<Partial<PreloadApi>['hooks']> {
  return {
    createIssueCommandRunner: async () => ({ launched: false }) as never
  }
}
