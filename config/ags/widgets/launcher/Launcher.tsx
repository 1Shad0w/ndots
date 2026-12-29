import Astal from "gi://Astal?version=4.0"
import AstalApps from "gi://AstalApps?version=0.1"
import Gdk from "gi://Gdk?version=4.0"
import GLib from "gi://GLib?version=2.0"
import Gtk from "gi://Gtk?version=4.0"
import Pango from "gi://Pango?version=1.0"
import { t } from "../../i18n/index.ts"
import { focusedWorkspace } from "../../services/niri.ts"
import { state } from "../../services/state.ts"
import { getStateClasses } from "../../services/state-schema.ts"

const MAX_RESULTS = 12

export interface LauncherHandle {
  window: Astal.Window
  toggle(): boolean
  show(): void
  hide(): void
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

function createAppRow(
  appInfo: AstalApps.Application,
  onLaunch: () => void,
): Gtk.Button {
  const rowBox = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 12,
  })

  const icon = new Gtk.Image({
    icon_name: appInfo.icon_name || "application-x-executable",
    pixel_size: 28,
  })

  const textBox = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 2,
    hexpand: true,
    valign: Gtk.Align.CENTER,
  })

  const nameLabel = new Gtk.Label({
    label: appInfo.name || appInfo.executable,
    xalign: 0,
    ellipsize: Pango.EllipsizeMode.END,
  })
  nameLabel.add_css_class("ndots-launcher-name")
  textBox.append(nameLabel)

  if (appInfo.description && appInfo.description.trim().length > 0) {
    const descLabel = new Gtk.Label({
      label: appInfo.description.trim(),
      xalign: 0,
      ellipsize: Pango.EllipsizeMode.END,
    })
    descLabel.add_css_class("ndots-launcher-desc")
    textBox.append(descLabel)
  }

  rowBox.append(icon)
  rowBox.append(textBox)

  const btn = new Gtk.Button({
    child: rowBox,
    has_frame: false,
    can_focus: false,
  })
  btn.add_css_class("ndots-launcher-row")
  btn.connect("clicked", onLaunch)
  return btn
}

