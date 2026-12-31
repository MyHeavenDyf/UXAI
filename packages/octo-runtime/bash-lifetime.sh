# Sourced by noninteractive Bash on macOS. DSH starts each command as
# a detached group leader. A SIGKILL of DSH bypasses its normal cleanup.
# Only watch our direct, dedicated group, never a terminal or nested bash.
if [[ "$PPID" == "$OCTO_DSH_OWNER" ]] && kill -0 -- "-$$" 2>/dev/null; then
  (
    (
      while kill -0 "$$" 2>/dev/null; do
        if ! kill -0 "$OCTO_DSH_OWNER" 2>/dev/null || ! kill -0 "$OCTO_DSH_HOST" 2>/dev/null; then
          kill -KILL -- "-$$"
          exit
        fi
        /bin/sleep 0.2
      done
    ) &
  ) </dev/null >/dev/null 2>&1
fi
unset BASH_ENV OCTO_DSH_OWNER OCTO_DSH_HOST OCTO_BASH_LIFETIME
