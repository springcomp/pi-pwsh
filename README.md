# pi-pwsh

A [pi coding agent](https://pi.dev) extension that runs commands you type with `!` and `!!`
through `pwsh` (PowerShell) instead of the default `bash` shell.

## What it looks like

![](assets/pi.png)

## Install

```pwsh
pi install git:github.com/springcomp/pi-pwsh
```

## Usage

Once loaded, you simply invoke any command using either `!` or `!!`.

```text
!Get-ChildItem
!!Get-Process | Select-Object -First 5
/pwsh-status
```

- `!` commands run in PowerShell and are included in context.
- `!!` commands run in PowerShell and are excluded from context.
- `/pwsh-status` shows active extension settings.

## Configuration

Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PI_PWSH_EXECUTABLE` | `pwsh` | PowerShell executable path/name |
| `PI_PWSH_NO_LOGO` | `true` | Add `-NoLogo` |
| `PI_PWSH_NO_PROFILE` | `true` | Add `-NoProfile` |
| `PI_PWSH_NON_INTERACTIVE` | `true` | Add `-NonInteractive` |
| `PI_PWSH_EXECUTION_POLICY` | `Bypass` | Add `-ExecutionPolicy <value>`; set `false` or empty to omit |
| `PI_PWSH_KILL_TREE` | `true` | Kill process tree on abort/timeout where supported |

Example:

```bash
PI_PWSH_EXECUTABLE=/usr/bin/pwsh PI_PWSH_EXECUTION_POLICY=false pi
```

## Development

```pwsh
pnpm install
pnpm test      # run tests
pnpm coverage  # coverage reports
pnpm check     # biome lint/format
```

Load with `pi` for live testing:

```pwsh
pi -e ./src/index.ts
```

## License

MIT
