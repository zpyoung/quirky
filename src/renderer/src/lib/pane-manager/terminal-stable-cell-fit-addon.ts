import { FitAddon, type ITerminalDimensions } from '@xterm/addon-fit'
import type { Terminal } from '@xterm/xterm'
import { terminalGridSizeForBox } from './terminal-grid-size-for-box'

type CellSizeSource = Pick<Terminal, 'dimensions' | 'element'>

// xterm rounds css.canvas to the nearest pixel; the epsilon absorbs float error.
const CSS_CANVAS_ROUNDING_SLACK = 0.5 + 1e-6

/**
 * The rendered cell size, independent of the current grid. xterm's css cell is
 * the rounded canvas width divided by cols, so it shifts with cols and a fit
 * from 75 cols proposes 51 where a fit from 52 keeps 52 in the same box.
 */
export function readTerminalStableCellSize(
  terminal: CellSizeSource
): { width: number; height: number } | null {
  const dimensions = terminal.dimensions
  if (!dimensions) {
    return null
  }
  const { device, css } = dimensions
  const dpr = terminal.element?.ownerDocument.defaultView?.devicePixelRatio || 1
  const width = device.cell.width / dpr
  const height = device.cell.height / dpr
  // css.canvas = round(device.canvas / rendererDpr); a wider gap means the renderer missed this DPR, so use its css.cell (#52911).
  const rendererDprCurrent =
    Math.abs(device.canvas.width / dpr - css.canvas.width) <= CSS_CANVAS_ROUNDING_SLACK &&
    Math.abs(device.canvas.height / dpr - css.canvas.height) <= CSS_CANVAS_ROUNDING_SLACK
  if (width > 0 && height > 0 && rendererDprCurrent) {
    return { width, height }
  }
  return css.cell.width > 0 && css.cell.height > 0
    ? { width: css.cell.width, height: css.cell.height }
    : null
}

/** FitAddon whose proposal (and so fit()) is a function of the box, not of the grid it fits from. */
export class StableCellFitAddon extends FitAddon {
  private stableCellTerminal: Terminal | null = null

  public override activate(terminal: Terminal): void {
    this.stableCellTerminal = terminal
    super.activate(terminal)
  }

  public override proposeDimensions(): ITerminalDimensions | undefined {
    const terminal = this.stableCellTerminal
    const parent = terminal?.element?.parentElement
    if (!terminal?.element || !parent) {
      return undefined
    }
    const cell = readTerminalStableCellSize(terminal)
    if (!cell) {
      return undefined
    }
    const view = terminal.element.ownerDocument.defaultView
    if (!view) {
      return super.proposeDimensions()
    }
    const parentStyle = view.getComputedStyle(parent)
    const style = view.getComputedStyle(terminal.element)
    return terminalGridSizeForBox(
      {
        width: Number.parseInt(parentStyle.getPropertyValue('width'), 10) || 0,
        height: Number.parseInt(parentStyle.getPropertyValue('height'), 10) || 0
      },
      {
        cell,
        padding: {
          top: Number.parseInt(style.getPropertyValue('padding-top'), 10) || 0,
          right: Number.parseInt(style.getPropertyValue('padding-right'), 10) || 0,
          bottom: Number.parseInt(style.getPropertyValue('padding-bottom'), 10) || 0,
          left: Number.parseInt(style.getPropertyValue('padding-left'), 10) || 0
        },
        scrollback: terminal.options.scrollback,
        scrollbar: terminal.options.scrollbar
      }
    )
  }
}
