Run a PowerShell command on Windows.

`command` is passed to `pwsh` as a single `-Command` argument. No shell parses it, so `$variables`, `$_`, `@{…}` hashtables, `|` pipelines and nested quotes reach PowerShell exactly as written — unlike the `bash` tool, whose POSIX shell would expand or reject them.

Use this tool for anything written for PowerShell: `Get-ChildItem`, `Get-Content`, `Get-CimInstance`, `Select-Object`, `Where-Object`, `$env:NAME`, `[math]::Round(…)`. Use `bash` for POSIX commands (`ls`, `grep`, `git`, `python`, `pwsh -File script.ps1`).

The host is `pwsh.exe` (PowerShell 7) when available, else Windows `powershell.exe`. It runs with `-NoProfile -NonInteractive -ExecutionPolicy Bypass`, so profile aliases and functions are not loaded.

- `timeout` is seconds (default 300, max 3600); the process tree is killed when it expires.
- Output is merged in stream order and capped at 50 KiB; a truncated run says so.
- A nonzero exit is reported with the exit code.
