import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import app from "ags/gtk4/app"
import { execAsync } from "ags/process"
import { CONFIG_DIR, getState, patchState, state, updateState } from "./state.ts"
import {
  getStateClasses,
  resolveNiriSymlinkTarget,
  type AnimationPreset,
  type BarPosition,
  type HardwareProfile,
  type StylePreset,
} from "./state-schema.ts"

const NIRI_LOCAL_DIR = GLib.build_filenamev([CONFIG_DIR, "niri", "local"])
const AGS_STYLES_DIR = GLib.build_filenamev([CONFIG_DIR, "ags", "styles"])
const MATUGEN_SCSS = GLib.build_filenamev([AGS_STYLES_DIR, "_matugen.scss"])
const MAIN_SCSS = GLib.build_filenamev([SRC, "styles", "main.scss"])
const DEFAULTS_SCSS = GLib.build_filenamev([SRC, "styles", "_defaults.scss"])

const decoder = new TextDecoder()
const encoder = new TextEncoder()

type GamingModeListener = (enabled: boolean) => void
const gamingModeListeners = new Set<GamingModeListener>()
let barVisibleBeforeGamemode: boolean | null = null

export function registerGamingModeListener(listener: GamingModeListener): () => void {
  gamingModeListeners.add(listener)
  return () => gamingModeListeners.delete(listener)
}

function notifyGamingMode(enabled: boolean): void {
  for (const listener of gamingModeListeners) {
    try {
      listener(enabled)
    } catch (error) {
      console.error("theme: gaming mode listener error:", error)
    }
  }
}

function ensureDir(dirPath: string): void {
  if (!GLib.file_test(dirPath, GLib.FileTest.IS_DIR)) {
    Gio.File.new_for_path(dirPath).make_directory_with_parents(null)
  }
}

function setNiriSymlinkAtomic(
  kind: "style" | "animation" | "hardware",
  value: string,
): void {
  const target = resolveNiriSymlinkTarget(kind, value)
  ensureDir(NIRI_LOCAL_DIR)
  const linkName = `${kind}.kdl`
  const linkPath = GLib.build_filenamev([NIRI_LOCAL_DIR, linkName])
  const tmpPath = GLib.build_filenamev([
    NIRI_LOCAL_DIR,
    `.${linkName}.${GLib.get_real_time()}.tmp`,
  ])
  const tmpFile = Gio.File.new_for_path(tmpPath)
  const destFile = Gio.File.new_for_path(linkPath)

  try {
    tmpFile.make_symbolic_link(target, null)
    tmpFile.move(
      destFile,
      Gio.FileCopyFlags.OVERWRITE | Gio.FileCopyFlags.NOFOLLOW_SYMLINKS,
      null,
      null,
    )
  } catch (error) {
    try {
      if (GLib.file_test(tmpPath, GLib.FileTest.EXISTS | GLib.FileTest.IS_SYMLINK)) {
        tmpFile.delete(null)
      }
    } catch {
      // Ignore cleanup failure after symlink error.
    }
    throw error
  }
}

function copyFileUtf8(srcPath: string, destPath: string): void {
  const [ok, bytes] = Gio.File.new_for_path(srcPath).load_contents(null)
  if (!ok) throw new Error(`Failed to read ${srcPath}`)
  const out = Gio.File.new_for_path(destPath)
  out.replace_contents(
    encoder.encode(decoder.decode(bytes)),
    null,
    false,
    Gio.FileCreateFlags.REPLACE_DESTINATION,
    null,
  )
}

function removeDirRecursive(dirPath: string): void {
  const dir = Gio.File.new_for_path(dirPath)
  if (!GLib.file_test(dirPath, GLib.FileTest.IS_DIR)) return
  const enumerator = dir.enumerate_children(
    "standard::name,standard::type",
    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
    null,
  )
  let info: Gio.FileInfo | null
  while ((info = enumerator.next_file(null)) !== null) {
    const childPath = GLib.build_filenamev([dirPath, info.get_name()])
    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
      removeDirRecursive(childPath)
    } else {
      Gio.File.new_for_path(childPath).delete(null)
    }
  }
  dir.delete(null)
}

