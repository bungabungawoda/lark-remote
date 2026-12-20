# Agent file sending uses instance-bound durable capabilities

Status: accepted

## Context

An agent launched by lark-remote sometimes needs to send a local file or image to the chat that requested the work. The bridge already owns the Feishu connector, while multiple bridge instances can run at once with different bots and chats. The agent must not receive Feishu credentials or choose a chat ID, and the bridge must not modify agent prompts to teach the feature.

## Decision

The agent-facing command is `lark-remote send <file>`. It sends one regular file, detects supported images by content, waits for Feishu confirmation, and prints nothing on success.

Each bridge instance owns a local socket or named pipe under an endpoint derived from its config directory. A Send Capability is issued to one agent process tree and binds that instance, its bot identity, and one chat. The bridge injects the capability and a command shim into the environment of agent processes it spawns directly; it does not inject prompts, skills, or message text. A request carries file bytes streamed by the client. The bridge never reads a path supplied by the client.

Capabilities persist across bridge restarts and are accepted until their record is deleted. There is no cross-instance discovery, fallback, or explicit revocation command. DSH and other externally hosted sessions are outside this capability path.

## Consequences

- An agent cannot accidentally send through another running instance or choose another chat.
- A deleted capability record takes effect on the next request without restarting the bridge.
- Stopping or restarting an instance does not revoke capabilities; the operator must delete the record.
- Files are limited only by what the calling process can read, not by the Workspace.
- The bridge cannot promise delivery when the client loses the response after bytes were accepted; the command reports an uncertain outcome and never retries.
- Adding file sending to an external-hosted agent requires an explicit context-delivery mechanism rather than widening the instance environment.

## Considered Options

- Inject usage instructions into agent prompts: rejected because users decide when the agent needs the feature.
- Discover the newest running instance: rejected because it can send through the wrong bot or chat.
- Pass a filesystem path to the bridge: rejected because the bridge could read files outside the agent's effective permissions.
- Short-lived per-Run capabilities: rejected because long-lived sessions and background work need the same entry across restarts.
