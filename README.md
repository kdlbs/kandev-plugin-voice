# kandev-plugin-voice

Voice Mode adds three independent controls to Kandev. Open **Settings → Plugins → Voice Mode** to enable the modes you want and choose separate toolbar buttons or a combined menu.

- **Device dictation** uses browser speech or in-browser Whisper and inserts text at the cursor. In-browser Whisper processes audio locally after the first model download.
- **Cloud dictation** can stream an editable draft with GPT-Live-Transcribe or transcribe a recording through the configured server. Live transcription requires an existing task or Quick Chat session. Device dictation and recorded cloud dictation also work in supported creation forms.
- **Talk to agent** forwards voice requests to the selected task agent. Open **Available voice tools** in its settings card for the functions that the voice model can call.

Press the microphone once to start dictating. Finished phrases appear at the
caret. Pause as long as you like, and press the microphone again to stop.

### Shortcuts

| Mode | Default shortcut |
| --- | --- |
| Device dictation | `Cmd/Ctrl+Shift+M` |
| Cloud dictation | `Cmd/Ctrl+Shift+D` |
| Talk to agent | `Cmd/Ctrl+Shift+L` |

Change a shortcut in its mode’s settings card. On older Kandev hosts the card
links to the place to change it. Choose **Toggle** to press once to start and again to stop, or **Hold to
talk** to talk while you press and finish on release. If Device dictation is
off, its shortcut starts Cloud dictation. When you hold the shortcut for Talk
to agent, the call stays connected between presses.

You can start talking as soon as you hear the start sound. Live cloud dictation
keeps what you say while it connects, and inserts your last words after you
stop. **Send on release** (**Send when I stop** in toggle mode) also sends the
message. It is off by default.

### Words and commands

- Say **“Kandev, send”** or **“Kandev, envia”** as a separate phrase to submit
  the current draft. In Create Task this invokes the form’s normal submit action.
  “Can dev send”, a common transcription of the same words, also works.
- Add your own **Send phrase** of at least two words.
- Say **“Kandev, stop listening”** to turn off the microphone.
- On Kandev hosts that let plugins edit the draft, say **“Kandev, new line”**,
  **“Kandev, undo”** to take back the last phrase, or **“Kandev, clear”** to
  empty the draft. **“Kandev, undo”** also brings a cleared draft back. Undo
  never touches what you typed yourself.
- Add names and acronyms to **Vocabulary** so cloud dictation expects them.
- Under Cloud dictation, choose the **Languages** you speak or leave the list
  empty to detect them. **Speed and accuracy** applies to live dictation.

Vocabulary and languages go to OpenAI with each cloud dictation. The plugin
does not send them to a custom transcription URL.

With **Keep listening when I switch tasks** enabled, the microphone follows the active task or Create Task dialog without turning off. You can switch in the
middle of a sentence: what you said before the switch belongs to the task you
left, and the rest goes to the new one. If the old draft is no longer on screen,
its last words appear when you open that task again in the same tab. Browser
speech restarts at the switch and can miss a moment. Hiding the tab stops
listening. In Device and recorded dictation, hold mode and automatic submission
stay in one task.

![The composer while recording, the dictation button tinted and pulsing](docs/media/recording.png)

## Talk to an agent

This branch targets stock Kandev at commit `bb2b1dc45`. The plugin provides the launcher, call panel, captions, microphone mute, model selection, and Realtime connection.

