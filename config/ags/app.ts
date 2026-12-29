import app from "ags/gtk4/app"
import style from "./styles/main.scss"
import { t } from "./i18n/index.ts"
import { reloadCss, toggleBarVisible, toggleGamingMode } from "./services/theme.ts"

export type RequestAction = (args: string[]) => string | Promise<string>

const requestHandlers = new Map<string, RequestAction>()

export function registerRequestHandler(action: string, handler: RequestAction): void {
  requestHandlers.set(action, handler)
}

registerRequestHandler("ping", () => "pong")
registerRequestHandler("reload-css", () => reloadCss())
registerRequestHandler("toggle-bar", async () => String(await toggleBarVisible()))
registerRequestHandler("toggle-gamemode", async () => String(await toggleGamingMode()))

app.start({
  instanceName: "ags",
  css: style,
  icons: `${SRC}/assets/icons-compiled`,
  requestHandler(argv, res) {
    const [action = "", ...rest] = argv
    const handler = requestHandlers.get(action)
    if (!handler) {
      res(t("errors.unknown_action", { action }))
      return
    }
    Promise.resolve()
      .then(() => handler(rest))
      .then((output) => res(output))
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error)
        res(t("errors.action_failed", { action, message }))
      })
  },
  main() {
    reloadCss().catch((error) => {
      console.error("app: initial CSS reload failed:", error)
    })
  },
})
