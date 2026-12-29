const uiRoot = /^(?:src\/renderer\/src|mobile\/(?:app|src)|plugins)\//
const productRoot = /^(?:src|mobile\/(?:app|src|modules)|plugins)\//
const code = /\.[cm]?[jt]sx?$/
const translations = /\/(?:i18n|locales?)\/.*\.json$/
const testPath =
  /(?:^|\/)(?:__tests__|__fixtures__|tests?|fixtures|__snapshots__)\/|\.(?:test|spec|node-test|d)\.[cm]?[jt]sx?$/
const styleOrAsset =
  /\.(?:css|scss|sass|less|styl|svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|html)$/i
const markup =
  /<\/?\s*>|<\/[A-Za-z][\w.:-]*\s*>|<[A-Za-z][\w.:-]*(?:\s|\/>)|<[a-z][\w-]*>|\b(?:className|style|aria-[\w-]+)\s*=|^\s*<[A-Za-z][\w.:-]*$|\b(?:render|createElement)\s*\(|\b(?:textContent|innerHTML)\b/m
const storybookInputs =
  /^(?:config\/storybook\/|tests\/e2e\/(?:storybook-[^/]+\.spec\.ts$|helpers\/storybook-[^/]+\.ts$))/
const evidenceSpec = 'tests/e2e/ui-evidence.spec.ts'
const storybookSpec = 'tests/e2e/storybook-issues.spec.ts'
const harnessInputs = new Set([
  '.github/workflows/e2e.yml',
  'config/scripts/ci-ui-evidence.mjs',
  evidenceSpec
])

function isStorybookInput(file) {
  return storybookInputs.test(file) || (uiRoot.test(file) && /\.stories\.[cm]?[jt]sx?$/.test(file))
}

export function visualSurfaces({
  files,
  lines,
  visualChange = process.env.QUIRKY_VISUAL_CHANGE === 'true'
}) {
  const surfaces = files.filter(
    (file) =>
      isStorybookInput(file) ||
      (uiRoot.test(file) &&
        !testPath.test(file) &&
        ((visualChange && (code.test(file) || translations.test(file))) ||
          styleOrAsset.test(file) ||
          (code.test(file) && markup.test(lines.get(file) ?? ''))))
  )
  if (visualChange && surfaces.length === 0) {
    // A visible behavior change can originate outside a UI entry (for example, in an IPC handler).
    return files.filter((file) => productRoot.test(file) && !testPath.test(file) && code.test(file))
  }
  return surfaces
}

export function visualScope(context) {
  const visualChange = context.visualChange ?? process.env.QUIRKY_VISUAL_CHANGE === 'true'
  const manifest = context.lines.get('package.json') ?? ''
  const harness =
    context.files.some((file) => harnessInputs.has(file)) || /"test:e2e(?::[^"]+)?":/.test(manifest)
  const storybook =
    context.files.some(isStorybookInput) ||
    context.files.includes('config/vitest.config.ts') ||
    context.files.includes('.github/workflows/e2e.yml') ||
    /"(?:test:storybook|storybook|@storybook\/[^"]+)":/.test(manifest)
  return {
    visual: visualChange || visualSurfaces(context).length > 0,
    storybook,
    e2e_specs: [...(harness ? [evidenceSpec] : []), ...(storybook ? [storybookSpec] : [])]
  }
}

// Deleting a story or changing shared preview code invalidates the catalog, not just one play.
export function storybookPlays({ files, edited, lines }) {
  const inputs = files.filter(
    (file) =>
      isStorybookInput(file) ||
      file === 'config/vitest.config.ts' ||
      file === '.github/workflows/e2e.yml'
  )
  if (
    /"(?:test:storybook|storybook|@storybook\/[^"]+)":/.test(lines.get('package.json') ?? '') ||
    inputs.some(
      (file) => !/^config\/storybook\/[\w./-]+\.stories\.tsx$/.test(file) || !edited.includes(file)
    )
  ) {
    return []
  }
  return inputs
}
