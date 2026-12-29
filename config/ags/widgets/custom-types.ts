import type { Accessor } from "gnim"
import type { NiriSnapshot } from "../services/niri-protocol.ts"
import type { NdotsState } from "../services/state-schema.ts"

export type BarSlot = "start" | "center" | "end"
export type BarOrientation = "horizontal" | "vertical"

export interface WidgetContext {
  readonly niri: Accessor<NiriSnapshot>
  readonly state: Accessor<NdotsState>
  readonly orientation: BarOrientation
  readonly t: (key: string, params?: Record<string, string | number>) => string
}

export interface CustomWidgetDef {
  id: string
  label: string
  slot: BarSlot
  orientations?: BarOrientation[]
  render: (ctx: WidgetContext) => unknown
}
