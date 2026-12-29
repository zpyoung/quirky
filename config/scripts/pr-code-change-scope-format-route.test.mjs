import { expect, it } from 'vitest'
import { classifyPrJobs } from './pr-code-change-scope.mjs'

it.each(['README.md', '.github/ISSUE_TEMPLATE/bug.yml'])(
  'runs static analysis, and only it, for a %s diff the formatter reads',
  (file) => {
    expect(classifyPrJobs([file])).toMatchObject({
      should_run: false,
      static_analysis: true,
      typecheck: false,
      test: false
    })
  }
)

it('runs static analysis on mobile paths covered by the wrapped audits, even outside formatting', () => {
  expect(classifyPrJobs(['mobile/assets/icon.png'])).toMatchObject({
    should_run: false,
    static_analysis: true,
    mobile_dependencies: true
  })
})

it('leaves paths the formatter ignores out of static analysis', () => {
  expect(classifyPrJobs(['docs/assets/logo.png']).static_analysis).toBe(false)
})

it.each(['mobile.yml', 'mobile-ios-release.yml', 'mobile-android-release.yml', 'new.yml'])(
  'requires workflow contracts even for desktop-irrelevant %s',
  (workflow) => {
    for (const extra of [
      [],
      ['README.md'],
      ['config/scripts/run-mobile-ci-tests.mjs'],
      ['unknown']
    ]) {
      expect(
        classifyPrJobs([`.github/workflows/${workflow}`, ...extra], { allowMobileCiTools: true })
      ).toMatchObject({
        static_analysis: true,
        test: true,
        mobile_ci_tools: false
      })
    }
  }
)
