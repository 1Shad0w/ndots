import Astal from "gi://Astal?version=4.0"
import Gdk from "gi://Gdk?version=4.0"
import Gtk from "gi://Gtk?version=4.0"
import { execAsync } from "ags/process"
import { t } from "../../i18n/index.ts"
import { focusedWorkspace, quit as niriQuit } from "../../services/niri.ts"
import { state } from "../../services/state.ts"
import { getStateClasses } from "../../services/state-schema.ts"
import type { PanelHandle } from "../quicksettings/QuickSettings.tsx"

function resolveFocusedMonitor(): Gdk.Monitor | null {
  const display = Gdk.Display.get_default()
  if (!display) return null
  const model = display.get_monitors()
  const count = model.get_n_items()
  if (count === 0) return null

  const connector = focusedWorkspace.peek()?.output
  if (connector) {
    for (let i = 0; i < count; i++) {
      const mon = model.get_item(i) as Gdk.Monitor | null
      if (mon && mon.get_connector() === connector) return mon
    }
  }
  return model.get_item(0) as Gdk.Monitor | null
}

function makePowerAction(
  labelText: string,
  iconName: string,
  destructive: boolean,
  onClick: () => void,
): Gtk.Button {
  const box = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
    halign: Gtk.Align.CENTER,
    valign: Gtk.Align.CENTER,
  })
  box.append(new Gtk.Image({ icon_name: iconName, pixel_size: 28 }))
  box.append(new Gtk.Label({ label: labelText, halign: Gtk.Align.CENTER }))

  const btn = new Gtk.Button({
    child: box,
    has_frame: false,
    can_focus: false,
  })
  btn.set_size_request(112, 92)
  btn.add_css_class("ndots-power-action")
  if (destructive) btn.add_css_class("destructive")
  btn.connect("clicked", onClick)
  return btn
}

export function createPowerMenu(
  onLock: () => void,
  onBeforeOpen?: () => void,
): PanelHandle {
  let appliedClasses: string[] = []

  const window = new Astal.Window({
    namespace: "ndots-powermenu",
    layer: Astal.Layer.OVERLAY,
    keymode: Astal.Keymode.EXCLUSIVE,
    exclusivity: Astal.Exclusivity.IGNORE,
    anchor:
      Astal.WindowAnchor.TOP |
      Astal.WindowAnchor.BOTTOM |
      Astal.WindowAnchor.LEFT |
      Astal.WindowAnchor.RIGHT,
    visible: false,
  })
  window.add_css_class("ndots-power-window")

  const row = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 12,
    halign: Gtk.Align.CENTER,
    valign: Gtk.Align.CENTER,
  })

  const hide = () => window.set_visible(false)

  row.append(
    makePowerAction(t("powermenu.lock"), "system-lock-screen-symbolic", false, () => {
      hide()
      onLock()
    }),
  )
  row.append(
    makePowerAction(t("powermenu.logout"), "system-log-out-symbolic", false, () => {
      hide()
      niriQuit(true).catch((err) => console.error("powermenu: logout:", err))
    }),
  )
  row.append(
    makePowerAction(t("powermenu.suspend"), "weather-clear-night-symbolic", false, () => {
      hide()
      execAsync(["systemctl", "suspend"]).catch((err) => console.error("powermenu: suspend:", err))
    }),
  )
  row.append(
    makePowerAction(t("powermenu.reboot"), "system-reboot-symbolic", false, () => {
      hide()
      execAsync(["systemctl", "reboot"]).catch((err) => console.error("powermenu: reboot:", err))
    }),
  )
  row.append(
    makePowerAction(t("powermenu.shutdown"), "system-shutdown-symbolic", true, () => {
      hide()
      execAsync(["systemctl", "poweroff"]).catch((err) => console.error("powermenu: poweroff:", err))
    }),
  )

  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    halign: Gtk.Align.CENTER,
    valign: Gtk.Align.CENTER,
  })
  card.add_css_class("ndots-power-card")
  card.add_css_class("ndots-surface")
  card.append(row)

  const cardClick = new Gtk.GestureClick()
  cardClick.connect("pressed", (gesture) => {
    gesture.set_state(Gtk.EventSequenceState.CLAIMED)
  })
  card.add_controller(cardClick)

  const scrim = new Gtk.Box({
    hexpand: true,
    vexpand: true,
    halign: Gtk.Align.FILL,
    valign: Gtk.Align.FILL,
  })
  scrim.add_css_class("ndots-launcher-scrim")

  const overlay = new Gtk.Overlay({ child: scrim })
  overlay.add_overlay(card)
  window.set_child(overlay)

  const applyClasses = () => {
    const next = getStateClasses(state.peek())
    for (const cls of appliedClasses) window.remove_css_class(cls)
    for (const cls of next) window.add_css_class(cls)
    appliedClasses = next
  }

  const show = () => {
    onBeforeOpen?.()
    const monitor = resolveFocusedMonitor()
    if (monitor) window.set_gdkmonitor(monitor)
    applyClasses()
    window.set_visible(true)
  }

  const toggle = (): boolean => {
    if (window.get_visible()) {
      hide()
      return false
    }
    show()
    return true
  }

  const scrimClick = new Gtk.GestureClick()
  scrimClick.connect("pressed", () => hide())
  scrim.add_controller(scrimClick)

  const keyCtrl = new Gtk.EventControllerKey({
    propagation_phase: Gtk.PropagationPhase.CAPTURE,
  })
  keyCtrl.connect("key-pressed", (_, keyval) => {
    if (keyval === Gdk.KEY_Escape) {
      hide()
      return true
    }
    return false
  })
  window.add_controller(keyCtrl)

  const unsubState = state.subscribe(applyClasses)
  applyClasses()

  return {
    window,
    toggle,
    show,
    hide,
    destroy() {
      unsubState()
      window.destroy()
    },
  }
}
