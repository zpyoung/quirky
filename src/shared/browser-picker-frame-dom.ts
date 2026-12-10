type FrameBounds = {
  x: number
  y: number
  width: number
  height: number
  scaleX: number
  scaleY: number
}

type FrameBoundsCache = Map<Element, FrameBounds | null>
type ViewportRect = Pick<
  DOMRectReadOnly,
  'x' | 'y' | 'width' | 'height' | 'left' | 'top' | 'right' | 'bottom'
>

// Serialized into both guest worlds; keep the factory self-contained after bundling.
function createBrowserPickerFrameDom(root: Document) {
  const node = globalThis.Node?.prototype
  const element = globalThis.Element?.prototype
  // Native getters avoid named form controls shadowing properties such as parentNode.
  const ownerDocument = node && Object.getOwnPropertyDescriptor(node, 'ownerDocument')?.get
  const isConnected = node && Object.getOwnPropertyDescriptor(node, 'isConnected')?.get
  const parentNode = node && Object.getOwnPropertyDescriptor(node, 'parentNode')?.get
  const getRootNode = node?.getRootNode
  const assignedSlot = element && Object.getOwnPropertyDescriptor(element, 'assignedSlot')?.get
  const shadowRoot = element && Object.getOwnPropertyDescriptor(element, 'shadowRoot')?.get
  const iframe = globalThis.HTMLIFrameElement?.prototype
  const frame = globalThis.HTMLFrameElement?.prototype
  const iframeDocument = iframe && Object.getOwnPropertyDescriptor(iframe, 'contentDocument')?.get
  const frameDocument = frame && Object.getOwnPropertyDescriptor(frame, 'contentDocument')?.get
  const noFrames: readonly Element[] = []

  return {
    ownerDocument(target: Node): Document | null {
      const doc: Document | null = ownerDocument ? ownerDocument.call(target) : target.ownerDocument
      return doc?.nodeType === 9 ? doc : null
    },
    isConnected(target: Node): boolean {
      return (isConnected ? isConnected.call(target) : target.isConnected) === true
    },
    parentNode(target: Node): Node | null {
      return parentNode ? parentNode.call(target) : target.parentNode
    },
    rootNode(target: Node): Node {
      return getRootNode ? getRootNode.call(target) : target.getRootNode()
    },
    isElement(value: Node | null): value is Element {
      return value?.nodeType === 1
    },
    parentElement(target: Element): Element | null {
      const parent = this.parentNode(target)
      return this.isElement(parent) ? parent : null
    },
    shadowRoot(target: Element): ShadowRoot | null {
      const shadow: unknown = shadowRoot ? shadowRoot.call(target) : target.shadowRoot
      return this.isShadowRoot(shadow) ? shadow : null
    },
    isShadowRoot(value: unknown): value is ShadowRoot {
      return (
        typeof value === 'object' &&
        value !== null &&
        'nodeType' in value &&
        value.nodeType === 11 &&
        'host' in value
      )
    },
    parent(target: Element): Element | null {
      const slot: HTMLSlotElement | null = assignedSlot
        ? assignedSlot.call(target)
        : target.assignedSlot
      if (slot?.nodeType === 1 && slot.localName === 'slot') {
        return slot
      }
      const parent = this.parentNode(target)
      return this.isShadowRoot(parent) ? parent.host : this.isElement(parent) ? parent : null
    },
    isFrame(target: Element): boolean {
      return (
        target.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
        (target.localName === 'iframe' || target.localName === 'frame')
      )
    },
    childDocument(target: Element): Document | null {
      if (!this.isFrame(target)) {
        return null
      }
      try {
        const getter = target.localName === 'iframe' ? iframeDocument : frameDocument
        const child: Document | null = getter ? getter.call(target) : null
        return child?.nodeType === 9 ? child : null
      } catch {
        return null
      }
    },
    frameElement(doc: Document): Element | null {
      if (doc === root) {
        return null
      }
      try {
        const owner = doc.defaultView?.frameElement
        return owner && this.isConnected(owner) && this.childDocument(owner) === doc ? owner : null
      } catch {
        return null
      }
    },
    framesTo(doc: Document | null): readonly Element[] | null {
      if (!doc) {
        return null
      }
      if (doc === root) {
        return noFrames
      }
      const frames: Element[] = []
      while (doc && doc !== root) {
        const owner = this.frameElement(doc)
        if (!owner) {
          return null
        }
        frames.push(owner)
        doc = this.ownerDocument(owner)
      }
      return doc === root ? frames : null
    },
    framesFor(target: Element, expectedDocument?: Document): readonly Element[] | null {
      if (!this.isConnected(target)) {
        return null
      }
      const doc = this.ownerDocument(target)
      return expectedDocument === undefined || doc === expectedDocument ? this.framesTo(doc) : null
    },
    frameBounds(target: Element, child: Document, cache?: FrameBoundsCache): FrameBounds | null {
      const cached = cache?.get(target)
      if (cached !== undefined) {
        return cached
      }
      const bounds = this.measureFrame(target, child)
      cache?.set(target, bounds)
      return bounds
    },
    measureFrame(target: Element, child: Document): FrameBounds | null {
      try {
        const view = child.defaultView
        const outer = this.ownerDocument(target)?.defaultView
        if (!view?.innerWidth || !view.innerHeight || !outer) {
          return null
        }

        const box = target.getBoundingClientRect()
        const style = outer.getComputedStyle(target)
        // A bounding box maps translation and positive scale, not rotation, skew, or perspective.
        for (let ancestor: Element | null = target; ancestor; ancestor = this.parent(ancestor)) {
          const computed = ancestor === target ? style : outer.getComputedStyle(ancestor)
          if (computed.transform && computed.transform !== 'none') {
            const matrix = new DOMMatrixReadOnly(computed.transform)
            if (!matrix.is2D || matrix.b || matrix.c || matrix.a <= 0 || matrix.d <= 0) {
              return null
            }
          }
          if (
            (computed.rotate && computed.rotate !== 'none' && computed.rotate !== '0deg') ||
            computed.scale?.split(/\s+/).some((factor) => Number.parseFloat(factor) <= 0) ||
            (computed.perspective && computed.perspective !== 'none') ||
            (computed.offsetPath && computed.offsetPath !== 'none')
          ) {
            return null
          }
        }
        const left = Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft)
        const right =
          Number.parseFloat(style.borderRightWidth) + Number.parseFloat(style.paddingRight)
        const top = Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.paddingTop)
        const bottom =
          Number.parseFloat(style.borderBottomWidth) + Number.parseFloat(style.paddingBottom)
        const borderBox = style.boxSizing === 'border-box'
        const width = Number.parseFloat(style.width) + (borderBox ? 0 : left + right)
        const height = Number.parseFloat(style.height) + (borderBox ? 0 : top + bottom)
        if (!(width > left + right && height > top + bottom && box.width > 0 && box.height > 0)) {
          return null
        }
        const scaleX = box.width / width
        const scaleY = box.height / height
        const contentWidth = (width - left - right) * scaleX
        const contentHeight = (height - top - bottom) * scaleY
        return {
          x: box.x + left * scaleX,
          y: box.y + top * scaleY,
          width: contentWidth,
          height: contentHeight,
          scaleX: contentWidth / view.innerWidth,
          scaleY: contentHeight / view.innerHeight
        }
      } catch {
        return null
      }
    },
    hit(x: number, y: number, cache?: FrameBoundsCache): Element | null {
      let scope: Document | ShadowRoot = root
      let previous: Element | null = null
      let hit: Element | null = null
      for (let depth = 0; depth < 64; depth++) {
        let target: Element | null
        try {
          target = scope.elementFromPoint(x, y)
        } catch {
          break
        }
        if (!target || target === previous) {
          break
        }
        const doc = this.ownerDocument(target)
        const frameBackground =
          doc && doc !== root && (target === doc.body || target === doc.documentElement)
        if (!frameBackground) {
          hit = target
        }
        previous = target
        const shadow = this.shadowRoot(target)
        if (shadow) {
          scope = shadow
          continue
        }
        if (frameBackground) {
          break
        }
        const child = this.childDocument(target)
        if (!child) {
          break
        }
        const bounds = this.frameBounds(target, child, cache)
        if (
          !bounds ||
          x < bounds.x ||
          y < bounds.y ||
          x >= bounds.x + bounds.width ||
          y >= bounds.y + bounds.height
        ) {
          break
        }
        x = (x - bounds.x) / bounds.scaleX
        y = (y - bounds.y) / bounds.scaleY
        scope = child
      }
      return hit
    },
    rect(
      target: Element,
      clip: 'visible' | 'edge' = 'visible',
      cache?: FrameBoundsCache,
      knownFrames?: readonly Element[] | null
    ): ViewportRect | null {
      const frames = knownFrames === undefined ? this.framesFor(target) : knownFrames
      if (!frames) {
        return null
      }
      const rect = target.getBoundingClientRect()
      if (frames.length === 0) {
        return rect
      }
      let { left, top, right, bottom } = rect
      for (const owner of frames) {
        const child = this.childDocument(owner)
        const bounds = child && this.frameBounds(owner, child, cache)
        if (!bounds) {
          return null
        }
        left = bounds.x + Math.min(bounds.width, Math.max(0, left * bounds.scaleX))
        right = bounds.x + Math.min(bounds.width, Math.max(0, right * bounds.scaleX))
        top = bounds.y + Math.min(bounds.height, Math.max(0, top * bounds.scaleY))
        bottom = bounds.y + Math.min(bounds.height, Math.max(0, bottom * bounds.scaleY))
        if (clip === 'visible' && (right <= left || bottom <= top)) {
          return null
        }
      }
      return {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
        left,
        top,
        right,
        bottom
      }
    },
    observe(target: Element, refresh: () => void): (() => void) | null {
      const frames = this.framesFor(target)
      if (!frames) {
        return null
      }
      const controller = new AbortController()
      const signal = controller.signal
      const scroll = { capture: true, signal }
      const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(refresh) : null
      for (const current of [target, ...frames]) {
        resize?.observe(current, { box: 'border-box' })
        const doc = this.ownerDocument(current)
        doc?.defaultView?.addEventListener('scroll', refresh, scroll)
        doc?.defaultView?.addEventListener('resize', refresh, { signal })
        if (doc?.documentElement && doc.documentElement !== current) {
          resize?.observe(doc.documentElement)
        }
        for (let ancestor: Element | null = current; ancestor; ancestor = this.parent(ancestor)) {
          const parent = this.parentNode(ancestor)
          if (this.isShadowRoot(parent)) {
            parent.addEventListener('scroll', refresh, scroll)
          }
        }
      }
      for (const owner of frames) {
        owner.addEventListener('load', refresh, { signal })
      }
      return () => {
        // Abort unregisters listeners without touching a WindowProxy that may now be cross-origin.
        controller.abort()
        resize?.disconnect()
      }
    }
  }
}

export const BROWSER_PICKER_FRAME_DOM_SCRIPT = `const pickerFrameDom = (${createBrowserPickerFrameDom.toString()})(document);\n`
