import Astal from "gi://Astal?version=4.0"
import AstalNotifd from "gi://AstalNotifd?version=0.1"
import Gdk from "gi://Gdk?version=4.0"
import GLib from "gi://GLib?version=2.0"
import Gtk from "gi://Gtk?version=4.0"
import Pango from "gi://Pango?version=1.0"
import { t } from "../../i18n/index.ts"
import { focusedWorkspace } from "../../services/niri.ts"
import { getState, state } from "../../services/state.ts"
import { getStateClasses } from "../../services/state-schema.ts"
import { registerGamingModeListener } from "../../services/theme.ts"

const DEFAULT_TIMEOUT_MS = 5000
const MAX_VISIBLE_TOASTS = 4

export interface NotificationsHandle {
  window: Astal.Window
  destroy(): void
}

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

function createToastCard(notif: AstalNotifd.Notification, onCloseLocal: () => void): Gtk.Widget {
  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 6,
  })
  card.set_size_request(340, -1)
  card.add_css_class("ndots-notif-card")
  card.add_css_class("ndots-surface")

  if (notif.urgency === AstalNotifd.Urgency.CRITICAL) {
    card.add_css_class("critical")
  } else if (notif.urgency === AstalNotifd.Urgency.LOW) {
    card.add_css_class("low")
  } else {
    card.add_css_class("normal")
  }

  // Header row: icon + app name + close button
  const header = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 8,
  })
  if (notif.app_icon && notif.app_icon.trim().length > 0) {
    const icon = new Gtk.Image({
      icon_name: notif.app_icon.trim(),
      pixel_size: 16,
    })
    header.append(icon)
  }

  const appLabel = new Gtk.Label({
    label: notif.app_name?.trim() || t("notifications.title"),
    xalign: 0,
    hexpand: true,
    ellipsize: Pango.EllipsizeMode.END,
  })
  appLabel.add_css_class("ndots-notif-app")
  header.append(appLabel)

  const closeBtn = new Gtk.Button({
    label: "×",
    tooltip_text: t("common.close"),
    has_frame: false,
    can_focus: false,
  })
  closeBtn.add_css_class("ndots-notif-close")
  closeBtn.connect("clicked", () => {
    onCloseLocal()
    notif.dismiss()
  })
  header.append(closeBtn)
  card.append(header)

  // Summary (plain text — safe against malformed markup)
  const summary = new Gtk.Label({
    label: notif.summary || "",
    use_markup: false,
    xalign: 0,
    wrap: true,
    wrap_mode: Pango.WrapMode.WORD_CHAR,
  })
  summary.add_css_class("ndots-notif-summary")
  card.append(summary)

  if (notif.body && notif.body.trim().length > 0) {
    const body = new Gtk.Label({
      label: notif.body.trim(),
      use_markup: false,
      xalign: 0,
      wrap: true,
      wrap_mode: Pango.WrapMode.WORD_CHAR,
    })
    body.add_css_class("ndots-notif-body")
    card.append(body)
  }

  // Action buttons
  const actions = notif.actions ?? []
  if (actions.length > 0) {
    const actionsRow = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 6,
      halign: Gtk.Align.END,
    })
    for (const action of actions) {
      const btn = new Gtk.Button({
        label: action.label || action.id,
        has_frame: false,
        can_focus: false,
      })
      btn.add_css_class("ndots-notif-action")
      btn.connect("clicked", () => {
        onCloseLocal()
        notif.invoke(action.id)
      })
      actionsRow.append(btn)
    }
    card.append(actionsRow)
  }

  return card
}

export function createNotifications(): NotificationsHandle {
  const notifd = AstalNotifd.get_default()
  // Sync initial DND state with Gaming Mode on startup.
  notifd.set_dont_disturb(getState().gamemode)

  const listBox = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
  })
  listBox.add_css_class("ndots-notif-list")

  const window = new Astal.Window({
    namespace: "ndots-notifications",
    layer: Astal.Layer.OVERLAY,
    exclusivity: Astal.Exclusivity.IGNORE,
    anchor: Astal.WindowAnchor.TOP | Astal.WindowAnchor.RIGHT,
    visible: false,
    child: listBox,
  })
  window.add_css_class("ndots-notifications-window")

  const cards = new Map<number, Gtk.Widget>()
  const timers = new Map<number, number>()
  const order: number[] = []
  let appliedClasses: string[] = []

  const applyClasses = () => {
    const next = getStateClasses(state.peek())
    for (const cls of appliedClasses) window.remove_css_class(cls)
    for (const cls of next) window.add_css_class(cls)
    appliedClasses = next
  }

  const clearTimer = (id: number) => {
    const sourceId = timers.get(id)
    if (sourceId !== undefined) {
      GLib.source_remove(sourceId)
      timers.delete(id)
    }
  }

  const removeToast = (id: number) => {
    clearTimer(id)
    const widget = cards.get(id)
    if (widget) {
      listBox.remove(widget)
      cards.delete(id)
    }
    const idx = order.indexOf(id)
    if (idx >= 0) order.splice(idx, 1)
    window.set_visible(cards.size > 0)
  }

  const showToast = (id: number) => {
    if (notifd.get_dont_disturb()) return
    const notif = notifd.get_notification(id)
    if (!notif) return

    removeToast(id)

    while (order.length >= MAX_VISIBLE_TOASTS) {
      const oldestId = order[0]
      if (oldestId !== undefined) removeToast(oldestId)
    }

    const monitor = resolveFocusedMonitor()
    if (monitor) {
      window.set_gdkmonitor(monitor)
    }

    const card = createToastCard(notif, () => removeToast(id))
    cards.set(id, card)
    order.push(id)
    listBox.prepend(card)
    window.set_visible(true)

    const isCritical = notif.urgency === AstalNotifd.Urgency.CRITICAL
    const explicitTimeout = notif.expire_timeout
    const timeoutMs = explicitTimeout > 0 ? explicitTimeout : isCritical ? 0 : DEFAULT_TIMEOUT_MS
    if (timeoutMs > 0) {
      const sourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
        timers.delete(id)
        removeToast(id)
        return GLib.SOURCE_REMOVE
      })
      timers.set(id, sourceId)
    }
  }

  const sigNotified = notifd.connect("notified", (_, id) => showToast(id))
  const sigResolved = notifd.connect("resolved", (_, id) => removeToast(id))

  const unsubGamemode = registerGamingModeListener((enabled) => {
    notifd.set_dont_disturb(enabled)
    if (enabled) {
      for (const id of [...order]) removeToast(id)
    }
  })

  applyClasses()
  const unsubState = state.subscribe(applyClasses)

  return {
    window,
    destroy() {
      notifd.disconnect(sigNotified)
      notifd.disconnect(sigResolved)
      unsubGamemode()
      unsubState()
      for (const sourceId of timers.values()) GLib.source_remove(sourceId)
      timers.clear()
      window.destroy()
    },
  }
}
