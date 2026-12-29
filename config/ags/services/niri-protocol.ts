// Pure TypeScript types, immutable event-stream reducer, and niri-ipc action builders.
// Zero GTK/GJS imports so this module can be unit-tested directly in Node.

export interface NiriWorkspace {
  id: number
  idx: number
  name: string | null
  output: string | null
  is_urgent: boolean
  is_active: boolean
  is_focused: boolean
  active_window_id: number | null
}

export interface NiriWindow {
  id: number
  title: string | null
  app_id: string | null
  workspace_id: number | null
  is_focused: boolean
  is_floating: boolean
  is_urgent: boolean
}

export interface NiriKeyboardLayouts {
  names: string[]
  current_idx: number
}

export interface NiriSnapshot {
  workspaces: NiriWorkspace[]
  windows: NiriWindow[]
  focusedWorkspaceId: number | null
  focusedWindowId: number | null
  keyboardLayouts: NiriKeyboardLayouts
  overviewOpen: boolean
}

export type WorkspaceReference =
  | { Id: number }
  | { Index: number }
  | { Name: string }

export const EMPTY_SNAPSHOT: NiriSnapshot = {
  workspaces: [],
  windows: [],
  focusedWorkspaceId: null,
  focusedWindowId: null,
  keyboardLayouts: { names: [], current_idx: 0 },
  overviewOpen: false,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback
}

function normalizeWorkspace(raw: unknown): NiriWorkspace | null {
  if (!isRecord(raw)) return null
  const id = asNumber(raw.id)
  const idx = asNumber(raw.idx)
  if (id === null || idx === null) return null
  return {
    id,
    idx,
    name: asNullableString(raw.name),
    output: asNullableString(raw.output),
    is_urgent: asBoolean(raw.is_urgent),
    is_active: asBoolean(raw.is_active),
    is_focused: asBoolean(raw.is_focused),
    active_window_id: asNumber(raw.active_window_id),
  }
}

function normalizeWindow(raw: unknown): NiriWindow | null {
  if (!isRecord(raw)) return null
  const id = asNumber(raw.id)
  if (id === null) return null
  return {
    id,
    title: asNullableString(raw.title),
    app_id: asNullableString(raw.app_id),
    workspace_id: asNumber(raw.workspace_id),
    is_focused: asBoolean(raw.is_focused),
    is_floating: asBoolean(raw.is_floating),
    is_urgent: asBoolean(raw.is_urgent),
  }
}

function sortWorkspaces(list: NiriWorkspace[]): NiriWorkspace[] {
  return [...list].sort((a, b) => {
    const outA = a.output ?? ""
    const outB = b.output ?? ""
    if (outA !== outB) return outA.localeCompare(outB)
    return a.idx - b.idx
  })
}

export function getFocusedWorkspace(snap: NiriSnapshot): NiriWorkspace | null {
  if (snap.focusedWorkspaceId === null) return null
  return snap.workspaces.find((ws) => ws.id === snap.focusedWorkspaceId) ?? null
}

export function getFocusedWindow(snap: NiriSnapshot): NiriWindow | null {
  if (snap.focusedWindowId === null) return null
  return snap.windows.find((win) => win.id === snap.focusedWindowId) ?? null
}

export function getActiveLayoutName(snap: NiriSnapshot): string | null {
  const { names, current_idx } = snap.keyboardLayouts
  return names[current_idx] ?? null
}

