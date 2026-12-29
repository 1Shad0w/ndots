import Astal from "gi://Astal?version=4.0"
import type Gdk from "gi://Gdk?version=4.0"
import GLib from "gi://GLib?version=2.0"
import Gtk from "gi://Gtk?version=4.0"
import { t } from "../../i18n/index.ts"
import { niriState } from "../../services/niri.ts"
import { state } from "../../services/state.ts"
import { getStateClasses, type BarPosition } from "../../services/state-schema.ts"
import type { BarOrientation, BarSlot, WidgetContext } from "../custom-types.ts"
import { getCustomWidgetsForSlot, renderCustomWidgetSafe } from "../registry.ts"
import { ActiveWindow } from "./ActiveWindow.tsx"
import { Clock } from "./Clock.tsx"
import { HardwareSummary, StatusIndicators } from "./Indicators.tsx"
import { Mpris } from "./Mpris.tsx"
import { Systray } from "./Systray.tsx"
import { Workspaces } from "./Workspaces.tsx"

const AUTOHIDE_DELAY_MS = 350

function anchorForPosition(position: BarPosition): Astal.WindowAnchor {
  if (position === "bottom") {
    return Astal.WindowAnchor.BOTTOM | Astal.WindowAnchor.LEFT | Astal.WindowAnchor.RIGHT
  }
  if (position === "left") {
    return Astal.WindowAnchor.TOP | Astal.WindowAnchor.BOTTOM | Astal.WindowAnchor.LEFT
  }
  return Astal.WindowAnchor.TOP | Astal.WindowAnchor.LEFT | Astal.WindowAnchor.RIGHT
}

function orientationForPosition(position: BarPosition): BarOrientation {
  return position === "left" ? "vertical" : "horizontal"
}

function buildBuiltinModule(
  id: string,
  monitor: Gdk.Monitor,
  orientation: BarOrientation,
  dispatch: (action: string, args?: string[]) => void,
): Gtk.Widget | null {
  switch (id) {
    case "workspaces":
      return Workspaces(monitor, orientation)
    case "active_window":
      return ActiveWindow(orientation)
    case "clock":
      return Clock(orientation, () => dispatch("toggle-calendar"))
    case "mpris":
      return Mpris(orientation)
    case "hardware": {
      const box = new Gtk.Box({
        orientation:
          orientation === "vertical" ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL,
        spacing: 6,
      })
      const hwBtn = new Gtk.Button({
        child: HardwareSummary(orientation),
        has_frame: false,
        can_focus: false,
        tooltip_text: t("hardware.title"),
      })
      hwBtn.add_css_class("ndots-bar-btn")
      hwBtn.connect("clicked", () => dispatch("toggle-hardware"))
      box.append(hwBtn)
      box.append(StatusIndicators(orientation))
      return box
    }
    case "systray":
      return Systray(orientation)
    case "quicksettings_btn": {
      const btn = new Gtk.Button({
        icon_name: "emblem-system-symbolic",
        tooltip_text: t("bar.quicksettings_tooltip"),
        can_focus: false,
      })
      btn.add_css_class("ndots-bar-btn")
      btn.connect("clicked", () => dispatch("toggle-quicksettings"))
      return btn
    }
    case "power_btn": {
      const btn = new Gtk.Button({
        icon_name: "system-shutdown-symbolic",
        tooltip_text: t("bar.power_tooltip"),
        can_focus: false,
      })
      btn.add_css_class("ndots-bar-btn")
      btn.add_css_class("ndots-power-btn")
      btn.connect("clicked", () => dispatch("toggle-powermenu"))
      return btn
    }
    default:
      return null
  }
}

function buildSlotBox(
  slot: BarSlot,
  moduleIds: string[],
  monitor: Gdk.Monitor,
  orientation: BarOrientation,
  dispatch: (action: string, args?: string[]) => void,
): Gtk.Box {
  const isVertical = orientation === "vertical"
  const box = new Gtk.Box({
    orientation: isVertical ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL,
    spacing: 8,
    halign:
      isVertical
        ? Gtk.Align.CENTER
        : slot === "start"
          ? Gtk.Align.START
          : slot === "end"
            ? Gtk.Align.END
            : Gtk.Align.CENTER,
    valign:
      !isVertical
        ? Gtk.Align.CENTER
        : slot === "start"
          ? Gtk.Align.START
          : slot === "end"
            ? Gtk.Align.END
            : Gtk.Align.CENTER,
  })
  box.add_css_class("ndots-bar-slot")
  box.add_css_class(`ndots-bar-${slot}`)
  box.add_css_class("ndots-pill")

  for (const id of moduleIds) {
    const widget = buildBuiltinModule(id, monitor, orientation, dispatch)
    if (widget) box.append(widget)
  }

  const ctx: WidgetContext = {
    niri: niriState,
    state,
    orientation,
    t,
  }
  for (const def of getCustomWidgetsForSlot(slot, orientation)) {
    const rendered = renderCustomWidgetSafe(def, ctx)
    if (rendered) box.append(rendered)
  }

  return box
}

export interface BarHandle {
  window: Astal.Window
  sensor: Astal.Window
  destroy(): void
}

