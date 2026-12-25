import type { ReviewMergeDependency } from '../../../src/shared/review-merge-dependency'

export function waitingForParentLabel(parent: ReviewMergeDependency): string {
  return `Waiting for #${parent.number}`
}

export function waitingForParentDescription(parent: ReviewMergeDependency): string {
  return `Targets ${parent.headRefName}. Merge #${parent.number}, then check this pull request’s base before merging.`
}
