import Astal from "gi://Astal?version=4.0"
import Gdk from "gi://Gdk?version=4.0"
import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import Gtk from "gi://Gtk?version=4.0"
import { execAsync } from "ags/process"
import { t } from "../../i18n/index.ts"
import { focusedWorkspace } from "../../services/niri.ts"
import { state } from "../../services/state.ts"
import { getStateClasses } from "../../services/state-schema.ts"
import type { PanelHandle } from "../quicksettings/QuickSettings.tsx"

const POLL_INTERVAL_MS = 2000
const decoder = new TextDecoder()

interface MetricRow {
  box: Gtk.Box
  valueLabel: Gtk.Label
  bar: Gtk.ProgressBar
}

function readFileAsyncText(path: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const file = Gio.File.new_for_path(path)
      file.load_contents_async(null, (_, res) => {
        try {
          const [ok, bytes] = file.load_contents_finish(res)
          resolve(ok ? decoder.decode(bytes) : null)
        } catch {
          resolve(null)
        }
      })
    } catch {
      resolve(null)
    }
  })
}

function makeMetricRow(title: string): MetricRow {
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4 })
  const top = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 8 })
  const nameLabel = new Gtk.Label({ label: title, xalign: 0, hexpand: true })
  nameLabel.add_css_class("ndots-qs-section-label")
  const valueLabel = new Gtk.Label({ label: "—", xalign: 1 })
  valueLabel.add_css_class("ndots-mono")
  top.append(nameLabel)
  top.append(valueLabel)

  const bar = new Gtk.ProgressBar({ hexpand: true })
  bar.add_css_class("ndots-hw-bar")

  box.append(top)
  box.append(bar)
  return { box, valueLabel, bar }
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

function findDrmCards(): string[] {
  const base = "/sys/class/drm"
  if (!GLib.file_test(base, GLib.FileTest.IS_DIR)) return []
  const cards: string[] = []
  try {
    const dir = Gio.File.new_for_path(base)
    const enumerator = dir.enumerate_children("standard::name", Gio.FileQueryInfoFlags.NONE, null)
    let info: Gio.FileInfo | null
    while ((info = enumerator.next_file(null)) !== null) {
      const name = info.get_name()
      if (/^card\d+$/.test(name)) {
        cards.push(GLib.build_filenamev([base, name, "device"]))
      }
    }
  } catch {
    return []
  }
  return cards.sort()
}

interface GpuSample {
  utilPct: number | null
  vramUsedMiB: number | null
  vramTotalMiB: number | null
}

async function sampleGpu(): Promise<GpuSample> {
  // Prefer nvidia-smi on NVIDIA systems.
  if (GLib.find_program_in_path("nvidia-smi")) {
    try {
      const out = await execAsync([
        "nvidia-smi",
        "--query-gpu=utilization.gpu,memory.used,memory.total",
        "--format=csv,noheader,nounits",
      ])
      const firstLine = out.split("\n")[0]?.trim() ?? ""
      const [utilStr, usedStr, totalStr] = firstLine.split(",").map((s) => s.trim())
      const util = Number.parseFloat(utilStr ?? "")
      const used = Number.parseFloat(usedStr ?? "")
      const total = Number.parseFloat(totalStr ?? "")
      if (Number.isFinite(util) && Number.isFinite(used) && Number.isFinite(total)) {
        return { utilPct: util, vramUsedMiB: used, vramTotalMiB: total }
      }
    } catch {
      // Fall through to DRM sysfs fallback.
    }
  }

  // DRM sysfs fallback (AMD / compatible drivers).
  for (const deviceDir of findDrmCards()) {
    const busyText = await readFileAsyncText(GLib.build_filenamev([deviceDir, "gpu_busy_percent"]))
    const usedText = await readFileAsyncText(GLib.build_filenamev([deviceDir, "mem_info_vram_used"]))
    const totalText = await readFileAsyncText(GLib.build_filenamev([deviceDir, "mem_info_vram_total"]))
    const busy = busyText ? Number.parseFloat(busyText.trim()) : NaN
    const usedBytes = usedText ? Number.parseFloat(usedText.trim()) : NaN
    const totalBytes = totalText ? Number.parseFloat(totalText.trim()) : NaN
    if (Number.isFinite(busy) || (Number.isFinite(usedBytes) && Number.isFinite(totalBytes))) {
      return {
        utilPct: Number.isFinite(busy) ? busy : null,
        vramUsedMiB: Number.isFinite(usedBytes) ? usedBytes / (1024 * 1024) : null,
        vramTotalMiB: Number.isFinite(totalBytes) ? totalBytes / (1024 * 1024) : null,
      }
    }
  }

  return { utilPct: null, vramUsedMiB: null, vramTotalMiB: null }
}