export function createBarForMonitor(
  monitor: Gdk.Monitor,
  dispatch: (action: string, args?: string[]) => void,
): BarHandle {
  let hoveredBar = false
  let hoveredSensor = false
  let autohideRevealed = false
  let hideTimerId: number | null = null
  let appliedClasses: string[] = []
  let builtOrientation: BarOrientation | null = null
  let builtModulesKey = ""

  const barWindow = new Astal.Window({
    namespace: "ndots-bar",
    gdkmonitor: monitor,
    layer: Astal.Layer.TOP,
    exclusivity: Astal.Exclusivity.EXCLUSIVE,
    anchor: anchorForPosition(state.peek().bar.position),
    visible: state.peek().bar.visible,
  })
  barWindow.add_css_class("ndots-bar-window")

  const sensorBox = new Gtk.Box()
  sensorBox.set_size_request(2, 2)
  sensorBox.add_css_class("ndots-bar-sensor")

  const sensorWindow = new Astal.Window({
    namespace: "ndots-bar-sensor",
    gdkmonitor: monitor,
    layer: Astal.Layer.TOP,
    exclusivity: Astal.Exclusivity.IGNORE,
    anchor: anchorForPosition(state.peek().bar.position),
    visible: false,
    child: sensorBox,
  })
  sensorWindow.add_css_class("ndots-bar-sensor-window")

  const cancelHideTimer = () => {
    if (hideTimerId !== null) {
      GLib.source_remove(hideTimerId)
      hideTimerId = null
    }
  }

  const syncVisibility = () => {
    const cur = state.peek()
    const canShow = cur.bar.visible
    const autohide = cur.bar.autohide
    barWindow.set_exclusivity(
      autohide ? Astal.Exclusivity.NORMAL : Astal.Exclusivity.EXCLUSIVE,
    )
    sensorWindow.set_visible(canShow && autohide)
    barWindow.set_visible(canShow && (!autohide || autohideRevealed))
  }

  const scheduleHide = () => {
    cancelHideTimer()
    if (!state.peek().bar.autohide) return
    hideTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, AUTOHIDE_DELAY_MS, () => {
      hideTimerId = null
      if (!hoveredBar && !hoveredSensor) {
        autohideRevealed = false
        syncVisibility()
      }
      return GLib.SOURCE_REMOVE
    })
  }

  const onEnterBar = () => {
    hoveredBar = true
    cancelHideTimer()
    if (!autohideRevealed) {
      autohideRevealed = true
      syncVisibility()
    }
  }
  const onLeaveBar = () => {
    hoveredBar = false
    scheduleHide()
  }
  const barMotion = new Gtk.EventControllerMotion()
  barMotion.connect("enter", onEnterBar)
  barMotion.connect("leave", onLeaveBar)
  barWindow.add_controller(barMotion)

  const sensorMotion = new Gtk.EventControllerMotion()
  sensorMotion.connect("enter", () => {
    hoveredSensor = true
    cancelHideTimer()
    autohideRevealed = true
    syncVisibility()
  })
  sensorMotion.connect("leave", () => {
    hoveredSensor = false
    scheduleHide()
  })
  sensorBox.add_controller(sensorMotion)

  const applyClasses = (nextClasses: string[]) => {
    for (const cls of appliedClasses) {
      barWindow.remove_css_class(cls)
    }
    for (const cls of nextClasses) {
      barWindow.add_css_class(cls)
    }
    appliedClasses = nextClasses
  }

  const rebuildContent = () => {
    const cur = state.peek()
    const orientation = orientationForPosition(cur.bar.position)
    const modulesKey = JSON.stringify(cur.bar.modules)

    applyClasses(getStateClasses(cur))
    barWindow.set_anchor(anchorForPosition(cur.bar.position))
    sensorWindow.set_anchor(anchorForPosition(cur.bar.position))

    if (builtOrientation !== orientation || builtModulesKey !== modulesKey) {
      builtOrientation = orientation
      builtModulesKey = modulesKey

      const centerBox = new Gtk.CenterBox({
        orientation:
          orientation === "vertical" ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL,
      })
      centerBox.add_css_class("ndots-bar-container")
      centerBox.add_css_class("ndots-surface")
      if (orientation === "vertical") {
        centerBox.set_size_request(44, -1)
      } else {
        centerBox.set_size_request(-1, 36)
      }

      centerBox.set_start_widget(
        buildSlotBox("start", cur.bar.modules.start, monitor, orientation, dispatch),
      )
      centerBox.set_center_widget(
        buildSlotBox("center", cur.bar.modules.center, monitor, orientation, dispatch),
      )
      centerBox.set_end_widget(
        buildSlotBox("end", cur.bar.modules.end, monitor, orientation, dispatch),
      )

      barWindow.set_child(centerBox)
    }

    syncVisibility()
  }

  rebuildContent()
  const unsubscribe = state.subscribe(rebuildContent)

  return {
    window: barWindow,
    sensor: sensorWindow,
    destroy() {
      cancelHideTimer()
      unsubscribe()
      barWindow.destroy()
      sensorWindow.destroy()
    },
  }
}
