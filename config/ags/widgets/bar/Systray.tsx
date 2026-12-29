import AstalTray from "gi://AstalTray?version=0.1"
import Gtk from "gi://Gtk?version=4.0"
import type { BarOrientation } from "../custom-types.ts"

export function Systray(orientation: BarOrientation): Gtk.Widget {
  const tray = AstalTray.get_default()
  const box = new Gtk.Box({
    orientation:
      orientation === "vertical" ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL,
    spacing: 4,
  })
  box.add_css_class("ndots-systray")

  const itemCleanups: Array<() => void> = []

  const rebuild = () => {
    for (const cleanup of itemCleanups.splice(0)) cleanup()
    let child = box.get_first_child()
    while (child) {
      const next = child.get_next_sibling()
      box.remove(child)
      child = next
    }

    const items = tray.items
    box.set_visible(items.length > 0)

    for (const item of items) {
      const image = new Gtk.Image()
      if (item.gicon) {
        image.set_from_gicon(item.gicon)
      } else if (item.icon_name) {
        image.set_from_icon_name(item.icon_name)
      }

      const menuBtn = new Gtk.MenuButton({
        child: image,
        has_frame: false,
        can_focus: false,
      })
      menuBtn.add_css_class("ndots-bar-btn")
      menuBtn.add_css_class("ndots-tray-item")
      if (item.tooltip_markup) {
        menuBtn.set_tooltip_markup(item.tooltip_markup)
      }

      const syncMenu = () => {
        if (item.menu_model) {
          const popover = Gtk.PopoverMenu.new_from_model(item.menu_model)
          if (item.action_group) {
            popover.insert_action_group("dbusmenu", item.action_group)
          }
          menuBtn.set_popover(popover)
        }
      }
      syncMenu()

      const sIcon = item.connect("notify::gicon", () => {
        if (item.gicon) image.set_from_gicon(item.gicon)
      })
      const sTooltip = item.connect("notify::tooltip-markup", () => {
        menuBtn.set_tooltip_markup(item.tooltip_markup || null)
      })
      const sMenu = item.connect("notify::action-group", syncMenu)

      itemCleanups.push(() => {
        item.disconnect(sIcon)
        item.disconnect(sTooltip)
        item.disconnect(sMenu)
      })

      box.append(menuBtn)
    }
  }

  rebuild()
  const sigAdded = tray.connect("item-added", rebuild)
  const sigRemoved = tray.connect("item-removed", rebuild)
  box.connect("destroy", () => {
    tray.disconnect(sigAdded)
    tray.disconnect(sigRemoved)
    for (const cleanup of itemCleanups.splice(0)) cleanup()
  })

  return box
}