export function createLauncher(): LauncherHandle {
  const apps = new AstalApps.Apps()
  let matches: AstalApps.Application[] = []
  let rows: Gtk.Button[] = []
  let selectedIndex = 0
  let appliedClasses: string[] = []

  const window = new Astal.Window({
    namespace: "ndots-launcher",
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
  window.add_css_class("ndots-launcher-window")

  const titleLabel = new Gtk.Label({
    label: t("launcher.title"),
    xalign: 0,
  })
  titleLabel.add_css_class("ndots-launcher-title")

  const entry = new Gtk.SearchEntry({
    placeholder_text: t("launcher.placeholder"),
    hexpand: true,
  })
  entry.add_css_class("ndots-launcher-entry")

  const listBox = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 4,
  })
  listBox.add_css_class("ndots-launcher-list")

  const emptyLabel = new Gtk.Label({
    label: t("launcher.empty"),
    halign: Gtk.Align.CENTER,
    valign: Gtk.Align.CENTER,
    visible: false,
  })
  emptyLabel.add_css_class("ndots-launcher-empty")

  const resultsBox = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
  })
  resultsBox.append(listBox)
  resultsBox.append(emptyLabel)

  const scroller = new Gtk.ScrolledWindow({
    child: resultsBox,
    hscrollbar_policy: Gtk.PolicyType.NEVER,
    vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
    min_content_height: 120,
    max_content_height: 420,
    propagate_natural_height: true,
  })

  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 10,
    halign: Gtk.Align.CENTER,
    valign: Gtk.Align.CENTER,
  })
  card.set_size_request(480, -1)
  card.add_css_class("ndots-launcher-card")
  card.add_css_class("ndots-surface")
  card.append(titleLabel)
  card.append(entry)
  card.append(scroller)

  // Absorb clicks inside the card so the backdrop click gesture doesn't dismiss it.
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
  scrim.set_homogeneous(false)

  const overlay = new Gtk.Overlay({
    child: scrim,
  })
  overlay.add_overlay(card)
  window.set_child(overlay)

  const applyClasses = () => {
    const next = getStateClasses(state.peek())
    for (const cls of appliedClasses) window.remove_css_class(cls)
    for (const cls of next) window.add_css_class(cls)
    appliedClasses = next
  }

  const updateSelection = (nextIndex: number) => {
    if (rows.length === 0) {
      selectedIndex = 0
      return
    }
    const clamped = ((nextIndex % rows.length) + rows.length) % rows.length
    rows.forEach((btn, idx) => {
      if (idx === clamped) btn.add_css_class("selected")
      else btn.remove_css_class("selected")
    })
    selectedIndex = clamped

    const activeRow = rows[selectedIndex]
    const vadj = scroller.get_vadjustment()
    if (activeRow && vadj) {
      const alloc = activeRow.get_allocation()
      const viewTop = vadj.get_value()
      const viewBottom = viewTop + vadj.get_page_size()
      if (alloc.y < viewTop) {
        vadj.set_value(alloc.y)
      } else if (alloc.y + alloc.height > viewBottom) {
        vadj.set_value(alloc.y + alloc.height - vadj.get_page_size())
      }
    }
  }

  const hide = () => {
    window.set_visible(false)
  }

  const launchSelected = (index = selectedIndex) => {
    const target = matches[index]
    if (!target) return
    hide()
    target.launch()
  }

  const refreshResults = (query: string) => {
    let child = listBox.get_first_child()
    while (child) {
      const next = child.get_next_sibling()
      listBox.remove(child)
      child = next
    }
    rows = []

    const trimmed = query.trim()
    const rawList = trimmed.length > 0 ? apps.fuzzy_query(trimmed) : apps.list ?? []
    matches = rawList.slice(0, MAX_RESULTS)

    emptyLabel.set_visible(matches.length === 0)
    listBox.set_visible(matches.length > 0)

    matches.forEach((appInfo, idx) => {
      const row = createAppRow(appInfo, () => launchSelected(idx))
      rows.push(row)
      listBox.append(row)
    })

    updateSelection(0)
  }

  const show = () => {
    apps.reload()
    applyClasses()
    const monitor = resolveFocusedMonitor()
    if (monitor) {
      window.set_gdkmonitor(monitor)
    }
    entry.set_text("")
    refreshResults("")
    window.set_visible(true)
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      entry.grab_focus()
      return GLib.SOURCE_REMOVE
    })
  }

  const toggle = (): boolean => {
    if (window.get_visible()) {
      hide()
      return false
    }
    show()
    return true
  }

  // Backdrop click dismissal
  const scrimClick = new Gtk.GestureClick()
  scrimClick.connect("pressed", () => hide())
  scrim.add_controller(scrimClick)

  // Search filtering
  entry.connect("search-changed", () => {
    refreshResults(entry.get_text())
  })

  // Keyboard navigation (capture phase so arrows/Tab/Enter work reliably while SearchEntry is focused)
  const keyCtrl = new Gtk.EventControllerKey({
    propagation_phase: Gtk.PropagationPhase.CAPTURE,
  })
  keyCtrl.connect("key-pressed", (_, keyval, _keycode, modifier) => {
    const ctrl = (modifier & Gdk.ModifierType.CONTROL_MASK) !== 0
    if (keyval === Gdk.KEY_Escape) {
      hide()
      return true
    }
    if (keyval === Gdk.KEY_Down || keyval === Gdk.KEY_Tab || (ctrl && keyval === Gdk.KEY_n)) {
      updateSelection(selectedIndex + 1)
      return true
    }
    if (
      keyval === Gdk.KEY_Up ||
      keyval === Gdk.KEY_ISO_Left_Tab ||
      (ctrl && keyval === Gdk.KEY_p)
    ) {
      updateSelection(selectedIndex - 1)
      return true
    }
    if (keyval === Gdk.KEY_Return || keyval === Gdk.KEY_KP_Enter) {
      launchSelected(selectedIndex)
      return true
    }
    return false
  })
  window.add_controller(keyCtrl)

  applyClasses()
  const unsubscribeState = state.subscribe(applyClasses)

  return {
    window,
    toggle,
    show,
    hide,
    destroy() {
      unsubscribeState()
      window.destroy()
    },
  }
}
