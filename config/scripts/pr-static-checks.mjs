import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const lintConfig =
  /^(?:\.oxlintrc\.json|config\/(?:oxlint|scripts\/(?:sync-anti-slop-plugin|run-oxlint|oxlint-|oxc-cli-invocation))|\.github\/actions\/install-node-dependencies\/)/

export function staticInputs({ files, edited }, lines) {
  const wide = files.some(
    (file) =>
      lintConfig.test(file) ||
      (['package.json', 'pnpm-lock.yaml'].includes(file) &&
        /\b(?:oxlint|oxfmt|oxc-parser|eslint|typescript-eslint)\b/.test(lines.get(file) ?? ''))
  )
  return {
    lint: wide ? ['.'] : edited.filter((file) => /\.[cm]?[jt]sx?$/.test(file)),
    format: edited.filter((file) =>
      /\.(?:[cm]?[jt]sx?|json[c5]?|css|less|scss|md|mdx|ya?ml|vue|html|graphql|gql|toml)$/i.test(
        file
      )
    )
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const plan = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  if (plan.source !== process.env.GITHUB_SHA || plan.base !== process.env.BASE) {
    throw new Error('Stale static plan')
  }
  writeFileSync(join(process.env.RUNNER_TEMP, 'e2e-typecheck-paths'), `${plan.files.join('\0')}\0`)
  const run = (tool, args, paths) => {
    for (let i = 0; i < paths.length; i += 128) {
      execFileSync(
        `node_modules/.bin/${tool}`,
        [...args, '--no-error-on-unmatched-pattern', '--', ...paths.slice(i, i + 128)],
        { stdio: 'inherit' }
      )
    }
  }
  run('oxlint', ['--format', 'github'], plan.staticInputs.lint)
  run('oxfmt', ['--check'], plan.staticInputs.format)
}
