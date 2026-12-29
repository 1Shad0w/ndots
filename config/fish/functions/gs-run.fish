function gs-run --description "Launch a game inside Gamescope (use in Steam as: gs-run %command%)"
    if test (count $argv) -eq 0
        printf "Usage: gs-run <command> [args...]\n" >&2
        printf "Env overrides: GS_WIDTH, GS_HEIGHT, GS_OUT_WIDTH, GS_OUT_HEIGHT, GS_REFRESH, GS_FULLSCREEN (0/1), GS_GRAB (0/1), GS_EXTRA_ARGS\n" >&2
        return 1
    end

    if not command -q gamescope
        printf "gs-run: gamescope is not installed\n" >&2
        return 127
    end

    set -l gs_args

    # Optional resolutions and refresh rate (unset = Gamescope/display default)
    if set -q GS_WIDTH; and test -n "$GS_WIDTH"
        set -a gs_args -w "$GS_WIDTH"
    end
    if set -q GS_HEIGHT; and test -n "$GS_HEIGHT"
        set -a gs_args -h "$GS_HEIGHT"
    end
    if set -q GS_OUT_WIDTH; and test -n "$GS_OUT_WIDTH"
        set -a gs_args -W "$GS_OUT_WIDTH"
    end
    if set -q GS_OUT_HEIGHT; and test -n "$GS_OUT_HEIGHT"
        set -a gs_args -H "$GS_OUT_HEIGHT"
    end
    if set -q GS_REFRESH; and test -n "$GS_REFRESH"
        set -a gs_args -r "$GS_REFRESH"
    end

    # Fullscreen & cursor grab default to enabled for tearing-free gaming
    if not set -q GS_FULLSCREEN; or test "$GS_FULLSCREEN" != "0"
        set -a gs_args --fullscreen
    end
    if not set -q GS_GRAB; or test "$GS_GRAB" != "0"
        set -a gs_args --force-grab-cursor
    end

    # Optional user-supplied extra flags (word-split safely)
    if set -q GS_EXTRA_ARGS; and test -n "$GS_EXTRA_ARGS"
        set -a gs_args (string split -n ' ' -- "$GS_EXTRA_ARGS")
    end

    exec gamescope $gs_args -- $argv
end
