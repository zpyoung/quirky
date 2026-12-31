import { expect, type Locator, type Page } from '@stablyai/playwright-test'

/**
 * Settles rendering, then checks the real gallery DOM in one pass:
 * horizontal overflow, accessible names, and measured text contrast
 * (WCAG 4.5:1 normal text, 3:1 large text) against each text run's
 * effective background. Text over a gradient/image background is skipped
 * (no single ratio describes it) and disabled-control text is exempt.
 */
export async function assertPreviewWellFormed(page: Page, preview: Locator): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  const report = await preview.evaluate((root) => {
    const collapse = (value: string): string => value.trim().replace(/\s+/g, ' ')
    const describe = (element: Element): string => {
      const text = collapse(element.textContent ?? '').slice(0, 48)
      return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''} "${text}"`
    }
    const isShown = (element: Element): boolean => {
      const style = getComputedStyle(element)
      const rect = element.getBoundingClientRect()
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        rect.width > 0 &&
        rect.height > 0
      )
    }
    const inHiddenTree = (element: Element): boolean => {
      for (
        let node: Element | null = element;
        node && node !== root.parentElement;
        node = node.parentElement
      ) {
        if (node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('inert')) {
          return true
        }
      }
      return false
    }
    const overflow: string[] = []
    const documentElement = document.documentElement
    if (documentElement.scrollWidth > documentElement.clientWidth + 1) {
      overflow.push(
        `page scrolls horizontally by ${documentElement.scrollWidth - documentElement.clientWidth}px`
      )
    }
    const box = root.getBoundingClientRect()
    if (root.scrollWidth > root.clientWidth + 1) {
      overflow.push(
        `${describe(root)} scrollWidth ${root.scrollWidth}px exceeds clientWidth ${root.clientWidth}px`
      )
    }
    for (const element of root.querySelectorAll('*')) {
      if (!isShown(element)) {
        continue
      }
      const rect = element.getBoundingClientRect()
      if (rect.right <= box.right + 1.5 && rect.left >= box.left - 1.5) {
        continue
      }
      let insideScrollContainer = false
      for (
        let node: Element | null = element;
        node && node !== root.parentElement && !insideScrollContainer;
        node = node.parentElement
      ) {
        insideScrollContainer = ['auto', 'scroll'].includes(getComputedStyle(node).overflowX)
      }
      if (!insideScrollContainer) {
        overflow.push(
          `${describe(element)} paints outside the preview (right ${Math.round(rect.right - box.right)}px, left ${Math.round(box.left - rect.left)}px)`
        )
      }
    }
    const unnamed: string[] = []
    const labelText = (
      element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    ): string => {
      if (element.labels && element.labels.length > 0) {
        return [...element.labels].map((label) => label.textContent ?? '').join(' ')
      }
      return element.closest('label')?.textContent ?? ''
    }
    const accessibleName = (element: Element): string => {
      const ariaLabel = collapse(element.getAttribute('aria-label') ?? '')
      if (ariaLabel) {
        return ariaLabel
      }
      const refs = (element.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
      const byRefs = collapse(
        refs.map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
      )
      if (byRefs) {
        return byRefs
      }
      if (element instanceof HTMLInputElement) {
        if (['button', 'submit', 'reset'].includes(element.type)) {
          return collapse(element.value)
        }
        return collapse(labelText(element))
      }
      if (element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement) {
        return collapse(labelText(element))
      }
      return collapse(element.textContent ?? '') || collapse(element.getAttribute('title') ?? '')
    }
    const interactiveSelector =
      'a[href],button,input,select,textarea,[role="button"],[role="combobox"],[role="switch"],[role="checkbox"],[role="radio"],[role="tab"],[role="menuitem"],[role="option"],[role="textbox"],[role="searchbox"],[role="slider"],[role="spinbutton"]'
    for (const element of root.querySelectorAll(interactiveSelector)) {
      if (element instanceof HTMLInputElement && element.type === 'hidden') {
        continue
      }
      if (isShown(element) && !inHiddenTree(element) && !accessibleName(element)) {
        unnamed.push(`${describe(element)} has no accessible name`)
      }
    }
    for (const element of root.querySelectorAll('img,svg[role="img"]')) {
      if (!isShown(element) || inHiddenTree(element)) {
        continue
      }
      if (['presentation', 'none'].includes(element.getAttribute('role') ?? '')) {
        continue
      }
      if (element instanceof HTMLImageElement) {
        if (!element.hasAttribute('alt')) {
          unnamed.push(`${describe(element)} image is missing an alt attribute`)
        }
      } else if (
        !(
          element.getAttribute('aria-label')?.trim() ||
          element.querySelector('title')?.textContent?.trim()
        )
      ) {
        unnamed.push(`${describe(element)} svg[role="img"] has no accessible name`)
      }
    }
    type Rgba = [number, number, number, number]
    const swatch = document.createElement('canvas')
    swatch.width = swatch.height = 1
    const pixel = swatch.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })
    if (!pixel) {
      throw new Error('Cannot measure gallery contrast without a 2D canvas')
    }
    // Let the browser resolve modern CSS colors. Copy preserves each color's alpha
    // without blending with the previous sample on the reused canvas.
    pixel.globalCompositeOperation = 'copy'
    const invalidStyle = pixel.createLinearGradient(0, 0, 1, 0)
    const colors = new Map<string, Rgba>()
    const sampleColor = (value: string): Rgba => {
      const cached = colors.get(value)
      if (cached) {
        return cached
      }
      pixel.fillStyle = invalidStyle
      pixel.fillStyle = value
      if (typeof pixel.fillStyle !== 'string') {
        throw new Error(`Cannot sample computed gallery color: ${value}`)
      }
      pixel.fillRect(0, 0, 1, 1)
      const [r, g, b, alpha] = pixel.getImageData(0, 0, 1, 1).data
      const color: Rgba = [r, g, b, alpha / 255]
      colors.set(value, color)
      return color
    }
    const compositeOver = (foreground: Rgba, background: Rgba): Rgba => {
      const alpha = foreground[3] + background[3] * (1 - foreground[3])
      if (alpha <= 0) {
        return [0, 0, 0, 0]
      }
      const blend = (index: number): number =>
        (foreground[index] * foreground[3] +
          background[index] * background[3] * (1 - foreground[3])) /
        alpha
      return [blend(0), blend(1), blend(2), alpha]
    }
    const luminance = ([r, g, b]: Rgba): number => {
      const channel = (value: number): number => {
        const scaled = value / 255
        return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
    }
    const canvas: Rgba = [255, 255, 255, 1]
    const contrast: string[] = []
    let checked = 0
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) {
        continue
      }
      const element = node.parentElement
      if (!element || element instanceof HTMLScriptElement || element instanceof HTMLStyleElement) {
        continue
      }
      if (!isShown(element) || inHiddenTree(element)) {
        continue
      }
      if (element.closest(':disabled,[aria-disabled="true"]')) {
        continue
      }
      const style = getComputedStyle(element)
      const layers: Rgba[] = []
      let opacity = 1
      let hasImageBackground = false
      for (
        let ancestor: Element | null = element;
        ancestor && !hasImageBackground;
        ancestor = ancestor.parentElement
      ) {
        const ancestorStyle = ancestor === element ? style : getComputedStyle(ancestor)
        if (ancestorStyle.backgroundImage !== 'none') {
          hasImageBackground = true
          break
        }
        opacity *= Number.parseFloat(ancestorStyle.opacity)
        const background = sampleColor(ancestorStyle.backgroundColor)
        if (background[3] > 0) {
          layers.push(background)
        }
      }
      if (hasImageBackground) {
        continue
      }
      const foreground = sampleColor(style.color)
      let background = canvas
      for (let index = layers.length - 1; index >= 0; index--) {
        background = compositeOver(layers[index], background)
      }
      const effectiveForeground = compositeOver(
        [foreground[0], foreground[1], foreground[2], foreground[3] * opacity],
        background
      )
      const fontSize = Number.parseFloat(style.fontSize)
      const isLarge =
        fontSize >= 24 ||
        (fontSize >= 18.66 &&
          (Number.parseInt(style.fontWeight) >= 700 || style.fontWeight === 'bold'))
      const threshold = isLarge ? 3 : 4.5
      const foregroundLuminance = luminance(effectiveForeground)
      const backgroundLuminance = luminance(background)
      const ratio =
        (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
        (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
      checked += 1
      if (ratio < threshold) {
        const hex = (color: Rgba): string =>
          `#${color
            .slice(0, 3)
            .map((channel) => Math.round(channel).toString(16).padStart(2, '0'))
            .join('')}`
        contrast.push(
          `${describe(element)} contrast ${ratio.toFixed(2)}:1 is below ${threshold}:1 (${hex(effectiveForeground)} on ${hex(background)})`
        )
      }
    }
    return { overflow, unnamed, contrast, checked }
  })
  const showFirst = (lines: string[]): string => {
    const shown = lines.slice(0, 25).join('\n  ')
    return lines.length > 25 ? `${shown}\n  and ${lines.length - 25} more` : shown
  }
  expect(report.checked, 'expected visible text in the preview to contrast-check').toBeGreaterThan(
    0
  )
  expect(report.overflow, `horizontal overflow:\n  ${showFirst(report.overflow)}`).toEqual([])
  expect(report.unnamed, `missing accessible names:\n  ${showFirst(report.unnamed)}`).toEqual([])
  expect(report.contrast, `insufficient text contrast:\n  ${showFirst(report.contrast)}`).toEqual(
    []
  )
}
