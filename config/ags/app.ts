import Gdk from "gi://Gdk?version=4.0"
import app from "ags/gtk4/app"
import style from "./styles/main.scss"
import { t } from "./i18n/index.ts"
import { reloadCss, toggleBarVisible, toggleGamingMode } from "./services/theme.ts"
import { createBarForMonitor, type BarHandle } from "./widgets/bar/Bar.tsx"
import { createCalendar } from "./widgets/calendar/Calendar.tsx"
import { createLauncher } from "./widgets/launcher/Launcher.tsx"
import { createNotifications } from "./widgets/notifications/Notifications.tsx"
import { createOsd } from "./widgets/notifications/Osd.tsx"
import { createQuickSettings } from "./widgets/quicksettings/QuickSettings.tsx"

export type RequestAction = (args: string[]) => string | Promise<string>

const requestHandlers = new Map<string, RequestAction>()

export function registerRequestHandler(action: string, handler: RequestAction): void {
  requestHandlers.set(action, handler)
}

export async function dispatchRequest(action: string, args: string[] = []): Promise<string> {
  const handler = requestHandlers.get(action)
  if (!handler) {
    return t("errors.unknown_action", { action })
  }
  try {
    return await handler(args)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return t("errors.action_failed", { action, message })
  }
}

registerRequestHandler("ping", () => "pong")
registerRequestHandler("reload-css", () => reloadCss())
registerRequestHandler("toggle-bar", async () => String(await toggleBarVisible()))
registerRequestHandler("toggle-gamemode", async () => String(await toggleGamingMode()))

const barsByMonitor = new Map<Gdk.Monitor, BarHandle>()

function syncMonitors(): void {
  const display = Gdk.Display.get_default()
  if (!display) return
  const model = display.get_monitors()
  const active = new Set<Gdk.Monitor>()
  const count = model.get_n_items()

  for (let i = 0; i < count; i++) {
    const monitor = model.get_item(i) as Gdk.Monitor | null
    if (!monitor) continue
    active.add(monitor)
    if (!barsByMonitor.has(monitor)) {
      const handle = createBarForMonitor(monitor, (action, args) => {
        dispatchRequest(action, args).catch((error) => {
          console.error(`app: dispatch "${action}" failed:`, error)
        })
      })
      app.add_window(handle.window)
      app.add_window(handle.sensor)
      barsByMonitor.set(monitor, handle)
    }
  }

  for (const [monitor, handle] of barsByMonitor.entries()) {
    if (!active.has(monitor)) {
      handle.destroy()
      barsByMonitor.delete(monitor)
    }
  }
}

app.start({
  instanceName: "ags",
  css: style,
  icons: `${SRC}/assets/icons-compiled`,
  requestHandler(argv, res) {
    const [action = "", ...rest] = argv
    dispatchRequest(action, rest).then(res)
  },
  main() {
    reloadCss().catch((error) => {
      console.error("app: initial CSS reload failed:", error)
    })
    const launcher = createLauncher()
    const quickSettings = createQuickSettings(() => {
      launcher.hide()
      calendar.hide()
    })
    const calendar = createCalendar(() => {
      launcher.hide()
      quickSettings.hide()
    })

    app.add_window(launcher.window)
    app.add_window(quickSettings.window)
    app.add_window(calendar.window)

    registerRequestHandler("toggle-launcher", () => {
      if (!launcher.window.get_visible()) {
        quickSettings.hide()
        calendar.hide()
      }
      return String(launcher.toggle())
    })
    registerRequestHandler("toggle-quicksettings", () => String(quickSettings.toggle()))
    registerRequestHandler("toggle-calendar", () => String(calendar.toggle()))

    const notifications = createNotifications()
    app.add_window(notifications.window)

    const osd = createOsd()
    app.add_window(osd.window)

    syncMonitors()
    const display = Gdk.Display.get_default()
    const monitors = display?.get_monitors() as
      | { connect(signal: string, callback: () => void): number }
      | undefined
    monitors?.connect("items-changed", () => syncMonitors())
  },
})
