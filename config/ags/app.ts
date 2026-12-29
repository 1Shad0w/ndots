import app from "ags/gtk4/app"
import style from "./styles/main.scss"
import { t } from "./i18n/index.ts"

export type RequestAction = (args: string[]) => string

const requestHandlers = new Map<string, RequestAction>()

export function registerRequestHandler(action: string, handler: RequestAction): void {
  requestHandlers.set(action, handler)
}

registerRequestHandler("ping", () => "pong")
registerRequestHandler("reload-css", () => {
  app.apply_css(style, true)
  return "ok"
})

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
    try {
      res(handler(rest))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      res(t("errors.action_failed", { action, message }))
    }
  },
  main() {
    // Phase 3.2–4 modules mount windows and register IPC actions here.
  },
})
