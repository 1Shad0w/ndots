import type Gdk from "gi://Gdk?version=4.0"
import Gtk from "gi://Gtk?version=4.0"
import { t } from "../../i18n/index.ts"
import { focusWorkspaceById, workspaces } from "../../services/niri.ts"
import type { NiriWorkspace } from "../../services/niri-protocol.ts"
import type { BarOrientation } from "../custom-types.ts"

export function Workspaces(monitor: Gdk.Monitor, orientation: BarOrientation): Gtk.Widget {
  const box = new Gtk.Box({
    orientation:
      orientation === "vertical" ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL,
    spacing: 4,
    tooltip_text: t("bar.workspaces"),
  })
  box.add_css_class("ndots-workspaces")

  const connector = monitor.get_connector()

  const rebuild = (all: NiriWorkspace[]) => {
    let child = box.get_first_child()
    while (child) {
      const next = child.get_next_sibling()
      box.remove(child)
      child = next
    }

    const outputs = new Set(all.map((ws) => ws.output).filter((o): o is string => Boolean(o)))
    const filtered =
      connector && outputs.size > 1
        ? all.filter((ws) => ws.output === connector || ws.output === null)
        : all

    for (const ws of filtered) {
      const btn = new Gtk.Button({
        label: ws.name ? ws.name : String(ws.idx),
        can_focus: false,
      })
      btn.add_css_class("ndots-ws-pill")
      if (ws.is_active) btn.add_css_class("active")
      if (ws.is_focused) btn.add_css_class("focused")
      if (ws.is_urgent) btn.add_css_class("urgent")
      btn.connect("clicked", () => {
        focusWorkspaceById(ws.id).catch((err) => console.error("bar: focus workspace:", err))
      })
      box.append(btn)
    }
  }

  rebuild(workspaces.peek())
  const unsubscribe = workspaces.subscribe(() => rebuild(workspaces.peek()))
  box.connect("destroy", unsubscribe)

  return box
}
