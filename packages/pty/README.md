# piomio-pty

Owns the terminals (PTYs) of one computer so they outlive the hub and node
processes. The hub (on its own computer) and the node (on paired computers)
start it on demand and talk to it over a Unix socket (mode 0600) in JSON lines.

```
piomio-pty serve --socket <path> --token-file <path> [--idle 10m]
piomio-pty --version
```

Requests `{"id":n,"method":m,"params":{…}}` get `{"id":n,"result":…}` or
`{"id":n,"error":"…"}`. The first request must be `hello {token}` with the token
from the token file; anything else, or a wrong token, closes the connection.

| method | params | result |
|---|---|---|
| `hello` | `{token}` | `{version}` |
| `open` | `{sid, argv[], cwd, env{}, cols, rows}` | `{pid}` |
| `write` | `{sid, data}` (base64) | `{}` |
| `resize` | `{sid, cols, rows}` | `{}` |
| `kill` | `{sid, signal}` (`INT`, `TERM`, `KILL`; whole process group) | `{}` |
| `list` | `{}` | `[{sid, pid, running, exitCode?}]` |
| `attach` | `{sid}` | `{scrollback, end}` (base64, the last 2 MiB; `end` = bytes the terminal wrote so far) |
| `detach` | `{sid}` | `{}` |

`env` is laid over the helper's own environment; `TERM` defaults to
`xterm-256color`. After `attach` the connection gets
`{"event":"data","sid","at","data"}` (base64, coalesced every 16 ms; `at` is the
offset of its first byte, so a viewer drops what its scrollback already had) for
that session; `{"event":"exit","sid","code"}` goes to every connection (signals
report 128+n). Exited sessions stay listed with their exit code and scrollback.

The helper exits by itself after `--idle` with no running session and no
connection. Windows builds answer `open` with "terminals are not supported on
Windows yet".

Build: `npm run build:pty` (all targets into `bin/<platform>-<arch>/`).
Test: `go test ./...`.
