import AstalBattery from "gi://AstalBattery?version=0.1"
import AstalNetwork from "gi://AstalNetwork?version=0.1"
import AstalWp from "gi://AstalWp?version=0.1"
import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import Gtk from "gi://Gtk?version=4.0"
import { t } from "../../i18n/index.ts"
import type { BarOrientation } from "../custom-types.ts"

const decoder = new TextDecoder()

function readProcText(path: string): string | null {
  try {
    const [ok, bytes] = Gio.File.new_for_path(path).load_contents(null)
    return ok ? decoder.decode(bytes) : null
  } catch {
    return null
  }
}

export function HardwareSummary(orientation: BarOrientation): Gtk.Widget {
  const isVertical = orientation === "vertical"
  const label = new Gtk.Label({
    justify: Gtk.Justification.CENTER,
  })
  label.add_css_class("ndots-hardware-chip")
  label.add_css_class("ndots-mono")

  let prevTotal = 0
  let prevIdle = 0

  const sample = () => {
    let cpuPct = 0
    const stat = readProcText("/proc/stat")
    if (stat) {
      const firstLine = stat.split("\n")[0] ?? ""
      const nums = firstLine
        .trim()
        .split(/\s+/)
        .slice(1)
        .map((n) => Number.parseInt(n, 10))
        .filter(Number.isFinite)
      const idle = (nums[3] ?? 0) + (nums[4] ?? 0)
      const total = nums.reduce((acc, n) => acc + n, 0)
      const dt = total - prevTotal
      const di = idle - prevIdle
      if (prevTotal > 0 && dt > 0) {
        cpuPct = Math.round(((dt - di) / dt) * 100)
      }
      prevTotal = total
      prevIdle = idle
    }

    let ramPct = 0
    const mem = readProcText("/proc/meminfo")
    if (mem) {
      const totalMatch = /MemTotal:\s+(\d+)/.exec(mem)
      const availMatch = /MemAvailable:\s+(\d+)/.exec(mem)
      const memTotal = totalMatch ? Number.parseInt(totalMatch[1], 10) : 0
      const memAvail = availMatch ? Number.parseInt(availMatch[1], 10) : 0
      if (memTotal > 0) {
        ramPct = Math.round(((memTotal - memAvail) / memTotal) * 100)
      }
    }

    const cpuText = `${t("hardware.cpu")} ${cpuPct}%`
    const ramText = `${t("hardware.ram")} ${ramPct}%`
    label.set_label(isVertical ? `${cpuPct}\n${ramPct}` : `${cpuPct}% ${ramPct}%`)
    label.set_tooltip_text(`${cpuText} · ${ramText}`)
  }

  sample()
  const sourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, () => {
    sample()
    return GLib.SOURCE_CONTINUE
  })
  label.connect("destroy", () => {
    GLib.source_remove(sourceId)
  })

  return label
}

export function StatusIndicators(orientation: BarOrientation): Gtk.Widget {
  const isVertical = orientation === "vertical"
  const container = new Gtk.Box({
    orientation: isVertical ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL,
    spacing: 6,
  })
  container.add_css_class("ndots-indicators")

  const cleanups: Array<() => void> = []

  // Audio (WirePlumber)
  const wp = AstalWp.get_default()
  const speaker = wp?.default_speaker
  if (speaker) {
    const audioIcon = new Gtk.Image()
    const audioBtn = new Gtk.Button({
      child: audioIcon,
      can_focus: false,
    })
    audioBtn.add_css_class("ndots-bar-btn")

    const updateAudio = () => {
      audioIcon.set_from_icon_name(speaker.volume_icon || "audio-volume-muted-symbolic")
      if (speaker.mute) {
        audioBtn.set_tooltip_text(t("osd.muted"))
      } else {
        audioBtn.set_tooltip_text(t("osd.volume", { value: Math.round(speaker.volume * 100) }))
      }
    }
    updateAudio()
    audioBtn.connect("clicked", () => {
      speaker.set_mute(!speaker.mute)
    })
    const s1 = speaker.connect("notify::volume", updateAudio)
    const s2 = speaker.connect("notify::mute", updateAudio)
    const s3 = speaker.connect("notify::volume-icon", updateAudio)
    cleanups.push(() => {
      speaker.disconnect(s1)
      speaker.disconnect(s2)
      speaker.disconnect(s3)
    })
    container.append(audioBtn)
  }

  // Network
  const network = AstalNetwork.get_default()
  if (network) {
    const netIcon = new Gtk.Image()
    const netBox = new Gtk.Box()
    netBox.append(netIcon)
    netBox.add_css_class("ndots-indicator-item")

    const updateNetwork = () => {
      const primary = network.primary
      if (primary === AstalNetwork.Primary.WIFI && network.wifi) {
        netIcon.set_from_icon_name(network.wifi.icon_name || "network-wireless-symbolic")
        netBox.set_tooltip_text(network.wifi.ssid || t("quicksettings.network"))
      } else if (primary === AstalNetwork.Primary.WIRED && network.wired) {
        netIcon.set_from_icon_name(network.wired.icon_name || "network-wired-symbolic")
        netBox.set_tooltip_text(t("quicksettings.network"))
      } else {
        netIcon.set_from_icon_name("network-offline-symbolic")
        netBox.set_tooltip_text(t("quicksettings.network"))
      }
    }
    updateNetwork()
    const n1 = network.connect("notify::primary", updateNetwork)
    cleanups.push(() => network.disconnect(n1))
    container.append(netBox)
  }

  // Battery (auto-hidden on desktops without a battery)
  const battery = AstalBattery.get_default()
  if (battery) {
    const batIcon = new Gtk.Image()
    const batLabel = new Gtk.Label({ visible: !isVertical })
    const batBox = new Gtk.Box({
      orientation: isVertical ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL,
      spacing: 4,
    })
    batBox.append(batIcon)
    batBox.append(batLabel)
    batBox.add_css_class("ndots-indicator-item")

    const updateBattery = () => {
      const present = battery.is_present
      batBox.set_visible(present)
      if (!present) return
      const pct = Math.round(battery.percentage * 100)
      batIcon.set_from_icon_name(battery.battery_icon_name || "battery-good-symbolic")
      batLabel.set_label(`${pct}%`)
      batBox.set_tooltip_text(`${pct}%`)
    }
    updateBattery()
    const b1 = battery.connect("notify::is-present", updateBattery)
    const b2 = battery.connect("notify::percentage", updateBattery)
    const b3 = battery.connect("notify::battery-icon-name", updateBattery)
    cleanups.push(() => {
      battery.disconnect(b1)
      battery.disconnect(b2)
      battery.disconnect(b3)
    })
    container.append(batBox)
  }

  container.connect("destroy", () => {
    for (const fn of cleanups) fn()
  })

  return container
}
