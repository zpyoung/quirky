/**
 * @param {string} family
 * @param {string} url
 * @param {string} weights
 * @param {string} range
 */
function terminalFontFaceCss(family, url, weights, range) {
  return [
    '@font-face{',
    `font-family:'${family}';`,
    `src:url('${url}') format('woff2');`,
    `font-weight:${weights};`,
    'font-style:normal;',
    'font-display:swap;',
    `unicode-range:${range};`,
    '}'
  ].join('')
}

/** @param {string} url */
export function terminalNerdFontCss(url) {
  return terminalFontFaceCss(
    'Quirky Nerd Font Symbols',
    url,
    '400',
    'U+E000-F8FF,U+F0000-FFFFD,U+100000-10FFFD'
  )
}

export const TERMINAL_BUNDLED_FONTS = /** @type {const} */ ({
  JetBrainsMono: { family: 'JetBrains Mono', weights: '100 800' },
  FiraCode: { family: 'Fira Code', weights: '300 700' },
  GeistMono: { family: 'Geist Mono', weights: '100 900' }
})

const LATIN =
  'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'
const LATIN_EXT =
  'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF'

/**
 * @param {keyof typeof TERMINAL_BUNDLED_FONTS} id
 * @param {string} latin
 * @param {string} latinExt
 */
export function terminalBundledFontCss(id, latin, latinExt) {
  const { family, weights } = TERMINAL_BUNDLED_FONTS[id]
  return (
    terminalFontFaceCss(family, latinExt, weights, LATIN_EXT) +
    terminalFontFaceCss(family, latin, weights, LATIN)
  )
}
