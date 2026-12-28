import { z } from 'zod'
import { isPluginPanelTabKey } from '../../../../shared/plugins/plugin-tab-key'
import {
  DEFAULT_DOCK_LAYOUT,
  DOCK_DIMENSIONS,
  DOCK_SLOTS,
  RAIL_PAGES,
  dockHome,
  isDockTool,
  sizeValue,
  type DockDimension,
  type DockLayout,
  type DockToolId
} from './dock-layout'

const storedLayoutSchema = z.object({
  version: z.literal(1),
  moved: z.array(z.object({ id: z.unknown(), slot: z.enum(DOCK_SLOTS) })).catch([]),
  open: z.partialRecord(z.enum(DOCK_SLOTS), z.unknown()).catch({}),
  sizes: z.record(z.string(), z.unknown()).catch({}),
  hiddenTools: z.array(z.unknown()).catch(() => [...DEFAULT_DOCK_LAYOUT.hiddenTools]),
  hiddenPages: z.array(z.enum(RAIL_PAGES)).catch([]),
  visiblePluginPages: z
    .array(z.custom<`plugin:${string}`>((id) => typeof id === 'string' && isPluginPanelTabKey(id)))
    .catch([]),
  shortcuts: z.array(z.object({ id: z.unknown(), binding: z.string() })).catch([])
})

export function decodeDockLayout(raw: string): DockLayout | null {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  const decoded = storedLayoutSchema.safeParse(value)
  if (!decoded.success) {
    return null
  }
  const moved: DockLayout['moved'][number][] = []
  const seen = new Set<DockToolId>()
  for (const { id, slot } of decoded.data.moved) {
    if (isDockTool(id) && !seen.has(id)) {
      moved.push({ id, slot })
      seen.add(id)
    }
  }
  const layout: DockLayout = {
    ...DEFAULT_DOCK_LAYOUT,
    moved,
    hiddenTools: decoded.data.hiddenTools.filter(isDockTool),
    hiddenPages: decoded.data.hiddenPages,
    visiblePluginPages: decoded.data.visiblePluginPages,
    shortcuts: decoded.data.shortcuts.filter(
      (shortcut): shortcut is DockLayout['shortcuts'][number] => isDockTool(shortcut.id)
    ),
    open: { ...DEFAULT_DOCK_LAYOUT.open },
    sizes: { ...DEFAULT_DOCK_LAYOUT.sizes }
  }
  const { open, sizes } = decoded.data
  for (const slot of DOCK_SLOTS) {
    const id = open[slot]
    const fallback = layout.open[slot]
    if (id === 'avatar') {
      layout.open[slot] = null
    } else if (
      id === null ||
      (isDockTool(id) && dockHome(layout, id) === slot && !layout.hiddenTools.includes(id))
    ) {
      layout.open[slot] = id
    } else if (
      fallback &&
      (dockHome(layout, fallback) !== slot || layout.hiddenTools.includes(fallback))
    ) {
      layout.open[slot] = null
    }
  }
  const dimensions = Object.keys(DOCK_DIMENSIONS)
  for (const key of dimensions) {
    // SAFETY: Object.keys enumerates the literal's own DockDimension keys.
    const dimension = key as DockDimension
    layout.sizes[dimension] = sizeValue(dimension, sizes[key], layout.sizes[dimension])
  }
  return layout
}
