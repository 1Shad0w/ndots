import Astal from "gi://Astal?version=4.0"
import AstalNotifd from "gi://AstalNotifd?version=0.1"
import Gdk from "gi://Gdk?version=4.0"
import Gtk from "gi://Gtk?version=4.0"
import Pango from "gi://Pango?version=1.0"
import { t } from "../../i18n/index.ts"
import { focusedWorkspace } from "../../services/niri.ts"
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

function createHistoryRow(notif: AstalNotifd.Notification): Gtk.Widget {
  const row = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 4,
  })
  row.add_css_class("ndots-history-row")

  const header = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 8,
  })
  const appLabel = new Gtk.Label({
    label: notif.app_name?.trim() || t("notifications.title"),
    xalign: 0,
    hexpand: true,
    ellipsize: Pango.EllipsizeMode.END,
  })
  appLabel.add_css_class("ndots-notif-app")

  const closeBtn = new Gtk.Button({
    label: "×",
    tooltip_text: t("common.close"),
    has_frame: false,
    can_focus: false,
  })
  closeBtn.add_css_class("ndots-notif-close")
  closeBtn.connect("clicked", () => notif.dismiss())

  header.append(appLabel)
  header.append(closeBtn)
  row.append(header)

  const summary = new Gtk.Label({
    label: notif.summary || "",
    use_markup: false,
    xalign: 0,
    wrap: true,
    wrap_mode: Pango.WrapMode.WORD_CHAR,
  })
  summary.add_css_class("ndots-notif-summary")
  row.append(summary)

  if (notif.body && notif.body.trim().length > 0) {
    const body = new Gtk.Label({
      label: notif.body.trim(),
      use_markup: false,
      xalign: 0,
      wrap: true,
      wrap_mode: Pango.WrapMode.WORD_CHAR,
    })
    body.add_css_class("ndots-notif-body")
    row.append(body)
  }

  return row
}

export function createCalendar(onBeforeOpen?: () => void): PanelHandle {
  const notifd = AstalNotifd.get_default()
  let appliedClasses: string[] = []

  const window = new Astal.Window({
    namespace: "ndots-calendar",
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
  window.add_css_class("ndots-cal-window")

  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 12,
    halign: Gtk.Align.CENTER,
    valign: Gtk.Align.START,
  })
  card.set_size_request(380, -1)
  card.add_css_class("ndots-cal-card")
  card.add_css_class("ndots-surface")

  const calTitle = new Gtk.Label({ label: t("calendar.title"), xalign: 0 })
  calTitle.add_css_class("ndots-qs-title")
  card.append(calTitle)

  const calendar = new Gtk.Calendar()
  calendar.add_css_class("ndots-calendar-widget")
  card.append(calendar)

  // Notification History header
  const histHeader = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 8,
  })
  const histTitle = new Gtk.Label({
    label: t("notifications.title"),
    xalign: 0,
    hexpand: true,
  })
  histTitle.add_css_class("ndots-qs-section-label")

  const dndBtn = new Gtk.Button({
    label: t("quicksettings.dnd"),
    has_frame: false,
    can_focus: false,
  })
  dndBtn.add_css_class("ndots-qs-chip")
  dndBtn.connect("clicked", () => notifd.set_dont_disturb(!notifd.get_dont_disturb()))

  const clearBtn = new Gtk.Button({
    label: t("notifications.clear_all"),
    has_frame: false,
    can_focus: false,
  })
  clearBtn.add_css_class("ndots-qs-chip")
  clearBtn.connect("clicked", () => {
    for (const notif of [...notifd.get_notifications()]) {
      notif.dismiss()
    }
  })

  histHeader.append(histTitle)
  histHeader.append(dndBtn)
  histHeader.append(clearBtn)
  card.append(histHeader)

  const histList = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 6,
  })
  const emptyLabel = new Gtk.Label({
    label: t("notifications.empty"),
    halign: Gtk.Align.CENTER,
  })
  emptyLabel.add_css_class("ndots-launcher-empty")

  const histWrap = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL })
  histWrap.append(histList)
  histWrap.append(emptyLabel)

  const scroller = new Gtk.ScrolledWindow({
    child: histWrap,
    hscrollbar_policy: Gtk.PolicyType.NEVER,
    vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
    min_content_height: 80,
    max_content_height: 260,
    propagate_natural_height: true,
  })
  card.append(scroller)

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
  scrim.add_css_class("ndots-qs-scrim")

  const overlay = new Gtk.Overlay({ child: scrim })
  overlay.add_overlay(card)
  window.set_child(overlay)

  const applyClasses = () => {
    const next = getStateClasses(state.peek())
    for (const cls of appliedClasses) window.remove_css_class(cls)
    for (const cls of next) window.add_css_class(cls)
    appliedClasses = next
  }

  const refreshHistory = () => {
    let child = histList.get_first_child()
    while (child) {
      const next = child.get_next_sibling()
      histList.remove(child)
      child = next
    }
    const items = [...notifd.get_notifications()].reverse()
    emptyLabel.set_visible(items.length === 0)
    histList.set_visible(items.length > 0)
    clearBtn.set_sensitive(items.length > 0)
    for (const notif of items) {
      histList.append(createHistoryRow(notif))
    }

    if (notifd.get_dont_disturb()) dndBtn.add_css_class("active")
    else dndBtn.remove_css_class("active")
  }

  const hide = () => window.set_visible(false)
  const show = () => {
    onBeforeOpen?.()
    const monitor = resolveFocusedMonitor()
    if (monitor) window.set_gdkmonitor(monitor)
    applyClasses()
    refreshHistory()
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

  const sig1 = notifd.connect("notified", refreshHistory)
  const sig2 = notifd.connect("resolved", refreshHistory)
  const sig3 = notifd.connect("notify::dont-disturb", refreshHistory)
  const unsubState = state.subscribe(applyClasses)

  applyClasses()
  refreshHistory()

  return {
    window,
    toggle,
    show,
    hide,
    destroy() {
      notifd.disconnect(sig1)
      notifd.disconnect(sig2)
      notifd.disconnect(sig3)
      unsubState()
      window.destroy()
    },
  }
}
