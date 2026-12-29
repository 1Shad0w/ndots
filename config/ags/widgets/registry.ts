import Gtk from "gi://Gtk?version=4.0"
import { t } from "../i18n/index.ts"
import { customWidgets } from "./custom-manifest.ts"
import type {
  BarOrientation,
  BarSlot,
  CustomWidgetDef,
  WidgetContext,
} from "./custom-types.ts"

const VALID_SLOTS = new Set<BarSlot>(["start", "center", "end"])

function isValidWidgetDef(candidate: unknown): candidate is CustomWidgetDef {
  if (typeof candidate !== "object" || candidate === null) return false
  const def = candidate as Partial<CustomWidgetDef>
  return (
    typeof def.id === "string" &&
    def.id.trim().length > 0 &&
    typeof def.label === "string" &&
    def.label.trim().length > 0 &&
    typeof def.slot === "string" &&
    VALID_SLOTS.has(def.slot as BarSlot) &&
    typeof def.render === "function"
  )
}

function buildRegistry(defs: readonly unknown[]): CustomWidgetDef[] {
  const byId = new Map<string, CustomWidgetDef>()
  for (const raw of defs) {
    if (!isValidWidgetDef(raw)) {
      console.warn("registry: skipping invalid custom widget definition:", raw)
      continue
    }
    if (byId.has(raw.id)) {
      console.warn(`registry: duplicate custom widget id "${raw.id}" ignored (keeping first)`)
      continue
    }
    byId.set(raw.id, raw)
  }
  return Array.from(byId.values())
}

const registeredWidgets: readonly CustomWidgetDef[] = buildRegistry(customWidgets)

export function getRegisteredCustomWidgets(): readonly CustomWidgetDef[] {
  return registeredWidgets
}

export function getCustomWidgetsForSlot(
  slot: BarSlot,
  orientation: BarOrientation,
): CustomWidgetDef[] {
  return registeredWidgets.filter((def) => {
    if (def.slot !== slot) return false
    if (!def.orientations || def.orientations.length === 0) return true
    return def.orientations.includes(orientation)
  })
}

function createErrorBadge(def: CustomWidgetDef, error: unknown): Gtk.Widget {
  const message = error instanceof Error ? error.message : String(error)
  const badge = new Gtk.Label({
    label: `⚠ ${def.label}`,
    tooltip_text: `${t("errors.widget_error")}: ${message}`,
  })
  badge.add_css_class("ndots-widget-error")
  return badge
}

export function renderCustomWidgetSafe(
  def: CustomWidgetDef,
  ctx: WidgetContext,
): Gtk.Widget | null {
  if (def.orientations && def.orientations.length > 0 && !def.orientations.includes(ctx.orientation)) {
    return null
  }
  try {
    const rendered = def.render(ctx)
    if (rendered instanceof Gtk.Widget) {
      return rendered
    }
    throw new Error(`Widget "${def.id}" did not return a Gtk.Widget`)
  } catch (error) {
    console.error(`registry: custom widget "${def.id}" failed:`, error)
    return createErrorBadge(def, error)
  }
}
