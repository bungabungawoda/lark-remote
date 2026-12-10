# Wire fixtures

These files are the replay oracle for the code-halving refactor. A fixture is
newline-delimited JSON; every line is one captured frame:

```json
{"v":1,"type":"meta","startedAt":"2026-12-05T00:00:00.000Z","command":"kimi","args":["acp"],"cwd":"/home/user/project"}
{"v":1,"ts":12,"dir":"to-agent","stream":"stdin","line":"{\"jsonrpc\":\"2.0\",...}"}
{"v":1,"ts":15,"dir":"from-agent","stream":"stdout","line":"{\"jsonrpc\":\"2.0\",...}"}
```

- `line` is the exact wire frame, including any JSON escaping.
- `stream: "stderr"` may contain non-JSON text.
- `ts` is milliseconds since the proxy started.
- `meta` is written once per capture and never replays.

Record a stdio agent through the transparent proxy directly:

```bash
bun scripts/code-halving/wire-proxy.ts --out /tmp/kimi.jsonl -- kimi acp
```

To capture a real lark-remote run, point the agent's configured binary at a
wrapper that forwards `"$@"`:

```sh
#!/bin/sh
exec bun /abs/path/scripts/code-halving/wire-proxy.ts --out /tmp/kimi.jsonl -- kimi "$@"
```

Then exercise the scenario once and sanitize:

```bash
bun scripts/code-halving/sanitize-fixture.ts /tmp/kimi.jsonl --out tests/contract/code-halving/fixtures/kimi.jsonl
bun scripts/code-halving/sanitize-fixture.ts tests/contract/code-halving/fixtures --check
```

Rules:

- Never commit a raw capture. Home directories become `/home/user`, emails
  become `user@example.com`, secrets become `REDACTED`, and UUIDs / Feishu ids
  are mapped to stable synthetic ids.
- `acp-synthetic.jsonl` is fully hand-written and must stay free of real
  users, paths, ids, and tokens.
- DSH is HTTP/WS rather than stdio; it needs a separate capture path. Do not
  fake DSH coverage with a stdio proxy.
