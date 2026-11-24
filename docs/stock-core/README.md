# Voice on stock Kandev

Host baseline: `bb2b1dc45`. The prototype uses the existing `chat-input-actions` slot and plugin-owned call controls. The browser handles microphone capture, playback, mute, and captions. OpenAI configuration and model selection stay in the plugin. Stock Kandev renders operator configuration as a flat list of fields.

## Sending a request and reading its answer

1. The plugin invokes a task action with the selected task and session. Kandev verifies the action context. These commands require instance administrator access because the public plugin message writer has its own write grant.
2. The server sends the prompt through `Host.Messages().Send`. It appends a visible random request ID and returns a ticket to the browser. This path preserves the composer draft. The plugin never retries an uncertain send.
3. The browser polls the plugin for that ticket. The server checks the verified actor, workspace, task, and session. It accepts an answer only after the session is idle or complete and a unique marked user prompt identifies the turn. Another user prompt in that turn makes the match ambiguous, so voice declines the reply.
4. Read-only activity can report the session state. Stock composer slots lack the conversation scope used by the message and turn hooks. The plugin cannot promise a live, attributed tool feed on these surfaces.

Session history reads are bounded to 3,200 rows. Voice declines a reply when it cannot establish a complete match within that limit. A plugin restart or an expired ticket can leave a written reply in chat without spoken playback. Managed-task ownership restrictions still apply. A call is tied to the mounted chat action; changing views or tearing down the toolbar can end the call.

## Verification on the isolated instance

On both an ordinary task and an existing Quick Chat, Chromium kept a typed draft in the editor while a spoken instruction reached the agent. The returned native result and the Realtime playback transcript both contained “cobalt”. The browser received the end-of-playback event and the original draft remained intact. Desktop and mobile checks found one voice launcher beside dictation in both chat types. Neither control appeared in the coordinator popover.

The package used for those checks was `0.2.1-stock.1`. Only the plugin was installed into the stock build. The reference preview ran separately.

## Small host changes worth reviewing

**First candidate: expose the existing chat action slot in the minimal toolbar.** The coordinator and configuration chat use this toolbar. A send-button decoration is an overlay on the native send target and does not supply a composer action. Render the ordinary action slot beside the native controls and forward the same composer, session, presentation, and disabled state. No new voice slot or call UI is required.

The attached [contract regression](minimal-toolbar-contract.patch) adds one test to stock Kandev. Apply it to a disposable checkout at the baseline, then run:

```sh
cd apps/web
node_modules/.bin/vitest run components/task/chat/chat-input-toolbar-composer.test.tsx
```

The five original cases pass. The minimal-toolbar case fails because the slot receives no props.

**If spoken interruption is required: expose a permission-checked active-turn operation.** It should accept the observed turn ID, apply the caller’s native session-control permission, and reject a stale ID without cancelling a successor. Acceptance cases are a permitted stop, a denied stop, and a delayed stop after the next turn starts. Stock Kandev provides a native Stop control. The public APIs for cancelling a plugin-managed input or execution have different targets and ownership rules.

**If voice should support ordinary non-admin users or remove prompt IDs:** extend user-scoped message admission to return a message or turn receipt the caller can read. A plugin could then correlate completion without editing the prompt text. This is a separate decision from rendering the coordinator launcher.

The reference preview remains available for comparing rich per-turn tool activity and native interruption. The plugin detects the optional host interruption capability at runtime. The test instance on port 24443 now includes that small host extension. The unmodified baseline described above remains the comparison point.