export function createHardwareMonitor(onBeforeOpen?: () => void): PanelHandle {
  let appliedClasses: string[] = []
  let pollTimerId: number | null = null
  let sampling = false
  let prevTotal = 0
  let prevIdle = 0

  const window = new Astal.Window({
    namespace: "ndots-hardware",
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
  window.add_css_class("ndots-hw-window")

  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 12,
    halign: Gtk.Align.END,
    valign: Gtk.Align.START,
  })
  card.set_size_request(320, -1)
  card.add_css_class("ndots-hw-card")
  card.add_css_class("ndots-surface")

  const titleLabel = new Gtk.Label({ label: t("hardware.title"), xalign: 0 })
  titleLabel.add_css_class("ndots-qs-title")
  card.append(titleLabel)

  const cpuRow = makeMetricRow(t("hardware.cpu"))
  const ramRow = makeMetricRow(t("hardware.ram"))
  const gpuRow = makeMetricRow(t("hardware.gpu"))
  const vramRow = makeMetricRow(t("hardware.vram"))
  card.append(cpuRow.box)
  card.append(ramRow.box)
  card.append(gpuRow.box)
  card.append(vramRow.box)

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

  const refresh = async () => {
    if (sampling) return
    sampling = true
    try {
      const [statText, memText, gpu] = await Promise.all([
        readFileAsyncText("/proc/stat"),
        readFileAsyncText("/proc/meminfo"),
        sampleGpu(),
      ])

      if (statText) {
        const line = statText.split("\n")[0] ?? ""
        const nums = line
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
          const cpuPct = Math.round(((dt - di) / dt) * 100)
          cpuRow.valueLabel.set_label(`${cpuPct}%`)
          cpuRow.bar.set_fraction(Math.min(Math.max(cpuPct / 100, 0), 1))
        }
        prevTotal = total
        prevIdle = idle
      }

      if (memText) {
        const totalMatch = /MemTotal:\s+(\d+)/.exec(memText)
        const availMatch = /MemAvailable:\s+(\d+)/.exec(memText)
        const totalKiB = totalMatch ? Number.parseInt(totalMatch[1], 10) : 0
        const availKiB = availMatch ? Number.parseInt(availMatch[1], 10) : 0
        if (totalKiB > 0) {
          const usedKiB = totalKiB - availKiB
          const frac = Math.min(Math.max(usedKiB / totalKiB, 0), 1)
          const usedGiB = (usedKiB / (1024 * 1024)).toFixed(1)
          const totalGiB = (totalKiB / (1024 * 1024)).toFixed(1)
          ramRow.valueLabel.set_label(`${usedGiB} / ${totalGiB} GiB`)
          ramRow.bar.set_fraction(frac)
        }
      }

      if (gpu.utilPct !== null) {
        gpuRow.valueLabel.set_label(`${Math.round(gpu.utilPct)}%`)
        gpuRow.bar.set_fraction(Math.min(Math.max(gpu.utilPct / 100, 0), 1))
      } else {
        gpuRow.valueLabel.set_label(t("hardware.unavailable"))
        gpuRow.bar.set_fraction(0)
      }

      if (gpu.vramUsedMiB !== null && gpu.vramTotalMiB !== null && gpu.vramTotalMiB > 0) {
        const usedGiB = (gpu.vramUsedMiB / 1024).toFixed(1)
        const totalGiB = (gpu.vramTotalMiB / 1024).toFixed(1)
        vramRow.valueLabel.set_label(`${usedGiB} / ${totalGiB} GiB`)
        vramRow.bar.set_fraction(Math.min(Math.max(gpu.vramUsedMiB / gpu.vramTotalMiB, 0), 1))
      } else {
        vramRow.valueLabel.set_label(t("hardware.unavailable"))
        vramRow.bar.set_fraction(0)
      }
    } finally {
      sampling = false
    }
  }

  const stopPolling = () => {
    if (pollTimerId !== null) {
      GLib.source_remove(pollTimerId)
      pollTimerId = null
    }
  }

  const hide = () => {
    stopPolling()
    window.set_visible(false)
  }

  const show = () => {
    onBeforeOpen?.()
    const monitor = resolveFocusedMonitor()
    if (monitor) window.set_gdkmonitor(monitor)
    applyClasses()
    window.set_visible(true)
    refresh().catch((err) => console.error("hardware: refresh:", err))
    stopPolling()
    pollTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL_MS, () => {
      refresh().catch((err) => console.error("hardware: refresh:", err))
      return GLib.SOURCE_CONTINUE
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
      stopPolling()
      unsubState()
      window.destroy()
    },
  }
}