export async function reloadCss(): Promise<string> {
  const tmpDir = GLib.dir_make_tmp("ndots-sass-XXXXXX")
  try {
    const paletteSrc = GLib.file_test(MATUGEN_SCSS, GLib.FileTest.IS_REGULAR)
      ? MATUGEN_SCSS
      : DEFAULTS_SCSS
    copyFileUtf8(paletteSrc, GLib.build_filenamev([tmpDir, "_palette.scss"]))

    const [ok, bytes] = Gio.File.new_for_path(MAIN_SCSS).load_contents(null)
    if (!ok) throw new Error(`Failed to read ${MAIN_SCSS}`)

    // Swap bundle-time `@use "defaults" as p;` to `@use "palette" as p;` so live reloads pick up Matugen.
    const runtimeScss = decoder
      .decode(bytes)
      .replace('@use "defaults" as p;', '@use "palette" as p;')
    const entryPath = GLib.build_filenamev([tmpDir, "main.scss"])
    const outPath = GLib.build_filenamev([tmpDir, "main.css"])
    Gio.File.new_for_path(entryPath).replace_contents(
      encoder.encode(runtimeScss),
      null,
      false,
      Gio.FileCreateFlags.REPLACE_DESTINATION,
      null,
    )

    await execAsync(["sass", "--no-source-map", "--load-path", tmpDir, entryPath, outPath])
    const [cssOk, cssBytes] = Gio.File.new_for_path(outPath).load_contents(null)
    if (!cssOk) throw new Error(`Failed to read compiled CSS at ${outPath}`)
    const css = decoder.decode(cssBytes)
    app.apply_css(css, true)
    return "ok"
  } finally {
    try {
      removeDirRecursive(tmpDir)
    } catch {
      // Ignore temp dir cleanup errors.
    }
  }
}

export async function setStyle(stylePreset: StylePreset): Promise<void> {
  setNiriSymlinkAtomic("style", stylePreset)
  patchState({ style: stylePreset })
  await reloadCss()
}

export async function setAnimation(animationPreset: AnimationPreset): Promise<void> {
  setNiriSymlinkAtomic("animation", animationPreset)
  patchState({ animation: animationPreset })
}

export async function setHardwareProfile(profile: HardwareProfile): Promise<void> {
  setNiriSymlinkAtomic("hardware", profile)
}

export async function setBarPosition(position: BarPosition): Promise<void> {
  updateState((cur) => ({ ...cur, bar: { ...cur.bar, position } }))
}

export async function setBarVisible(visible: boolean): Promise<void> {
  updateState((cur) => ({ ...cur, bar: { ...cur.bar, visible } }))
}

export async function setBarAutohide(autohide: boolean): Promise<void> {
  updateState((cur) => ({ ...cur, bar: { ...cur.bar, autohide } }))
}

export async function toggleBarVisible(): Promise<boolean> {
  const next = updateState((cur) => ({
    ...cur,
    bar: { ...cur.bar, visible: !cur.bar.visible },
  }))
  return next.bar.visible
}

export async function setGamingMode(enabled: boolean): Promise<boolean> {
  const current = getState()
  if (current.gamemode === enabled) return enabled

  if (enabled) {
    barVisibleBeforeGamemode = current.bar.visible
    updateState((cur) => ({
      ...cur,
      gamemode: true,
      bar: { ...cur.bar, visible: false },
    }))
  } else {
    const restoreVisible = barVisibleBeforeGamemode ?? true
    barVisibleBeforeGamemode = null
    updateState((cur) => ({
      ...cur,
      gamemode: false,
      bar: { ...cur.bar, visible: restoreVisible },
    }))
  }
  notifyGamingMode(enabled)
  return enabled
}

export async function toggleGamingMode(): Promise<boolean> {
  return setGamingMode(!getState().gamemode)
}

export function currentStyleClasses(): string[] {
  return getStateClasses(getState())
}

export { state }
