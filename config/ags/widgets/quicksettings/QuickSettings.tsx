import Astal from "gi://Astal?version=4.0"
import AstalBluetooth from "gi://AstalBluetooth?version=0.1"
import AstalBrightness from "gi://AstalBrightness?version=0.1"
import AstalNetwork from "gi://AstalNetwork?version=0.1"
import AstalNotifd from "gi://AstalNotifd?version=0.1"
import AstalWp from "gi://AstalWp?version=0.1"
import Gdk from "gi://Gdk?version=4.0"
import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import Gtk from "gi://Gtk?version=4.0"
import { execAsync } from "ags/process"
import { t } from "../../i18n/index.ts"
import { focusedWorkspace } from "../../services/niri.ts"
import { state } from "../../services/state.ts"
import {
  ANIMATION_PRESETS,
  BAR_POSITIONS,
  HARDWARE_PROFILES,
  STYLE_PRESETS,
  getStateClasses,
  type AnimationPreset,
  type BarPosition,
  type HardwareProfile,
  type StylePreset,
} from "../../services/state-schema.ts"
import {
  setAnimation,
  setBarAutohide,
  setBarPosition,
  setBarVisible,
  setHardwareProfile,
  setStyle,
  toggleGamingMode,
} from "../../services/theme.ts"

export interface PanelHandle {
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

function makeToggleTile(labelText: string, iconName: string, onClick: () => void): Gtk.Button {
  const row = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 8,
  })
  row.append(new Gtk.Image({ icon_name: iconName, pixel_size: 16 }))
  row.append(new Gtk.Label({ label: labelText, xalign: 0, hexpand: true }))
  const btn = new Gtk.Button({
    child: row,
    has_frame: false,
    can_focus: false,
    hexpand: true,
  })
  btn.add_css_class("ndots-qs-toggle")
  btn.connect("clicked", onClick)
  return btn
}

function makeChipRow<T extends string>(
  title: string,
  items: readonly T[],
  labelFor: (item: T) => string,
  onSelect: (item: T) => void,
): { box: Gtk.Box; buttons: Map<T, Gtk.Button> } {
  const box = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 6,
  })
  const header = new Gtk.Label({ label: title, xalign: 0 })
  header.add_css_class("ndots-qs-section-label")
  box.append(header)

  const row = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 6,
    homogeneous: true,
  })
  const buttons = new Map<T, Gtk.Button>()
  for (const item of items) {
    const btn = new Gtk.Button({
      label: labelFor(item),
      has_frame: false,
      can_focus: false,
    })
    btn.add_css_class("ndots-qs-chip")
    btn.connect("clicked", () => onSelect(item))
    buttons.set(item, btn)
    row.append(btn)
  }
  box.append(row)
  return { box, buttons }
}

function setActiveChip<T extends string>(buttons: Map<T, Gtk.Button>, active: T | null): void {
  for (const [key, btn] of buttons.entries()) {
    if (key === active) btn.add_css_class("active")
    else btn.remove_css_class("active")
  }
}

