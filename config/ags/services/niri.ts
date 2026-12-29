import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import { createState } from "gnim"
import { subprocess, type Process } from "ags/process"
import {
  EMPTY_SNAPSHOT,
  applyNiriEvent,
  buildCloseWindowAction,
  buildFocusWindowAction,
  buildFocusWorkspaceAction,
  buildQuitAction,
  buildSwitchLayoutAction,
  buildToggleOverviewAction,
  getFocusedWindow,
  getFocusedWorkspace,
  type NiriSnapshot,
} from "./niri-protocol.ts"

const MIN_BACKOFF_MS = 250
const MAX_BACKOFF_MS = 5000
const encoder = new TextEncoder()

const [niriState, setNiriState] = createState<NiriSnapshot>(EMPTY_SNAPSHOT)
const [niriAvailable, setNiriAvailable] = createState(false)

export { niriState, niriAvailable }

export const workspaces = niriState((snap) => snap.workspaces)
export const windows = niriState((snap) => snap.windows)
export const focusedWorkspace = niriState(getFocusedWorkspace)
export const focusedWindow = niriState(getFocusedWindow)
export const keyboardLayouts = niriState((snap) => snap.keyboardLayouts)
export const overviewOpen = niriState((snap) => snap.overviewOpen)

let streamProc: Process | null = null
let reconnectSourceId: number | null = null
let backoffMs = MIN_BACKOFF_MS
let destroyed = false
let loggedMissingSocket = false

function getSocketPath(): string | null {
  const socketPath = GLib.getenv("NIRI_SOCKET")
  return socketPath && socketPath.trim().length > 0 ? socketPath : null
}

function clearReconnectTimer(): void {
  if (reconnectSourceId !== null) {
    GLib.source_remove(reconnectSourceId)
    reconnectSourceId = null
  }
}

function scheduleReconnect(): void {
  if (destroyed || reconnectSourceId !== null) return
  if (!getSocketPath()) {
    setNiriAvailable(false)
    return
  }
  const delay = backoffMs
  backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS)
  reconnectSourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
    reconnectSourceId = null
    startEventStream()
    return GLib.SOURCE_REMOVE
  })
}

function handleEventLine(line: string): void {
  const trimmed = line.trim()
  if (!trimmed) return
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (error) {
    console.warn("niri: ignoring malformed event-stream JSON line:", error)
    return
  }
  // Reset backoff once the stream delivers valid data.
  backoffMs = MIN_BACKOFF_MS
  setNiriAvailable(true)
  const prev = niriState.peek()
  const next = applyNiriEvent(prev, parsed)
  if (next !== prev) {
    setNiriState(next)
  }
}

function startEventStream(): void {
  if (destroyed || streamProc) return
  const socketPath = getSocketPath()
  if (!socketPath) {
    setNiriAvailable(false)
    if (!loggedMissingSocket) {
      loggedMissingSocket = true
      console.info("niri: NIRI_SOCKET not set; IPC client idle")
    }
    return
  }

  try {
    const proc = subprocess(
      ["niri", "msg", "--json", "event-stream"],
      handleEventLine,
      (stderr) => {
        if (stderr) console.warn("niri event-stream:", stderr)
      },
    )
    streamProc = proc
    proc.connect("exit", (code, signaled) => {
      if (streamProc === proc) {
        streamProc = null
      }
      if (!destroyed) {
        console.warn(`niri: event-stream exited (code=${code}, signaled=${signaled}); scheduling reconnect`)
        setNiriAvailable(false)
        scheduleReconnect()
      }
    })
  } catch (error) {
    console.error("niri: failed to start event-stream:", error)
    setNiriAvailable(false)
    scheduleReconnect()
  }
}

export function destroyNiriService(): void {
  destroyed = true
  clearReconnectTimer()
  if (streamProc) {
    streamProc.kill()
    streamProc = null
  }
  setNiriAvailable(false)
}

export function sendAction(payload: Record<string, unknown>): Promise<boolean> {
  const socketPath = getSocketPath()
  if (!socketPath) {
    return Promise.resolve(false)
  }

  return new Promise((resolve) => {
    const client = new Gio.SocketClient()
    const address = Gio.UnixSocketAddress.new(socketPath)
    client.connect_async(address, null, (_, res) => {
      let connection: Gio.SocketConnection | null = null
      try {
        connection = client.connect_finish(res)
        const out = connection.get_output_stream()
        const line = `${JSON.stringify(payload)}\n`
        out.write_all(encoder.encode(line), null)
        out.flush(null)

        const input = new Gio.DataInputStream({
          base_stream: connection.get_input_stream(),
        })
        const [reply] = input.read_line_utf8(null)
        if (!reply) {
          resolve(true)
          return
        }
        const parsed: unknown = JSON.parse(reply)
        if (typeof parsed === "object" && parsed !== null && "Err" in parsed) {
          console.error("niri: action rejected:", reply)
          resolve(false)
          return
        }
        resolve(true)
      } catch (error) {
        console.error("niri: IPC action failed:", error)
        resolve(false)
      } finally {
        try {
          connection?.close(null)
        } catch {
          // Ignore socket close error.
        }
      }
    })
  })
}

export function focusWorkspaceByIndex(idx: number): Promise<boolean> {
  return sendAction(buildFocusWorkspaceAction({ Index: idx }))
}

export function focusWorkspaceById(id: number): Promise<boolean> {
  return sendAction(buildFocusWorkspaceAction({ Id: id }))
}

export function focusWindow(id: number): Promise<boolean> {
  return sendAction(buildFocusWindowAction(id))
}

export function closeWindow(id?: number): Promise<boolean> {
  return sendAction(buildCloseWindowAction(id))
}

export function toggleOverview(): Promise<boolean> {
  return sendAction(buildToggleOverviewAction())
}

export function switchKeyboardLayout(direction: "Next" | "Prev" = "Next"): Promise<boolean> {
  return sendAction(buildSwitchLayoutAction(direction))
}

export function quit(skipConfirmation = false): Promise<boolean> {
  return sendAction(buildQuitAction(skipConfirmation))
}

startEventStream()
