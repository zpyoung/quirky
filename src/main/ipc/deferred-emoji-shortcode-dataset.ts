import { createRequire } from 'node:module'
import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isBunCompiledExecutable } from '../../shared/bun-compiled-executable'
import { QUIRKYD_EMOJI_SHORTCODE_DATASET } from '../../shared/quirkyd-artifacts'
import type { EmojiShortcodeDataset } from '../../shared/emoji-shortcode-catalog'

// Why createRequire (same reason as linear-sdk.ts): a static import inlines the 166 KB
// shortcode dataset into out/main/index.js and JSON.parses it on every launch, while only
// worktree-name sanitization ever reads it. app.asar ships no node_modules, so this bare require
// resolves out of Resources/node_modules — electron-builder.config.cjs copies exactly this file
// there (the package root is 49 MB of locale data).
const requireFromMain = createRequire(__filename)

export function requireEmojiShortcodeDataset(): EmojiShortcodeDataset {
  const dataset: EmojiShortcodeDataset = isBunCompiledExecutable()
    ? requireFromMain(
        join(dirname(realpathSync(process.execPath)), QUIRKYD_EMOJI_SHORTCODE_DATASET)
      )
    : requireFromMain('emojibase-data/en/shortcodes/emojibase.json')
  return dataset
}