1. As an administrator, open **Settings → Plugins → Voice Mode → OpenAI connection → OpenAI API key**.
   [Create an OpenAI API key](https://platform.openai.com/api-keys), paste it into
   **OpenAI API key** and save. Older Kandev hosts keep the form in **Installation settings**.
   Choose your conversation model and voice, then select **Test connection**. This checks OpenAI Realtime signaling without recording audio. Each administrator needs a successful test for the selected model before the call button appears. Retest after a plugin restart.
2. As an instance administrator, open an ordinary task chat or Quick Chat with an existing session. Select **Talk to agent** beside the dictation microphone and allow microphone access.
3. Speak an instruction. The plugin sends it to the agent while preserving your draft. The plugin uses a voice request ID to identify the answering turn. Current Kandev chat hides the ID from the displayed prompt.
4. Use the microphone button to mute yourself. End the call to disconnect. On a host with turn interruption enabled, say **“Stop the agent’s current turn”** to stop its work and keep talking. On older hosts, use Kandev’s native agent stop control.

For an editable prompt, enable **Cloud dictation**, choose **Live**, and select **Test transcription**. Start Cloud dictation from the composer and speak. Complete words appear at your cursor as GPT-Live-Transcribe processes the audio. Review or edit the draft, then click Send or say **“Kandev, send”** as a separate phrase. Pauses never submit the draft. Stop ends transcription and keeps the draft. Choose **Recorded** to transcribe clips through the configured server.

Turn off **Spoken replies** under **Talk to agent** to keep using the microphone and read agent replies in chat. Short conversational answers appear in the call panel. The setting applies to your next connection. Live instructions can still go directly to the agent. Use dictation for draft review before sending.

With that mode’s **Keep listening when I switch tasks** enabled, live dictation and calls stay connected when you switch tasks. Live dictation buffers your speech during the switch. A call checks that you can use the next task and deletes the previous conversation from the voice model first, so wait for **Listening** before speaking again. If OpenAI does not confirm, the plugin opens a new connection. Microphone mute carries over. In a call, unfinished speech is discarded, and submitted work and replies stay in the original task.

By default, live dictation also stays connected for ten minutes after you stop, so the next press starts at once. The microphone is off and no audio is sent in that time. OpenAI documents streaming transcription as billed by audio duration, but does not say explicitly how it treats an idle connection. Turn this off with **Keep connection ready** under **Cloud dictation**, or choose 1, 5, 10 or 30 minutes. Quick Chat does not follow task changes.

The browser streams microphone audio directly to OpenAI. When a request needs native work, the plugin sends the request through Kandev and returns the final response to the voice model. Voice calls can incur charges for both Realtime and the selected agent. See [stock-core integration findings](docs/stock-core/README.md) for limitations and the proposed host changes.

[OpenAI Realtime WebRTC setup](https://developers.openai.com/api/docs/guides/realtime-webrtc)

This plugin was extracted from kandev core, which shipped Voice Mode until the
composer capability and authenticated-webhook host APIs made a standalone
plugin possible.

## Engines

Three recognizers, picked automatically or chosen per user in
**Settings → Plugins → Voice Mode**:

| Engine               | Where the audio goes                          | Trade-off                                                                                  |
| -------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Browser speech       | The browser vendor's servers                  | Fastest, free, no download. Chromium only.                                                 |
| In-browser Whisper   | Nowhere: it stays on the device               | Fully private. Downloads a 40–240 MB model once, then a few seconds per recording.         |
| Server transcription | Your kandev server, which relays it to OpenAI | Most accurate, works in every browser. Needs an operator API key and is billed per minute. |

`Automatic` picks the first of those the browser can run, in that order. A
pinned engine that turns out to be unusable degrades the same way rather than
leaving a dead button.

## Setup

1. Install the plugin (Settings → Plugins → Install, or the tarball upload
   below). Source builds using public SDK **0.1.0** require kandev **v0.99.0**
   or newer, as declared by both SDK release records. Keep the leading `v` in
   the manifest so older installers also reject this archive safely.
2. Optional: save an **OpenAI API key** or a **Separate key for server dictation** to
   enable the server engine for everyone on the install. Without it, the two
   browser engines still work and no audio ever reaches your server.
3. Each user picks their language, recording style and auto-send under
   Settings → Plugins → Voice Mode. Those preferences are per-user, not shared.
   Open a mode’s card for its shortcut, hold to talk and automatic sending.

Kandev stores the installation keys in its encrypted vault. Plugin credentials
are private to the plugin and do not appear in Global Secrets. Kandev masks
saved keys when loading the settings form.

One shared key covers Realtime conversations and server dictation. Use **Advanced**
for separate keys or custom transcription. The custom URL receives audio and
the transcription key, falling back to the shared key when no dedicated key is set.
Only use an endpoint you trust. Browser speech and in-browser Whisper need no key.

### Test dictation

![Dictation settings and microphone test](docs/media/settings.png)

![Sample transcript in the mobile dictation test](docs/media/dictation-test-mobile.png)

Open **Device dictation** and choose a language and an engine. Automatic shows the engine it
will test. To check a specific local model, select **In-browser Whisper** and
choose Tiny, Base or Small. Select **Test dictation**, allow the microphone
and say a short phrase. Select **Stop & check** or wait ten seconds. Compare
the transcript with what you said. This test never submits a draft, executes
voice commands or switches to a different engine.

If the microphone is blocked, allow it in the browser's site settings.
Browser speech can fail even with permission if the browser's service is
unreachable. Whisper runs on-device after its initial model download.
**Talk to agent** contains the Realtime model,
voice and connection test.

The shortcuts are rebindable in each mode’s card under **Settings → Plugins →
Voice Mode**. They are among the few plugin bindings that fire while a
composer has focus (manifest `allow_in_editor`), because dictating into the field you are typing in is the
entire point.

### On a phone

The action stays beside the composer. On hosts with the Action API it uses the
host's touch target; the legacy fallback follows the host's existing button
geometry. Hold-to-talk becomes press-to-toggle on phones and coarse pointers.
The saved setting stays unchanged, so a docked keyboard restores hold-to-talk.

<img src="docs/media/recording-mobile.png" alt="The mobile composer while recording" width="420">

## Privacy and cost

- **Browser speech** streams audio to the browser vendor. Chromium sends it to
  Google.
- **In-browser Whisper** downloads model weights from the Hugging Face CDN on
  first use and then runs entirely offline. No audio leaves the device.
- **Server transcription** uploads the recording to this plugin's authenticated
  `transcribe` webhook, which relays it to OpenAI with the operator's key and
  returns only the text. The key never reaches the browser, the webhook rejects
  anonymous callers, and an upstream error is never echoed back to the page.
- Nothing is stored. The plugin keeps no recordings, no transcripts and no
  history; its only persisted data is your per-user preferences.

## Repository layout

```text
kandev-plugin-voice/
├── manifest.yaml         # id, capabilities, webhook, keybinding, config schema
├── server/               # Go: the transcribe webhook and the OpenAI relay
└── ui/
    ├── src/              # TypeScript: engines, composer action, settings page
    ├── build.mjs         # esbuild: bundle.js + whisper-worker.js
    └── plugin.css        # plugin-owned styling (see the note below)
```

The UI ships its own CSS rather than using kandev's Tailwind utilities:
Tailwind v4 only compiles classes it finds while scanning kandev's own sources,
so a utility that works today would break the moment kandev deletes its last
use of it.

## Development

Use Node 24, pnpm 10.34.5 and Go 1.26. The backend uses the public module
`github.com/kdlbs/kandev/pluginsdk v0.1.0`; frontend SDK types use
`@kdlbs/plugin-sdk` exactly `0.1.0`. Compilation, typechecking and unit tests
work in a standalone checkout without Kandev sources.

```bash
corepack prepare pnpm@10.34.5 --activate
make ui-install
make sdk-check
make check-format
make vet
make test
make typecheck
make build
```

`make sdk-check` runs the public compatibility checker from the frontend
project, where its pnpm lockfile and installed dependencies live:

```bash
cd ui
go run github.com/kdlbs/kandev/pluginsdk/cmd/kandev-sdk-check@v0.1.0 \
  --manifest ../manifest.yaml --frontend-sdk node_modules/@kdlbs/plugin-sdk
```

Go and npm share an independent SDK version; it is separate from the plugin
version and host release. For deliberate SDK upgrades, update both exact pins,
regenerate `go.sum` and `ui/pnpm-lock.yaml`, inspect both installed
`sdk-release.json` records, and use at least the highest SDK-wide
`min_kandev_version`. Preserve a supported manifest `api_version`. Rerun the
checker, tests, packaging and minimum-host smoke before committing the upgrade.

`make test` runs the actual Go and UI tests, package-verifier and release-floor
tests, and imports the built UI bundle into a disposable host fixture with fake
speech recognition. `make typecheck` checks frontend types. There are no recipe
subprojects in this repository.

### Packaging tools

Packaging still requires backend-owned `plugin-pack`. This is a separate input
from the public SDK dependencies. `.kandev-tooling-ref` pins its tested source
commit; include the root `pluginsdk/` directory because the backend module uses
it locally. A packaging checkout does not supply this plugin's SDK types.

```bash
git clone --filter=blob:none --no-checkout https://github.com/kdlbs/kandev.git /tmp/voice-kandev-tools
git -C /tmp/voice-kandev-tools sparse-checkout set apps/backend pluginsdk
git -C /tmp/voice-kandev-tools checkout "$(cat .kandev-tooling-ref)"
make verify-package-host KANDEV_TOOLING=/tmp/voice-kandev-tools/apps/backend
make verify-package KANDEV_TOOLING=/tmp/voice-kandev-tools/apps/backend
```

These targets run the compatibility checker before building, stage only the
manifest, binaries and three UI assets, and verify exact archive contents and
generated checksums. CI compilation/typechecking has no Kandev checkout;
packaging/release jobs explicitly check out only the pinned tooling sources.

### Real-host browser smoke

Use a disposable Kandev **v0.99.0** runtime and matching source commit
`f0e2e774cfe2df8a0d15e4c21dea7b48580e38fb`. The browser suite installs the
archive and checks task chat, Quick Chat, task creation and new-session controls
on desktop and Pixel 5. It covers pointer capture, focused shortcuts, busy and
permission states, microphone cancellation and re-enable cleanup. Browser
speech, microphone and Whisper worker APIs are fake; no provider credentials
or personal audio are needed.

```bash
# In a separate checkout of the exact minimum-host release:
(cd "$KANDEV_HOST_ROOT/apps" && corepack pnpm@9.15.9 install --frozen-lockfile)
(cd "$KANDEV_HOST_ROOT/apps/web" && corepack pnpm@9.15.9 run build:e2e)
make -C "$KANDEV_HOST_ROOT/apps/backend" build-mock-agent build-e2e-delivery-fixture build-e2e-send-now-fixture e2e-plugin-ui e2e-plugin-package
(cd "$KANDEV_HOST_ROOT/apps/web" && corepack pnpm@9.15.9 exec playwright install chromium)

# Extract the official v0.99.0 Linux x64 archive into a disposable directory.
export KANDEV_E2E_BIN=/path/to/disposable/runtime/bin/kandev
export VOICE_TMPDIR="$(mktemp -d /tmp/voice-v099.XXXXXX)"
export VOICE_PACKAGE_PATH="$PWD/$(make -s package-file)"
export VOICE_EXPECT_HOST_VERSION=v0.99.0
mkdir -p "$VOICE_TMPDIR/home" "$VOICE_TMPDIR/config" "$VOICE_TMPDIR/data" "$VOICE_TMPDIR/cache"
env -i PATH="$PATH" HOME="$VOICE_TMPDIR/home" \
  XDG_CONFIG_HOME="$VOICE_TMPDIR/config" XDG_DATA_HOME="$VOICE_TMPDIR/data" \
  XDG_CACHE_HOME="$VOICE_TMPDIR/cache" TMPDIR="$VOICE_TMPDIR" \
  PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}" \
  KANDEV_HOST_ROOT="$KANDEV_HOST_ROOT" KANDEV_E2E_BIN="$KANDEV_E2E_BIN" \
  KANDEV_SERVER_HOST=127.0.0.1 VOICE_TMPDIR="$VOICE_TMPDIR" \
  VOICE_PACKAGE_PATH="$VOICE_PACKAGE_PATH" VOICE_EXPECT_HOST_VERSION=v0.99.0 \
  VOICE_HOST_VARIANT=modern ui/e2e/run-host-smoke.sh
```

Set `KANDEV_HOST_ROOT` to the matching release-source checkout. The runner
stages its mock-agent fixture beside the disposable runtime, and verifies the
runtime version through `/health`. The clean child environment prevents inherited
launcher/version overrides from selecting another host. Keep `VOICE_TMPDIR` outside
`~/.kandev/tasks`, which the host excludes from task repositories. The retained
legacy and below-minimum fixtures are diagnostic paths; the migrated package
requires v0.99.0 and must not be installed on the former v0.88.0 minimum.

Exact migration validation commands and results are recorded in
[docs/sdk-migration-validation.md](docs/sdk-migration-validation.md).

## Package and release

Use `make verify-package-host` for a local host archive. Use `make
verify-package` for the full platform archive. Both commands build the UI and
check the exact package contents and checksums.

Install an archive into a **disposable** Kandev instance:

```bash
curl -F package=@kandev-plugin-voice-0.11.0.tar.gz \
  http://localhost:8080/api/plugins/install
```

Kandev rejects a second install with the same plugin ID and version. Uninstall
the plugin before you reinstall that package.

To publish a release, run the `release` workflow from `main`. Select a version
bump and keep `dry_run` false. The workflow checks the UI, Go backend and full
package before it commits release metadata and a version tag.

The workflow also accepts a pushed `vMAJOR.MINOR.PATCH` tag. It checks that the
tag, manifest, Makefile and package versions match before it creates a release.

## Troubleshooting

If the browser cannot access the microphone, open Kandev over HTTPS or use
`http://localhost`. Browsers do not allow microphone access from an insecure
page.

If Server Whisper is unavailable, ask a Kandev operator to set the OpenAI API
key in the plugin's operator settings. The browser engines do not need this key.

## License

MIT. See [LICENSE](LICENSE).

### Personal usage and costs

On hosts with the cost estimates API, open **Usage and costs** in Voice Mode settings
to see your estimates. **Track my voice usage** is on by default. If you saved Voice Mode
settings in an earlier version, your saved choice stays, which is off unless you turned it on. Today, Last 7 days,
This month, and All time use UTC. Clear history removes your estimates across tasks.
Disabling tracking stops new entries and keeps history.

The plugin saves identifiers, model, date, duration and estimated amounts in Kandev.
Accounting stores no prompts, transcripts, or recordings. Session Cost can include
your estimates alongside the agent's charges. Settings tests and abandoned creation
forms stay personal. Successful task creation associates its charges with the task.
Each connection or recording keeps its original task and session when you switch.

The estimates use OpenAI list prices at capture time. Live transcription uses elapsed
unmuted streaming time, recorded dictation uses clip duration, and Realtime uses response
token counts including cached input. Interruptions, late responses, network failures,
provider discounts and rounding can change the final bill. Unknown rates are unpriced.
No OpenAI organization reporting key is needed.

Recorded cloud dictation uses `gpt-transcribe`. OpenAI retires `whisper-1` on
26 February 2027. Voice Mode settings show a notice if **Server dictation model**
is still set to it.
