import GLib from "gi://GLib?version=2.0"
import Gtk from "gi://Gtk?version=4.0"
import { t } from "../../i18n/index.ts"
import type { BarOrientation } from "../custom-types.ts"

export function Clock(
  orientation: BarOrientation,
  onClick: () => void,
): Gtk.Widget {
  const isVertical = orientation === "vertical"
  const label = new Gtk.Label({
    justify: Gtk.Justification.CENTER,
  })
  label.add_css_class("ndots-clock")
  label.add_css_class("ndots-mono")

  const btn = new Gtk.Button({
    child: label,
    tooltip_text: t("bar.clock_tooltip"),
    can_focus: false,
  })
  btn.add_css_class("ndots-bar-btn")
  btn.connect("clicked", onClick)

  const update = () => {
    const now = GLib.DateTime.new_now_local()
    if (!now) return
    label.set_label(now.format(isVertical ? "%H\n%M" : "%H:%M") ?? "")
    const full = now.format("%A, %Y-%m-%d %H:%M")
    if (full) btn.set_tooltip_text(`${full} — ${t("bar.clock_tooltip")}`)
  }

  update()
  const sourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
    update()
    return GLib.SOURCE_CONTINUE
  })
  btn.connect("destroy", () => {
    GLib.source_remove(sourceId)
  })

  return btn
}
