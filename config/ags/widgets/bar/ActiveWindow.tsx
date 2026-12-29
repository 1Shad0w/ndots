import Gtk from "gi://Gtk?version=4.0"
import Pango from "gi://Pango?version=1.0"
import { t } from "../../i18n/index.ts"
import { focusedWindow } from "../../services/niri.ts"
import type { BarOrientation } from "../custom-types.ts"

export function ActiveWindow(orientation: BarOrientation): Gtk.Widget {
  const isVertical = orientation === "vertical"
  const label = new Gtk.Label({
    ellipsize: isVertical ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END,
    max_width_chars: isVertical ? 2 : 36,
    xalign: isVertical ? 0.5 : 0,
  })
  label.add_css_class("ndots-active-window")

  const update = () => {
    const win = focusedWindow.peek()
    const title = win?.title?.trim() || win?.app_id?.trim() || t("bar.no_window")
    if (isVertical) {
      const badge = (win?.app_id?.trim() || title).slice(0, 2).toUpperCase()
      label.set_label(badge)
      label.set_tooltip_text(title)
    } else {
      label.set_label(title)
      label.set_tooltip_text(win?.app_id ? `${title} (${win.app_id})` : title)
    }
  }

  update()
  const unsubscribe = focusedWindow.subscribe(update)
  label.connect("destroy", unsubscribe)

  return label
}
