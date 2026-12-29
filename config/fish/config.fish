# ndots — Fish shell configuration.

# Ensure user-installed binaries (ndots, ndots-shell) are on PATH
fish_add_path -g "$HOME/.local/bin"

if status is-interactive
    # Clean terminal startup
    set -g fish_greeting

    # Sensible defaults
    set -gx EDITOR nvim
    set -gx VISUAL nvim
    set -gx PAGER less
    set -gx LESS "-FRX"

    # Quality-of-life abbreviations (expand visibly in command line)
    abbr -a .. "cd .."
    abbr -a ... "cd ../.."
    abbr -a ll "ls -lah"
    abbr -a gs "git status"
    abbr -a gd "git diff"
    abbr -a nv "niri validate"
end