// Forward-compatible reducer: unknown variants and malformed payloads return `snapshot` unchanged.
export function applyNiriEvent(snapshot: NiriSnapshot, event: unknown): NiriSnapshot {
  if (!isRecord(event)) return snapshot

  if (isRecord(event.WorkspacesChanged) && Array.isArray(event.WorkspacesChanged.workspaces)) {
    const workspaces = sortWorkspaces(
      event.WorkspacesChanged.workspaces
        .map(normalizeWorkspace)
        .filter((ws): ws is NiriWorkspace => ws !== null),
    )
    const focused = workspaces.find((ws) => ws.is_focused) ?? null
    return { ...snapshot, workspaces, focusedWorkspaceId: focused ? focused.id : null }
  }

  if (isRecord(event.WorkspaceUrgencyChanged)) {
    const id = asNumber(event.WorkspaceUrgencyChanged.id)
    if (id === null || typeof event.WorkspaceUrgencyChanged.urgent !== "boolean") {
      return snapshot
    }
    const urgent = event.WorkspaceUrgencyChanged.urgent
    return {
      ...snapshot,
      workspaces: snapshot.workspaces.map((ws) =>
        ws.id === id ? { ...ws, is_urgent: urgent } : ws,
      ),
    }
  }

  if (isRecord(event.WorkspaceActivated)) {
    const id = asNumber(event.WorkspaceActivated.id)
    if (id === null) return snapshot
    const focused = asBoolean(event.WorkspaceActivated.focused)
    const target = snapshot.workspaces.find((ws) => ws.id === id)
    if (!target) return snapshot
    const workspaces = snapshot.workspaces.map((ws) => {
      if (ws.id === id) {
        return { ...ws, is_active: true, is_focused: focused ? true : ws.is_focused }
      }
      const sameOutput = ws.output === target.output
      return {
        ...ws,
        is_active: sameOutput ? false : ws.is_active,
        is_focused: focused ? false : ws.is_focused,
      }
    })
    return {
      ...snapshot,
      workspaces,
      focusedWorkspaceId: focused ? id : snapshot.focusedWorkspaceId,
    }
  }

  if (isRecord(event.WorkspaceActiveWindowChanged)) {
    const workspaceId = asNumber(event.WorkspaceActiveWindowChanged.workspace_id)
    if (workspaceId === null) return snapshot
    const activeWindowId = asNumber(event.WorkspaceActiveWindowChanged.active_window_id)
    return {
      ...snapshot,
      workspaces: snapshot.workspaces.map((ws) =>
        ws.id === workspaceId ? { ...ws, active_window_id: activeWindowId } : ws,
      ),
    }
  }

  if (isRecord(event.WindowsChanged) && Array.isArray(event.WindowsChanged.windows)) {
    const windows = event.WindowsChanged.windows
      .map(normalizeWindow)
      .filter((win): win is NiriWindow => win !== null)
    const focused = windows.find((win) => win.is_focused) ?? null
    return { ...snapshot, windows, focusedWindowId: focused ? focused.id : null }
  }

  if (isRecord(event.WindowOpenedOrChanged)) {
    const win = normalizeWindow(event.WindowOpenedOrChanged.window)
    if (!win) return snapshot
    const exists = snapshot.windows.some((item) => item.id === win.id)
    const windows = exists
      ? snapshot.windows.map((item) => {
          if (item.id === win.id) return win
          return win.is_focused ? { ...item, is_focused: false } : item
        })
      : [
          ...snapshot.windows.map((item) =>
            win.is_focused ? { ...item, is_focused: false } : item,
          ),
          win,
        ]
    const focusedWindowId = win.is_focused
      ? win.id
      : snapshot.focusedWindowId === win.id
        ? null
        : snapshot.focusedWindowId
    return { ...snapshot, windows, focusedWindowId }
  }

  if (isRecord(event.WindowClosed)) {
    const id = asNumber(event.WindowClosed.id)
    if (id === null) return snapshot
    return {
      ...snapshot,
      windows: snapshot.windows.filter((win) => win.id !== id),
      focusedWindowId: snapshot.focusedWindowId === id ? null : snapshot.focusedWindowId,
    }
  }

  if (isRecord(event.WindowFocusChanged)) {
    const id = asNumber(event.WindowFocusChanged.id)
    return {
      ...snapshot,
      focusedWindowId: id,
      windows: snapshot.windows.map((win) => ({ ...win, is_focused: id !== null && win.id === id })),
    }
  }

  if (isRecord(event.WindowUrgencyChanged)) {
    const id = asNumber(event.WindowUrgencyChanged.id)
    if (id === null || typeof event.WindowUrgencyChanged.urgent !== "boolean") {
      return snapshot
    }
    const urgent = event.WindowUrgencyChanged.urgent
    return {
      ...snapshot,
      windows: snapshot.windows.map((win) =>
        win.id === id ? { ...win, is_urgent: urgent } : win,
      ),
    }
  }

  if (isRecord(event.KeyboardLayoutsChanged) && isRecord(event.KeyboardLayoutsChanged.keyboard_layouts)) {
    const rawLayouts = event.KeyboardLayoutsChanged.keyboard_layouts
    const names = Array.isArray(rawLayouts.names)
      ? rawLayouts.names.filter((name): name is string => typeof name === "string")
      : []
    const currentIdx = asNumber(rawLayouts.current_idx) ?? 0
    return {
      ...snapshot,
      keyboardLayouts: { names, current_idx: currentIdx },
    }
  }

  if (isRecord(event.KeyboardLayoutSwitched)) {
    const idx = asNumber(event.KeyboardLayoutSwitched.idx)
    if (idx === null) return snapshot
    return {
      ...snapshot,
      keyboardLayouts: { ...snapshot.keyboardLayouts, current_idx: idx },
    }
  }

  if (isRecord(event.OverviewOpenedOrClosed)) {
    if (typeof event.OverviewOpenedOrClosed.is_open !== "boolean") return snapshot
    return { ...snapshot, overviewOpen: event.OverviewOpenedOrClosed.is_open }
  }

  return snapshot
}

// -----------------------------------------------------------------------------
// niri-ipc Action Payload Builders (sent newline-delimited over $NIRI_SOCKET)
// -----------------------------------------------------------------------------

export function buildFocusWorkspaceAction(reference: WorkspaceReference): Record<string, unknown> {
  return { Action: { FocusWorkspace: { reference } } }
}

export function buildFocusWindowAction(id: number): Record<string, unknown> {
  return { Action: { FocusWindow: { id } } }
}

export function buildCloseWindowAction(id?: number): Record<string, unknown> {
  return { Action: { CloseWindow: { id: id ?? null } } }
}

export function buildToggleOverviewAction(): Record<string, unknown> {
  return { Action: { ToggleOverview: {} } }
}

export function buildSwitchLayoutAction(layout: "Next" | "Prev"): Record<string, unknown> {
  return { Action: { SwitchLayout: { layout } } }
}

export function buildQuitAction(skipConfirmation = false): Record<string, unknown> {
  return { Action: { Quit: { skip_confirmation: skipConfirmation } } }
}
