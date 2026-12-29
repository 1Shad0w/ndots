export type StylePreset = "glass" | "flat" | "floating"
export type AnimationPreset = "snappy" | "smooth" | "minimal"
export type BarPosition = "top" | "left" | "bottom"
export type HardwareProfile = "vmware" | "nvidia" | "generic"

export interface BarModulesState {
  start: string[]
  center: string[]
  end: string[]
}

export interface BarState {
  position: BarPosition
  visible: boolean
  autohide: boolean
  modules: BarModulesState
}

export interface NdotsState {
  schema_version: 1
  locale: string
  style: StylePreset
  animation: AnimationPreset
  wallpaper: string
  gamemode: boolean
  bar: BarState
  custom_widgets: string[]
}

export const STYLE_PRESETS: readonly StylePreset[] = ["glass", "flat", "floating"]
export const ANIMATION_PRESETS: readonly AnimationPreset[] = ["snappy", "smooth", "minimal"]
export const BAR_POSITIONS: readonly BarPosition[] = ["top", "left", "bottom"]
export const HARDWARE_PROFILES: readonly HardwareProfile[] = ["vmware", "nvidia", "generic"]

export const DEFAULT_STATE: NdotsState = {
  schema_version: 1,
  locale: "en",
  style: "glass",
  animation: "snappy",
  wallpaper: "",
  gamemode: false,
  bar: {
    position: "top",
    visible: true,
    autohide: false,
    modules: {
      start: ["workspaces", "active_window"],
      center: ["clock", "mpris"],
      end: ["hardware", "systray", "quicksettings_btn", "power_btn"],
    },
  },
  custom_widgets: [],
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function pickEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback
}

function pickStringArray(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return [...fallback]
  const filtered = value.filter((item): item is string => typeof item === "string")
  return filtered
}

export function normalizeState(raw: unknown): NdotsState {
  const src = isRecord(raw) ? raw : {}
  const barSrc = isRecord(src.bar) ? src.bar : {}
  const modsSrc = isRecord(barSrc.modules) ? barSrc.modules : {}

  return {
    schema_version: 1,
    locale: typeof src.locale === "string" && src.locale.trim().length > 0
      ? src.locale.trim().toLowerCase()
      : DEFAULT_STATE.locale,
    style: pickEnum(src.style, STYLE_PRESETS, DEFAULT_STATE.style),
    animation: pickEnum(src.animation, ANIMATION_PRESETS, DEFAULT_STATE.animation),
    wallpaper: typeof src.wallpaper === "string" ? src.wallpaper : DEFAULT_STATE.wallpaper,
    gamemode: typeof src.gamemode === "boolean" ? src.gamemode : DEFAULT_STATE.gamemode,
    bar: {
      position: pickEnum(barSrc.position, BAR_POSITIONS, DEFAULT_STATE.bar.position),
      visible: typeof barSrc.visible === "boolean" ? barSrc.visible : DEFAULT_STATE.bar.visible,
      autohide: typeof barSrc.autohide === "boolean" ? barSrc.autohide : DEFAULT_STATE.bar.autohide,
      modules: {
        start: pickStringArray(modsSrc.start, DEFAULT_STATE.bar.modules.start),
        center: pickStringArray(modsSrc.center, DEFAULT_STATE.bar.modules.center),
        end: pickStringArray(modsSrc.end, DEFAULT_STATE.bar.modules.end),
      },
    },
    custom_widgets: pickStringArray(src.custom_widgets, DEFAULT_STATE.custom_widgets),
  }
}

export function getStateClasses(current: NdotsState): string[] {
  const classes = [
    `style-${current.style}`,
    `anim-${current.animation}`,
    `bar-${current.bar.position}`,
  ]
  if (current.gamemode) classes.push("gamemode")
  return classes
}

export function resolveNiriSymlinkTarget(
  kind: "style" | "animation" | "hardware",
  value: string,
): string {
  if (kind === "style") {
    if (!(STYLE_PRESETS as readonly string[]).includes(value)) {
      throw new Error(`Invalid style preset: ${value}`)
    }
    return `../presets/styles/${value}.kdl`
  }
  if (kind === "animation") {
    if (!(ANIMATION_PRESETS as readonly string[]).includes(value)) {
      throw new Error(`Invalid animation preset: ${value}`)
    }
    return `../presets/animations/${value}.kdl`
  }
  if (!(HARDWARE_PROFILES as readonly string[]).includes(value)) {
    throw new Error(`Invalid hardware profile: ${value}`)
  }
  return `../profiles/${value}.kdl`
}
