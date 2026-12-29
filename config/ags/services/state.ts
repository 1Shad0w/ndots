import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import { createState } from "gnim"
import { setLocale } from "../i18n/index.ts"
import { DEFAULT_STATE, normalizeState, type NdotsState } from "./state-schema.ts"

export const CONFIG_DIR = GLib.get_user_config_dir()
export const STATE_DIR = GLib.build_filenamev([CONFIG_DIR, "ndots"])
export const STATE_FILE = GLib.build_filenamev([STATE_DIR, "state.json"])

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function ensureDir(dirPath: string): void {
  if (!GLib.file_test(dirPath, GLib.FileTest.IS_DIR)) {
    Gio.File.new_for_path(dirPath).make_directory_with_parents(null)
  }
}

function readStateFromDisk(): NdotsState {
  if (!GLib.file_test(STATE_FILE, GLib.FileTest.IS_REGULAR)) {
    return normalizeState(DEFAULT_STATE)
  }
  try {
    const file = Gio.File.new_for_path(STATE_FILE)
    const [ok, bytes] = file.load_contents(null)
    if (!ok) return normalizeState(DEFAULT_STATE)
    const parsed: unknown = JSON.parse(decoder.decode(bytes))
    return normalizeState(parsed)
  } catch (error) {
    console.error("state: failed to parse state.json, using defaults:", error)
    return normalizeState(DEFAULT_STATE)
  }
}

let lastWrittenJson = ""

function writeStateAtomic(next: NdotsState): void {
  ensureDir(STATE_DIR)
  const serialized = `${JSON.stringify(next, null, 2)}\n`
  const nonce = `${GLib.get_real_time()}-${Math.floor(Math.random() * 1e6)}`
  const tmpPath = GLib.build_filenamev([STATE_DIR, `.state.json.${nonce}.tmp`])
  const tmpFile = Gio.File.new_for_path(tmpPath)
  const targetFile = Gio.File.new_for_path(STATE_FILE)

  try {
    const stream = tmpFile.replace(null, false, Gio.FileCreateFlags.PRIVATE, null)
    stream.write_all(encoder.encode(serialized), null)
    stream.flush(null)
    stream.close(null)
    lastWrittenJson = serialized
    // POSIX rename(2) via Gio.File.move ensures readers never observe a partial file.
    tmpFile.move(targetFile, Gio.FileCopyFlags.OVERWRITE, null, null)
  } catch (error) {
    lastWrittenJson = ""
    try {
      if (GLib.file_test(tmpPath, GLib.FileTest.EXISTS)) {
        tmpFile.delete(null)
      }
    } catch {
      // Ignore cleanup failure after write error.
    }
    throw error
  }
}

const initialState = readStateFromDisk()
setLocale(initialState.locale)

const [state, setStateInternal] = createState<NdotsState>(initialState)

export { state }

export function getState(): NdotsState {
  return state.peek()
}

export function reloadState(): NdotsState {
  if (GLib.file_test(STATE_FILE, GLib.FileTest.IS_REGULAR)) {
    try {
      const [ok, bytes] = Gio.File.new_for_path(STATE_FILE).load_contents(null)
      if (ok) {
        const text = decoder.decode(bytes)
        if (text === lastWrittenJson) {
          lastWrittenJson = ""
          return state.peek()
        }
        const next = normalizeState(JSON.parse(text))
        setLocale(next.locale)
        setStateInternal(next)
        return next
      }
    } catch (error) {
      console.error("state: reload failed:", error)
    }
  }
  return state.peek()
}

export function updateState(updater: (current: NdotsState) => NdotsState): NdotsState {
  const next = normalizeState(updater(state.peek()))
  writeStateAtomic(next)
  setLocale(next.locale)
  setStateInternal(next)
  return next
}

export function patchState(partial: Partial<NdotsState>): NdotsState {
  return updateState((current) => ({
    ...current,
    ...partial,
    bar: partial.bar
      ? {
          ...current.bar,
          ...partial.bar,
          modules: partial.bar.modules
            ? { ...current.bar.modules, ...partial.bar.modules }
            : current.bar.modules,
        }
      : current.bar,
  }))
}

let dirMonitor: Gio.FileMonitor | null = null

export function ensureStateMonitor(): void {
  if (dirMonitor) return
  ensureDir(STATE_DIR)
  const dir = Gio.File.new_for_path(STATE_DIR)
  // Watch the parent directory (not just state.json) so atomic renames replacing the inode are detected.
  const mon = dir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null)
  mon.connect("changed", (_, file, otherFile, event) => {
    const name = file.get_basename()
    const otherName = otherFile?.get_basename()
    if (name !== "state.json" && otherName !== "state.json") return
    if (
      event === Gio.FileMonitorEvent.CHANGED ||
      event === Gio.FileMonitorEvent.CHANGES_DONE_HINT ||
      event === Gio.FileMonitorEvent.CREATED ||
      event === Gio.FileMonitorEvent.MOVED_IN
    ) {
      reloadState()
    }
  })
  dirMonitor = mon
}

export function destroyStateMonitor(): void {
  if (!dirMonitor) return
  dirMonitor.cancel()
  dirMonitor = null
}

ensureStateMonitor()