export function createQuickSettings(onBeforeOpen?: () => void): PanelHandle {
  const wp = AstalWp.get_default()
  const speaker = wp?.default_speaker
  const brightness = AstalBrightness.get_default()
  const network = AstalNetwork.get_default()
  const bluetooth = AstalBluetooth.get_default()
  const notifd = AstalNotifd.get_default()

  let appliedClasses: string[] = []
  let activeProfile: HardwareProfile | null = null
  const cleanups: Array<() => void> = []

  const window = new Astal.Window({
    namespace: "ndots-quicksettings",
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
  window.add_css_class("ndots-qs-window")

  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 12,
    halign: Gtk.Align.END,
    valign: Gtk.Align.START,
  })
  card.set_size_request(360, -1)
  card.add_css_class("ndots-qs-card")
  card.add_css_class("ndots-surface")

  const titleLabel = new Gtk.Label({ label: t("quicksettings.title"), xalign: 0 })
  titleLabel.add_css_class("ndots-qs-title")
  card.append(titleLabel)

  // ---------------------------------------------------------------------------
  // 2x2 Quick Toggle Grid
  // ---------------------------------------------------------------------------
  const grid = new Gtk.Grid({
    column_spacing: 8,
    row_spacing: 8,
    column_homogeneous: true,
  })

  const wifiBtn = makeToggleTile(t("quicksettings.network"), "network-wireless-symbolic", () => {
    if (network?.wifi) network.wifi.set_enabled(!network.wifi.enabled)
  })
  const btBtn = makeToggleTile(t("quicksettings.bluetooth"), "bluetooth-symbolic", () => {
    if (bluetooth?.adapter) bluetooth.toggle()
  })
  const dndBtn = makeToggleTile(t("quicksettings.dnd"), "notifications-disabled-symbolic", () => {
    notifd.set_dont_disturb(!notifd.get_dont_disturb())
  })
  const gameBtn = makeToggleTile(t("quicksettings.gamemode"), "input-gaming-symbolic", () => {
    toggleGamingMode().catch((err) => console.error("quicksettings: gamemode:", err))
  })

  grid.attach(wifiBtn, 0, 0, 1, 1)
  grid.attach(btBtn, 1, 0, 1, 1)
  grid.attach(dndBtn, 0, 1, 1, 1)
  grid.attach(gameBtn, 1, 1, 1, 1)
  card.append(grid)

  // ---------------------------------------------------------------------------
  // Audio & Brightness Sliders
  // ---------------------------------------------------------------------------
  if (speaker) {
    const audioRow = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 8 })
    const muteBtn = new Gtk.Button({
      icon_name: "audio-volume-high-symbolic",
      has_frame: false,
      can_focus: false,
      tooltip_text: t("quicksettings.audio"),
    })
    muteBtn.add_css_class("ndots-bar-btn")
    muteBtn.connect("clicked", () => speaker.set_mute(!speaker.mute))

    const volScale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 0, 1, 0.02)
    volScale.set_hexpand(true)
    volScale.set_draw_value(false)
    volScale.add_css_class("ndots-qs-scale")

    let updatingVol = false
    const syncAudio = () => {
      updatingVol = true
      volScale.set_value(Math.min(Math.max(speaker.volume, 0), 1))
      muteBtn.set_icon_name(speaker.volume_icon || "audio-volume-muted-symbolic")
      updatingVol = false
    }
    syncAudio()
    volScale.connect("value-changed", () => {
      if (!updatingVol) speaker.set_volume(volScale.get_value())
    })
    const s1 = speaker.connect("notify::volume", syncAudio)
    const s2 = speaker.connect("notify::mute", syncAudio)
    cleanups.push(() => {
      speaker.disconnect(s1)
      speaker.disconnect(s2)
    })

    audioRow.append(muteBtn)
    audioRow.append(volScale)
    card.append(audioRow)
  }

  if (brightness?.screen) {
    const brRow = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 8 })
    const brIcon = new Gtk.Image({
      icon_name: "display-brightness-symbolic",
      pixel_size: 16,
      tooltip_text: t("quicksettings.brightness"),
    })
    const brScale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 0.05, 1, 0.02)
    brScale.set_hexpand(true)
    brScale.set_draw_value(false)
    brScale.add_css_class("ndots-qs-scale")

    let updatingBr = false
    const syncBr = () => {
      updatingBr = true
      brScale.set_value(Math.min(Math.max(brightness.screen.brightness, 0.05), 1))
      updatingBr = false
    }
    syncBr()
    brScale.connect("value-changed", () => {
      if (!updatingBr) brightness.screen.set_brightness(brScale.get_value())
    })
    const bSig = brightness.connect("brightness-changed", (_, dev) => {
      if (dev === brightness.screen) syncBr()
    })
    cleanups.push(() => brightness.disconnect(bSig))

    brRow.append(brIcon)
    brRow.append(brScale)
    card.append(brRow)
  }

  // ---------------------------------------------------------------------------
  // Live Presets & Bar Switchers
  // ---------------------------------------------------------------------------
  const styleLabels: Record<StylePreset, string> = {
    glass: t("quicksettings.style_glass"),
    flat: t("quicksettings.style_flat"),
    floating: t("quicksettings.style_floating"),
  }
  const styleRow = makeChipRow(
    t("quicksettings.style"),
    STYLE_PRESETS,
    (s) => styleLabels[s],
    (s) => {
      setStyle(s).catch((err) => console.error("quicksettings: setStyle:", err))
    },
  )
  card.append(styleRow.box)

  const animLabels: Record<AnimationPreset, string> = {
    snappy: t("quicksettings.anim_snappy"),
    smooth: t("quicksettings.anim_smooth"),
    minimal: t("quicksettings.anim_minimal"),
  }
  const animRow = makeChipRow(
    t("quicksettings.animation"),
    ANIMATION_PRESETS,
    (a) => animLabels[a],
    (a) => {
      setAnimation(a).catch((err) => console.error("quicksettings: setAnimation:", err))
    },
  )
  card.append(animRow.box)

  const posLabels: Record<BarPosition, string> = {
    top: t("quicksettings.pos_top"),
    left: t("quicksettings.pos_left"),
    bottom: t("quicksettings.pos_bottom"),
  }
  const posRow = makeChipRow(
    t("quicksettings.bar_position"),
    BAR_POSITIONS,
    (p) => posLabels[p],
    (p) => {
      setBarPosition(p).catch((err) => console.error("quicksettings: setBarPosition:", err))
    },
  )
  card.append(posRow.box)

  const profileLabels: Record<HardwareProfile, string> = {
    vmware: t("quicksettings.profile_vmware"),
    nvidia: t("quicksettings.profile_nvidia"),
    generic: t("quicksettings.profile_generic"),
  }
  const profileRow = makeChipRow(
    t("quicksettings.profile"),
    HARDWARE_PROFILES,
    (prof) => profileLabels[prof],
    (prof) => {
      setHardwareProfile(prof)
        .then(() => {
          activeProfile = prof
          setActiveChip(profileRow.buttons, activeProfile)
        })
        .catch((err) => console.error("quicksettings: setHardwareProfile:", err))
    },
  )
  card.append(profileRow.box)

  // Bar visibility / auto-hide toggles
  const barRow = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 8,
    homogeneous: true,
  })
  const showBarBtn = makeToggleTile(t("quicksettings.bar_visible"), "view-reveal-symbolic", () => {
    setBarVisible(!state.peek().bar.visible).catch((err) => console.error(err))
  })
  const autohideBtn = makeToggleTile(
    t("quicksettings.bar_autohide"),
    "view-conceal-symbolic",
    () => {
      setBarAutohide(!state.peek().bar.autohide).catch((err) => console.error(err))
    },
  )
  barRow.append(showBarBtn)
  barRow.append(autohideBtn)
  card.append(barRow)

  // Wallpaper picker (GTK4 FileDialog invoking scripts/set-wallpaper.sh relative to SRC)
  const wallpaperBtn = new Gtk.Button({
    label: t("quicksettings.wallpaper"),
    has_frame: false,
    can_focus: false,
  })
  wallpaperBtn.add_css_class("ndots-qs-chip")
  wallpaperBtn.connect("clicked", () => {
    const dialog = new Gtk.FileDialog({
      title: t("quicksettings.wallpaper"),
    })
    const filter = new Gtk.FileFilter()
    filter.add_mime_type("image/*")
    const filters = new Gio.ListStore({ item_type: Gtk.FileFilter.$gtype })
    filters.append(filter)
    dialog.set_filters(filters)

    hide()
    dialog.open(window, null, (_, res) => {
      try {
        const file = dialog.open_finish(res)
        const filePath = file?.get_path()
        if (!filePath) return
        const script = GLib.build_filenamev([SRC, "..", "..", "scripts", "set-wallpaper.sh"])
        execAsync([script, filePath]).catch((err) =>
          console.error("quicksettings: set-wallpaper failed:", err),
        )
      } catch {
        // User cancelled file dialog.
      }
    })
  })
  card.append(wallpaperBtn)

  // Click-outside scrim + card click absorber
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

  const syncUi = () => {
    const cur = state.peek()
    const nextClasses = getStateClasses(cur)
    for (const cls of appliedClasses) window.remove_css_class(cls)
    for (const cls of nextClasses) window.add_css_class(cls)
    appliedClasses = nextClasses

    setActiveChip(styleRow.buttons, cur.style)
    setActiveChip(animRow.buttons, cur.animation)
    setActiveChip(posRow.buttons, cur.bar.position)
    setActiveChip(profileRow.buttons, activeProfile)

    const wifiEnabled = Boolean(network?.wifi?.enabled)
    wifiBtn.set_sensitive(Boolean(network?.wifi))
    if (wifiEnabled) wifiBtn.add_css_class("active")
    else wifiBtn.remove_css_class("active")

    const btPowered = Boolean(bluetooth?.is_powered)
    btBtn.set_sensitive(Boolean(bluetooth?.adapter))
    if (btPowered) btBtn.add_css_class("active")
    else btBtn.remove_css_class("active")

    if (notifd.get_dont_disturb()) dndBtn.add_css_class("active")
    else dndBtn.remove_css_class("active")

    if (cur.gamemode) gameBtn.add_css_class("active")
    else gameBtn.remove_css_class("active")

    if (cur.bar.visible) showBarBtn.add_css_class("active")
    else showBarBtn.remove_css_class("active")

    if (cur.bar.autohide) autohideBtn.add_css_class("active")
    else autohideBtn.remove_css_class("active")
  }

  const hide = () => window.set_visible(false)
  const show = () => {
    onBeforeOpen?.()
    const monitor = resolveFocusedMonitor()
    if (monitor) window.set_gdkmonitor(monitor)
    syncUi()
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

  cleanups.push(state.subscribe(syncUi))
  const dndSig = notifd.connect("notify::dont-disturb", syncUi)
  cleanups.push(() => notifd.disconnect(dndSig))
  if (bluetooth) {
    const btSig1 = bluetooth.connect("notify::is-powered", syncUi)
    const btSig2 = bluetooth.connect("notify::adapter", syncUi)
    cleanups.push(() => {
      bluetooth.disconnect(btSig1)
      bluetooth.disconnect(btSig2)
    })
  }
  if (network?.wifi) {
    const wifiSig = network.wifi.connect("notify::enabled", syncUi)
    cleanups.push(() => network.wifi.disconnect(wifiSig))
  }

  syncUi()

  return {
    window,
    toggle,
    show,
    hide,
    destroy() {
      for (const fn of cleanups) fn()
      window.destroy()
    },
  }
}
