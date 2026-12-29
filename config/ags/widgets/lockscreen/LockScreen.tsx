import AstalAuth from "gi://AstalAuth?version=0.1"
import type Gdk from "gi://Gdk?version=4.0"
import GLib from "gi://GLib?version=2.0"
import Gtk from "gi://Gtk?version=4.0"
import Gtk4SessionLock from "gi://Gtk4SessionLock?version=1.0"
import { t } from "../../i18n/index.ts"
import { state } from "../../services/state.ts"
import { getStateClasses } from "../../services/state-schema.ts"

export interface LockScreenHandle {
  lock(): boolean
  isLocked(): boolean
  destroy(): void
}

export function createLockScreen(): LockScreenHandle {
  const lockInstance = Gtk4SessionLock.Instance.new()
  let assignedCount = 0
  let clockTimerId: number | null = null
  const clockLabels = new Set<Gtk.Label>()
  const dateLabels = new Set<Gtk.Label>()

  const stopClock = () => {
    if (clockTimerId !== null) {
      GLib.source_remove(clockTimerId)
      clockTimerId = null
    }
    clockLabels.clear()
    dateLabels.clear()
  }

  const updateClocks = () => {
    const now = GLib.DateTime.new_now_local()
    if (!now) return
    const timeStr = now.format("%H:%M") ?? ""
    const dateStr = now.format("%A, %B %d") ?? ""
    for (const lbl of clockLabels) lbl.set_label(timeStr)
    for (const lbl of dateLabels) lbl.set_label(dateStr)
  }

  const ensureClock = () => {
    updateClocks()
    if (clockTimerId !== null) return
    clockTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
      updateClocks()
      return GLib.SOURCE_CONTINUE
    })
  }

  const buildMonitorWindow = (monitor: Gdk.Monitor, showControls: boolean): Gtk.Window => {
    const win = new Gtk.Window()
    win.add_css_class("ndots-lock-window")
    for (const cls of getStateClasses(state.peek())) {
      win.add_css_class(cls)
    }

    const root = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 16,
      halign: Gtk.Align.CENTER,
      valign: Gtk.Align.CENTER,
      hexpand: true,
      vexpand: true,
    })
    root.add_css_class("ndots-lock-surface")

    const clockLabel = new Gtk.Label({ halign: Gtk.Align.CENTER })
    clockLabel.add_css_class("ndots-lock-clock")
    clockLabel.add_css_class("ndots-mono")
    clockLabels.add(clockLabel)

    const dateLabel = new Gtk.Label({ halign: Gtk.Align.CENTER })
    dateLabel.add_css_class("ndots-lock-date")
    dateLabels.add(dateLabel)

    root.append(clockLabel)
    root.append(dateLabel)

    if (showControls) {
      const card = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 12,
        halign: Gtk.Align.CENTER,
      })
      card.set_size_request(320, -1)
      card.add_css_class("ndots-lock-card")
      card.add_css_class("ndots-surface")

      const userLabel = new Gtk.Label({
        label: GLib.get_real_name() || GLib.get_user_name(),
        halign: Gtk.Align.CENTER,
      })
      userLabel.add_css_class("ndots-lock-user")

      const entry = new Gtk.PasswordEntry({
        placeholder_text: t("lockscreen.prompt"),
        show_peek_icon: true,
        hexpand: true,
      })
      entry.add_css_class("ndots-lock-entry")

      const statusLabel = new Gtk.Label({
        label: "",
        halign: Gtk.Align.CENTER,
      })
      statusLabel.add_css_class("ndots-lock-status")

      const unlockBtn = new Gtk.Button({
        label: t("lockscreen.unlock"),
        has_frame: false,
      })
      unlockBtn.add_css_class("ndots-qs-chip")
      unlockBtn.add_css_class("active")

      let authenticating = false
      const submit = () => {
        if (authenticating) return
        const secret = entry.get_text()
        entry.set_text("")
        if (secret.length === 0) return

        authenticating = true
        entry.set_sensitive(false)
        unlockBtn.set_sensitive(false)
        statusLabel.remove_css_class("ndots-error")
        statusLabel.set_label(t("lockscreen.authenticating"))

        AstalAuth.Pam.authenticate(secret, (_, res) => {
          authenticating = false
          try {
            const code = AstalAuth.Pam.authenticate_finish(res)
            if (code === 0) {
              statusLabel.set_label("")
              lockInstance.unlock()
              return
            }
          } catch {
            // Fall through to unified failure UI without exposing internals.
          }
          entry.set_sensitive(true)
          unlockBtn.set_sensitive(true)
          statusLabel.add_css_class("ndots-error")
          statusLabel.set_label(t("lockscreen.failed"))
          entry.grab_focus()
        })
      }

      entry.connect("activate", submit)
      unlockBtn.connect("clicked", submit)

      card.append(userLabel)
      card.append(entry)
      card.append(unlockBtn)
      card.append(statusLabel)
      root.append(card)

      GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        entry.grab_focus()
        return GLib.SOURCE_REMOVE
      })
    }

    const backdrop = new Gtk.Box({
      hexpand: true,
      vexpand: true,
      halign: Gtk.Align.FILL,
      valign: Gtk.Align.FILL,
    })
    backdrop.add_css_class("ndots-lock-backdrop")
    backdrop.append(root)

    win.set_child(backdrop)
    win.connect("destroy", () => {
      clockLabels.delete(clockLabel)
      dateLabels.delete(dateLabel)
    })

    // Ensure connector lookup doesn't fail silently in strict builds.
    void monitor.get_connector()
    return win
  }

  const sigMonitor = lockInstance.connect("monitor", (_, monitor) => {
    const isPrimary = assignedCount === 0
    assignedCount++
    const win = buildMonitorWindow(monitor, isPrimary)
    ensureClock()
    lockInstance.assign_window_to_monitor(win, monitor)
  })

  const sigUnlocked = lockInstance.connect("unlocked", () => {
    assignedCount = 0
    stopClock()
  })

  const sigFailed = lockInstance.connect("failed", () => {
    assignedCount = 0
    stopClock()
    console.error("lockscreen: compositor rejected ext-session-lock request")
  })

  const lock = (): boolean => {
    if (lockInstance.is_locked()) return true
    if (!Gtk4SessionLock.is_supported()) {
      console.error(`lockscreen: ${t("lockscreen.unsupported")}`)
      return false
    }
    assignedCount = 0
    return lockInstance.lock()
  }

  return {
    lock,
    isLocked: () => lockInstance.is_locked(),
    destroy() {
      stopClock()
      lockInstance.disconnect(sigMonitor)
      lockInstance.disconnect(sigUnlocked)
      lockInstance.disconnect(sigFailed)
    },
  }
}
