function fish_prompt --description "ndots minimal prompt with git branch and status"
    set -l last_status $status

    # Directory (shortened cleanly)
    set_color --bold blue
    printf '%s' (prompt_pwd)
    set_color normal

    # Git branch (fast, silent when not in a repo or git missing)
    if command -q git
        set -l branch (git symbolic-ref --short HEAD 2>/dev/null; or git rev-parse --short HEAD 2>/dev/null)
        if test -n "$branch"
            set_color brblack
            printf ' on '
            set_color magenta
            printf '%s' "$branch"
            set_color normal
        end
    end

    # Prompt glyph colored by previous exit code
    printf ' '
    if test $last_status -eq 0
        set_color --bold green
    else
        set_color --bold red
    end
    printf '❯ '
    set_color normal
end
