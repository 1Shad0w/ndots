import Astal from "gi://Astal?version=4.0"
import AstalBrightness from "gi://AstalBrightness?version=0.1"
import AstalWp from "gi://AstalWp?version=0.1"
import Gdk from "gi://Gdk?version=4.0"
import GLib from "gi://GLib?version=2.0"
import Gtk from "gi://Gtk?version=4.0"
import { t } from "../../i18n/index.ts"
import { focusedWorkspace } from "../../services/niri.ts"
import { state } from "../../services/state.ts"
import { getStateClasses } from "../../services/state-schema.ts"
import { registerGamingModeListener } from "../../services/theme.ts"

const OSD_TIMEOUT_MS = 1800

export interface OsdHandle {
  window: Astal.Window
  showToast(message: string, iconName: string, progress?: number): void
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

export function createOsd(): OsdHandle {
  const icon = new Gtk.Image({ pixel_size: 20 })
  const label = new Gtk.Label({ xalign: 0 })
  label.add_css_class("ndots-osd-label")

  const topRow = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 10,
  })
  topRow.append(icon)
  topRow.append(label)

  const progressBar = new Gtk.ProgressBar({
    hexpand: true,
    visible: false,
  })
  progressBar.add_css_class("ndots-osd-bar")

  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
  })
  card.set_size_request(240, -1)
  card.add_css_class("ndots-osd-card")
  card.add_css_class("ndots-surface")
  card.append(topRow)
  card.append(progressBar)

  const window = new Astal.Window({
    namespace: "ndots-osd",
    layer: Astal.Layer.OVERLAY,
    exclusivity: Astal.Exclusivity.IGNORE,
    anchor: Astal.WindowAnchor.BOTTOM,
    visible: false,
    child: card,
  })
  window.add_css_class("ndots-osd-window")

  let hideTimerId: number | null = null
  let appliedClasses: string[] = []
  const cleanups: Array<() => void> = []

  const applyClasses = () => {
    const next = getStateClasses(state.peek())
    for (const cls of appliedClasses) window.remove_css_class(cls)
    for (const cls of next) window.add_css_class(cls)
    appliedClasses = next
  }

  const cancelHideTimer = () => {
    if (hideTimerId !== null) {
      GLib.source_remove(hideTimerId)
      hideTimerId = null
    }
  }

  const showToast = (message: string, iconName: string, progress?: number) => {
    const monitor = resolveFocusedMonitor()
    if (monitor) {
      window.set_gdkmonitor(monitor)
    }
    icon.set_from_icon_name(iconName)
    label.set_label(message)
    if (typeof progress === "number" && Number.isFinite(progress)) {
      progressBar.set_fraction(Math.min(Math.max(progress, 0), 1))
      progressBar.set_visible(true)
    } else {
      progressBar.set_visible(false)
    }
    window.set_visible(true)
    cancelHideTimer()
    hideTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, OSD_TIMEOUT_MS, () => {
      hideTimerId = null
      window.set_visible(false)
      return GLib.SOURCE_REMOVE
    })
  }

  // Volume OSD (skip initial values so login never flashes an OSD)
  const wp = AstalWp.get_default()
  const speaker = wp?.default_speaker
  if (speaker) {
    let lastVol = speaker.volume
    let lastMute = speaker.mute
    const onVolume = () => {
      if (Math.abs(speaker.volume - lastVol) < 0.001) return
      lastVol = speaker.volume
      const pct = Math.round(speaker.volume * 100)
      showToast(
        speaker.mute ? t("osd.muted") : t("osd.volume", { value: pct }),
        speaker.volume_icon || "audio-volume-high-symbolic",
        speaker.mute ? 0 : Math.min(speaker.volume, 1),
      )
    }
    const onMute = () => {
      if (speaker.mute === lastMute) return
      lastMute = speaker.mute
      const pct = Math.round(speaker.volume * 100)
      showToast(
        speaker.mute ? t("osd.muted") : t("osd.volume", { value: pct }),
        speaker.volume_icon || "audio-volume-muted-symbolic",
        speaker.mute ? 0 : Math.min(speaker.volume, 1),
      )
    }
    const s1 = speaker.connect("notify::volume", onVolume)
    const s2 = speaker.connect("notify::mute", onMute)
    cleanups.push(() => {
      speaker.disconnect(s1)
      speaker.disconnect(s2)
    })
  }

  // Brightness OSD (safely skipped when no backlight exists, e.g. desktops/VMs)
  const brightness = AstalBrightness.get_default()
  if (brightness?.screen) {
    let lastBrightness = brightness.screen.brightness
    const sig = brightness.connect("brightness-changed", (_, device) => {
      if (device !== brightness.screen) return
      if (Math.abs(device.brightness - lastBrightness) < 0.001) return
      lastBrightness = device.brightness
      const pct = Math.round(device.brightness * 100)
      showToast(
        t("osd.brightness", { value: pct }),
        "display-brightness-symbolic",
        device.brightness,
      )
    })
    cleanups.push(() => brightness.disconnect(sig))
  }

  // Gaming Mode confirmation toast (visible even when DND mutes notifications)
  cleanups.push(
    registerGamingModeListener((enabled) => {
      showToast(
        t(enabled ? "osd.gamemode_on" : "osd.gamemode_off"),
        enabled ? "input-gaming-symbolic" : "preferences-desktop-symbolic",
      )
    }),
  )

  applyClasses()
  cleanups.push(state.subscribe(applyClasses))

  return {
    window,
    showToast,
    destroy() {
      cancelHideTimer()
      for (const cleanup of cleanups) cleanup()
      window.destroy()
    },
  }
}
