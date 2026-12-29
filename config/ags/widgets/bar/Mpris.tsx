import AstalMpris from "gi://AstalMpris?version=0.1"
import Gtk from "gi://Gtk?version=4.0"
import Pango from "gi://Pango?version=1.0"
import type { BarOrientation } from "../custom-types.ts"

export function Mpris(orientation: BarOrientation): Gtk.Widget {
  const isVertical = orientation === "vertical"
  const mpris = AstalMpris.get_default()

  const icon = new Gtk.Image({ icon_name: "media-playback-start-symbolic" })
  const label = new Gtk.Label({
    ellipsize: Pango.EllipsizeMode.END,
    max_width_chars: 24,
    visible: !isVertical,
  })
  const content = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 6,
  })
  content.append(icon)
  content.append(label)

  const btn = new Gtk.Button({
    child: content,
    can_focus: false,
    visible: false,
  })
  btn.add_css_class("ndots-mpris")
  btn.add_css_class("ndots-bar-btn")

  let activePlayer: AstalMpris.Player | null = null
  let playerSigs: number[] = []

  const disconnectPlayer = () => {
    if (activePlayer) {
      for (const id of playerSigs) {
        activePlayer.disconnect(id)
      }
      playerSigs = []
      activePlayer = null
    }
  }

  const refreshPlayer = () => {
    if (!activePlayer) {
      btn.set_visible(false)
      return
    }
    const playing = activePlayer.playback_status === AstalMpris.PlaybackStatus.PLAYING
    icon.set_from_icon_name(
      playing ? "media-playback-pause-symbolic" : "media-playback-start-symbolic",
    )
    const title = activePlayer.title?.trim() || ""
    const artist = activePlayer.artist?.trim() || ""
    const summary = artist && title ? `${artist} — ${title}` : title || artist
    label.set_label(summary)
    btn.set_tooltip_text(summary || null)
    btn.set_visible(summary.length > 0 || playing)
  }

  const selectPlayer = () => {
    const list = mpris.get_players()
    const next =
      list.find((p) => p.playback_status === AstalMpris.PlaybackStatus.PLAYING) ??
      list[0] ??
      null
    if (next !== activePlayer) {
      disconnectPlayer()
      activePlayer = next
      if (activePlayer) {
        playerSigs.push(
          activePlayer.connect("notify::title", refreshPlayer),
          activePlayer.connect("notify::artist", refreshPlayer),
          activePlayer.connect("notify::playback-status", refreshPlayer),
        )
      }
    }
    refreshPlayer()
  }

  btn.connect("clicked", () => {
    activePlayer?.play_pause()
  })

  selectPlayer()
  const sig = mpris.connect("notify::players", selectPlayer)
  btn.connect("destroy", () => {
    mpris.disconnect(sig)
    disconnectPlayer()
  })

  return btn
}
