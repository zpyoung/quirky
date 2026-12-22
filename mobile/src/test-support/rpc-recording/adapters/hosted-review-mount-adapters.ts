import type { MountAdapter } from '../recording-scenario'
import { operationModuleLoader } from '../operation-module-loader'
import { recordedCells, recordedOutcome } from '../recorded-sender'

const WORKTREE = 'repo42::/p'

const STATUS_WITH_STAGED_CHANGE = {
  branch: 'feature',
  head: 'abc1234',
  entries: [{ path: 'src/app.ts', status: 'modified', area: 'staged' }],
  upstreamStatus: { ahead: 1, behind: 0, hasUpstream: true }
}

/** Hosted-review create: the mutation chain (status, stage, commit, push, create, link). */
export function hostedReviewMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'source-control.review-git-preparation': ({ client }) => {
      const preparation = modules.load<
        typeof import('../../../source-control/mobile-hosted-review-git-preparation')
      >('mobile/src/source-control/mobile-hosted-review-git-preparation.ts')
      return recordedCells({ status: 'unread', committed: 'uncommitted' }, (keep, name) =>
        name === 'commit'
          ? keep(
              'committed',
              preparation.commitMobileHostedReviewStagedChanges(
                client,
                WORKTREE,
                'recorded message'
              )
            )
          : keep('status', preparation.readMobileHostedReviewGitStatus(client, WORKTREE))
      )
    },
    'source-control.remote-prerequisite': (context) => {
      const apply = modules.load<
        typeof import('../../../source-control/mobile-hosted-review-remote-prerequisite')
      >(
        'mobile/src/source-control/mobile-hosted-review-remote-prerequisite.ts'
      ).applyMobileHostedReviewRemotePrerequisite
      return recordedOutcome('outcome', 'unapplied', (args) => {
        const patchEquivalent = args.patchEquivalent === true
        return apply(
          context.client,
          WORKTREE,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scenario supplies the blocked reason as JSON, not as a typed prefill.
          { blockedReason: args.blockedReason } as Parameters<typeof apply>[2],
          {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the prerequisite reads only upstreamStatus off the status.
            status: {
              entries: [],
              upstreamStatus: { behindCommitsArePatchEquivalent: patchEquivalent }
            } as unknown as Parameters<typeof apply>[3]['status'],
            onProgress: (progress) => context.effect('progress', progress)
          }
        )
      })
    },
    'source-control.hosted-review-eligibility': ({ client }) => {
      const service = modules.load<
        typeof import('../../../source-control/mobile-hosted-review-service')
      >('mobile/src/source-control/mobile-hosted-review-service.ts')
      return recordedCells({ eligibility: 'unfetched', prefill: 'unresolved' }, (keep, name) =>
        name === 'prefill'
          ? keep(
              'prefill',
              service.resolveMobileHostedReviewPrefill(client, WORKTREE, {
                branch: 'feature',
                title: 'Recorded title'
              })
            )
          : keep(
              'eligibility',
              service.fetchMobileHostedReviewEligibility(client, WORKTREE, { branch: 'feature' })
            )
      )
    },
    'source-control.hosted-review-create': ({ client }) => {
      const create = modules.load<
        typeof import('../../../source-control/mobile-hosted-review-service')
      >('mobile/src/source-control/mobile-hosted-review-service.ts').createMobileHostedReview
      return recordedOutcome('outcome', 'uncreated', (args) =>
        create(client, WORKTREE, {
          provider: 'github',
          base: 'main',
          head: 'feature',
          title: 'Recorded title',
          body: 'Recorded body',
          draft: false,
          pushBeforeCreate: args.pushBeforeCreate === true
        })
      )
    },
    'source-control.create-intent': (context) => {
      const run = modules.load<
        typeof import('../../../source-control/mobile-hosted-review-create-intent-runner')
      >(
        'mobile/src/source-control/mobile-hosted-review-create-intent-runner.ts'
      ).runMobileHostedReviewCreateIntent
      return recordedOutcome('outcome', 'unrun', (args) =>
        run(context.client, WORKTREE, {
          branch: 'feature',
          title: 'Recorded title',
          ...(args.commitMessage === undefined
            ? {}
            : { commitMessage: String(args.commitMessage) }),
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the seed status is scenario data, not a validated host payload.
          status: STATUS_WITH_STAGED_CHANGE as unknown as Parameters<typeof run>[2]['status'],
          onProgress: (progress) => context.effect('progress', progress)
        })
      )
    }
  }
}
