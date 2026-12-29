import { createServer } from "node:http";
const PLUGIN_ID = "kandev-plugin-voice";
const SETTINGS_PATH = `/api/plugins/${PLUGIN_ID}/user-state/instance/global/voice-mode`;
const PACKAGE_PATH = process.env.VOICE_PACKAGE_PATH;

const webSpeechSettings = {
  enabled: true,
  engine: "webSpeech",
  language: "en-US",
  deviceMode: "toggle",
  deviceAutoSend: false,
  whisperWebModel: "tiny",
};

const whisperSettings = {
  ...webSpeechSettings,
  engine: "whisperWeb",
};

const FAKE_APIS = () => {
  const target = window as any;
  const state: any = {
    speech: [],
    mediaDeferred: false,
    resolveMedia: null,
    trackStops: 0,
    recorderStarts: 0,
    workerInstances: [],
    holdWhisperReady: false,
  };
  target.__voiceE2E = state;

  class FakeSpeechRecognition {
    lang = "";
    continuous = false;
    interimResults = false;
    maxAlternatives = 1;
    onresult: ((event: unknown) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    onend: (() => void) | null = null;

    constructor() {
      state.speech.push(this);
    }

    start() {}

    stop() {
      state.speechStopCalls = (state.speechStopCalls ?? 0) + 1;
    }

    abort() {
      state.speechAbortCalls = (state.speechAbortCalls ?? 0) + 1;
    }

    emit(text: string) {
      const result = { isFinal: true, 0: { transcript: text }, length: 1 };
      this.onresult?.({ resultIndex: 0, results: [result] });
    }

    finish() {
      this.onend?.();
    }
  }

  Object.defineProperty(window, "SpeechRecognition", {
    configurable: true,
    value: FakeSpeechRecognition,
  });

  const makeStream = () => {
    // Pause detection listens to the stream, so it has to carry real sound.
    const context = new AudioContext();
    const tone = context.createOscillator();
    const output = context.createMediaStreamDestination();
    tone.connect(output);
    tone.start();
    const track = output.stream.getTracks()[0]!;
    const stop = track.stop.bind(track);
    track.stop = () => {
      state.trackStops += 1;
      stop();
    };
    return output.stream;
  };
  Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
    configurable: true,
    value: () => {
      if (state.mediaDeferred) {
        return new Promise((resolve) => {
          state.resolveMedia = () => resolve(makeStream());
        });
      }
      return Promise.resolve(makeStream());
    },
  });

  const wavBytes = (() => {
    const samples = 16000;
    const bytes = new ArrayBuffer(44 + samples * 2);
    const view = new DataView(bytes);
    const write = (offset: number, value: string) => {
      for (let index = 0; index < value.length; index += 1) {
        view.setUint8(offset + index, value.charCodeAt(index));
      }
    };
    write(0, "RIFF");
    view.setUint32(4, 36 + samples * 2, true);
    write(8, "WAVE");
    write(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, 16000, true);
    view.setUint32(28, 32000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    write(36, "data");
    view.setUint32(40, samples * 2, true);
    // Silent recordings are never transcribed.
    for (let index = 0; index < samples; index += 1) {
      view.setInt16(44 + index * 2, Math.sin(index / 5) * 8000, true);
    }
    return new Uint8Array(bytes);
  })();

  class FakeMediaRecorder extends EventTarget {
    static isTypeSupported(type: string) {
      return type === "audio/wav";
    }

    state = "inactive";
    mimeType = "audio/wav";

    start() {
      this.state = "recording";
      state.recorderStarts += 1;
    }

    stop() {
      this.state = "inactive";
      this.dispatchEvent(
        new BlobEvent("dataavailable", {
          data: new Blob([wavBytes], { type: this.mimeType }),
        }),
      );
      this.dispatchEvent(new Event("stop"));
    }
  }
  Object.defineProperty(window, "MediaRecorder", {
    configurable: true,
    value: FakeMediaRecorder,
  });

  class FakeWorker extends EventTarget {
    constructor(readonly url: string) {
      super();
      state.workerInstances.push(this);
    }

    postMessage(message: any) {
      if (message.type === "init") {
        queueMicrotask(() =>
          this.send({ type: "progress", stage: "download", progress: 42 }),
        );
        if (!state.holdWhisperReady) {
          queueMicrotask(() => this.send({ type: "ready" }));
        }
      } else if (message.type === "transcribe") {
        queueMicrotask(() =>
          this.send({ type: "result", text: "FAKE WHISPER RESULT" }),
        );
      }
    }

    send(data: unknown) {
      this.dispatchEvent(new MessageEvent("message", { data }));
    }

    terminate() {}
  }
  const NativeWorker = window.Worker;
  window.Worker = new Proxy(NativeWorker, {
    construct(Target, args: [string | URL, WorkerOptions?]) {
      if (String(args[0]).includes("whisper-worker.js")) {
        return new FakeWorker(String(args[0]));
      }
      return Reflect.construct(Target, args);
    },
  });
  state.releaseWhisper = () => {
    state.holdWhisperReady = false;
    for (const worker of state.workerInstances) worker.send({ type: "ready" });
  };
};

function registerVoiceActionTests(test: any, expect: any) {
  if (process.env.VOICE_EXPECT_HOST_VERSION) {
    test(`reports the expected host version ${process.env.VOICE_EXPECT_HOST_VERSION}`, async ({ apiClient }: any) => {
      const health = await apiClient.rawRequest("GET", "/health");
      expect(health.ok).toBe(true);
      expect((await health.json()).version).toBe(process.env.VOICE_EXPECT_HOST_VERSION);
    });
  }

  function selectProjectPage(testPage: any, voiceMobilePage: any, testInfo: any) {
    return testInfo.project.name === "mobile-chrome" ? voiceMobilePage : testPage;
  }

  test.describe("Voice composer action against a real Kandev host", () => {
    test.beforeEach(async ({ testPage, voiceMobilePage }: any, testInfo: any) => {
      const page = selectProjectPage(testPage, voiceMobilePage, testInfo);
      await page.addInitScript(FAKE_APIS);
    });

    test.afterEach(async ({ apiClient }: any) => {
      await apiClient
        .rawRequest("DELETE", `/api/plugins/${PLUGIN_ID}`)
        .catch(() => undefined);
    });

    async function installVoice(
      testPage: any,
      apiClient: any,
      settings = webSpeechSettings,
    ) {
      if (!PACKAGE_PATH)
        throw new Error(
          "VOICE_PACKAGE_PATH must point at the built Voice package",
        );
      await testPage.goto("/settings/plugins");
      await testPage.getByTestId("install-plugin-trigger").click();
      await expect(testPage.getByTestId("install-plugin-dialog")).toBeVisible();
      await testPage.getByTestId("install-plugin-tab-upload").click();
      await testPage
        .getByTestId("install-plugin-file-input")
        .setInputFiles(PACKAGE_PATH);
      await testPage.getByTestId("install-plugin-upload-submit").click();
      await expect(testPage.getByTestId("install-plugin-dialog")).toBeHidden({
        timeout: 30_000,
      });
      await expect(testPage.getByTestId(`plugin-row-${PLUGIN_ID}`)).toBeVisible(
        { timeout: 30_000 },
      );

      const saved = await apiClient.rawRequest("PUT", SETTINGS_PATH, {
        value: settings,
      });
      if (!saved.ok) {
        throw new Error(
          `Saving Voice E2E settings failed (${saved.status}): ${await saved.text()}`,
        );
      }
    }

    async function createTask(
      testPage: any,
      apiClient: any,
      seedData: any,
      title: string,
    ) {
      const task = await apiClient.createTaskWithAgent(
        seedData.workspaceId,
        title,
        seedData.agentProfileId,
        {
          description: "/e2e:simple-message",
          workflow_id: seedData.workflowId,
          workflow_step_id: seedData.startStepId,
          repository_ids: [seedData.repositoryId],
        },
      );
      if (!task.session_id) throw new Error("Voice E2E task has no session id");
      await expect
        .poll(
          async () => {
            const { sessions } = await apiClient.listTaskSessions(task.id);
            return sessions.find((session: any) => session.id === task.session_id)?.state;
          },
          {
            timeout: 30_000,
            message: "Voice mock session should finish before composer interaction",
          },
        )
        .toBe("WAITING_FOR_INPUT");
      await testPage.goto(`/t/${task.id}`);
      const chat = testPage
        .locator('[data-testid="session-chat"]:visible')
        .first();
      const editor = chat
        .locator('.tiptap.ProseMirror[contenteditable="true"]')
        .first();
      await expect(editor).toBeVisible({ timeout: 30_000 });
      await expect(editor).toBeEditable({ timeout: 30_000 });
      return { task, chat, editor };
    }

    async function openQuickChat(testPage: any, touch: boolean) {
      if (touch) {
        const navigationTrigger = testPage.getByTestId("app-nav-trigger");
        if (
          (await navigationTrigger.count()) > 0 &&
          (await navigationTrigger.isVisible().catch(() => false))
        ) {
          await navigationTrigger.tap();
        }
        await testPage.getByTestId("mobile-quick-chat-button").tap();
      } else {
        await testPage.keyboard.press("Control+Shift+q");
      }
      const dialog = testPage.getByRole("dialog", { name: "Quick Chat" });
      await expect(dialog).toBeVisible({ timeout: 15_000 });
      const setup = dialog.getByTestId("quick-chat-setup");
      if (!(await setup.isVisible().catch(() => false))) {
        await dialog.getByTestId("quick-chat-add-menu-trigger").click();
        await testPage.getByTestId("quick-chat-new-agent").click();
      }
      await expect(setup).toBeVisible();
      const selector = dialog.getByTestId("agent-profile-selector");
      if ((await selector.innerText()).includes("Select agent")) {
        await selector.click();
        await testPage.getByRole("option").first().click();
      }
      // Newer hosts expose the same composer-action contract while writing
      // Quick Chat's opening prompt. Older supported hosts may only expose
      // the active-session slot, so keep that path optional on the legacy run.
      const openingButton = dialog.getByTestId("voice-plugin-button");
      if (process.env.VOICE_EXPECT_ACTION_API === "action") {
        await expectActionPathAndGeometry(openingButton, "quick-chat", touch);
        await exerciseAction(
          testPage,
          openingButton,
          dialog.getByTestId("task-description-input"),
          touch,
          "quick-chat opening",
        );
      }
      const legacyStart = dialog.getByTestId("quick-chat-start");
      if (await legacyStart.count()) {
        await legacyStart.click();
      } else {
        await dialog
          .getByTestId("task-description-input")
          .fill("Please get ready for my next question.");
        const send = dialog.getByTestId("quick-chat-send");
        await expect(send).toBeEnabled({ timeout: 10_000 });
        await send.click();
      }
      const editor = dialog
        .locator('.tiptap.ProseMirror[contenteditable="true"]:visible')
        .first();
      await expect(editor).toBeVisible({ timeout: 20_000 });
      await expect(
        dialog.getByTestId("submit-message-button").first(),
      ).toBeEnabled({ timeout: 30_000 });
      return { dialog, editor };
    }

    /** Newer hosts keep the phone composer's plugin actions behind a menu. */
    async function revealTools(page: any, scope: any, touch: boolean) {
      if (!touch) return;
      const more = scope.getByTestId("phone-composer-more");
      const button = page.getByTestId("voice-plugin-button").filter({ visible: true });
      if ((await more.count()) && !(await button.count())) await more.first().tap();
    }

    async function openNewSession(testPage: any, touch: boolean) {
      if (touch) {
        await testPage.getByTestId("mobile-sessions-pill").tap();
        await testPage.getByTestId("mobile-launch-session").tap();
      } else {
        await testPage.getByTestId("dockview-add-panel-btn").first().click();
        await testPage.getByTestId("new-session-button").click();
      }
      const dialog = testPage
        .getByRole("dialog")
        .filter({ hasText: "New agent in" });
      await expect(dialog).toBeVisible();
      return dialog;
    }

    async function expectActionPathAndGeometry(
      button: any,
      surface: string,
      touch: boolean,
      expectedPluginSurface = surface,
    ) {
      await expect(button).toBeVisible();
      await expect(button).toHaveAttribute("type", "button");
      await expect(button).toHaveAttribute("aria-label", "Start dictation");
      const path = await button.getAttribute("data-slot");
      if (process.env.VOICE_EXPECT_ACTION_API === "action") {
        expect(path).toBe("surface-action");
        await expect(button).toHaveAttribute("data-surface", "composer");
      } else {
        expect(path).not.toBe("surface-action");
        await expect(button).toHaveClass(/kv-btn/);
      }

      const [box, iconBox, wrapper] = await Promise.all([
        button.boundingBox(),
        button.locator("svg").first().boundingBox(),
        button.evaluate((element: HTMLElement) =>
          element.closest(".kv-action")?.getAttribute("data-surface"),
        ),
      ]);
      if (process.env.VOICE_EXPECT_ACTION_API === "action") {
        expect(wrapper).toBe(expectedPluginSurface);
      } else {
        expect(wrapper).toBe(expectedPluginSurface);
      }
      expect(box).not.toBeNull();
      expect(iconBox).not.toBeNull();
      expect(iconBox!.width).toBeCloseTo(16, 0);
      expect(iconBox!.height).toBeCloseTo(16, 0);
      const expectedSize = touch
        ? process.env.VOICE_EXPECT_ACTION_API === "action"
          ? 44
          : 40
        : 28;
      expect(box!.width).toBeCloseTo(expectedSize, 0);
      expect(box!.height).toBeCloseTo(expectedSize, 0);
    }

    async function speechCount(testPage: any) {
      return testPage.evaluate(() => (window as any).__voiceE2E.speech.length);
    }

    async function finishSpeech(testPage: any, index: number, text: string) {
      await testPage.evaluate(
        ({ index, text }: { index: number; text: string }) => {
          const recognition = (window as any).__voiceE2E.speech[index];
          recognition?.emit(text);
          recognition?.finish();
        },
        { index, text },
      );
    }

    async function exerciseAction(
      testPage: any,
      button: any,
      editor: any,
      touch: boolean,
      surface: string,
    ) {
      await editor.fill("VOICE PREFIX ");
      const before = await speechCount(testPage);
      if (touch) {
        await button.tap();
      } else {
        await button.focus();
        await button.press("Space");
      }
      await expect(button).toHaveAttribute("data-state", "recording");
      const activeSpeech = before;
      expect(await speechCount(testPage)).toBe(before + 1);
      if (touch) {
        await button.tap();
      } else {
        await button.press("Space");
      }
      await finishSpeech(testPage, activeSpeech, `VOICE ${surface} RESULT`);
      await expect(button).toHaveAttribute("data-state", "idle");
      if (
        await editor.evaluate(
          (element: HTMLElement) => element.tagName === "TEXTAREA",
        )
      ) {
        await expect(editor).toHaveValue(
          new RegExp(`VOICE PREFIX VOICE ${surface} RESULT`),
        );
      } else {
        await expect(editor).toContainText(`VOICE ${surface} RESULT`);
      }
    }

    test("relays transcription through the SDK subprocess and preserves settings across restart", async ({
      testPage,
      voiceMobilePage,
      apiClient,
      backend,
    }: any, testInfo: any) => {
      const page = selectProjectPage(testPage, voiceMobilePage, testInfo);
      await installVoice(page, apiClient);
      await page.goto(`/settings/plugins/${PLUGIN_ID}`);
      await expect(page.getByTestId("voice-plugin-settings")).toBeVisible();
      const enabled = page.getByTestId("voice-plugin-enabled");
      await expect(enabled).toBeChecked();
      await enabled.click();
      await expect.poll(async () => {
        const saved = await apiClient.rawRequest("GET", SETTINGS_PATH);
        return (await saved.json()).value.enabled;
      }).toBe(false);
      await enabled.click();
      await expect.poll(async () => {
        const saved = await apiClient.rawRequest("GET", SETTINGS_PATH);
        return (await saved.json()).value.enabled;
      }).toBe(true);

      const webhookPath = `/api/plugins/${PLUGIN_ID}/webhooks/transcribe`;
      const probe = await apiClient.rawRequest("POST", webhookPath);
      expect(probe.status).toBe(503);
      expect(await probe.json()).toEqual({ error: "voice transcription is not configured" });
      expect((await apiClient.rawRequest("GET", webhookPath)).status).toBe(405);

      let receivedAuthorization: string | undefined;
      let receivedBody = "";
      const upstream = createServer(async (request, response) => {
        receivedAuthorization = request.headers.authorization;
        for await (const chunk of request) receivedBody += chunk.toString();
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ text: "SDK relay smoke transcript" }));
      });
      await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
      try {
        const address = upstream.address() as { port: number };
        const config = await apiClient.rawRequest("PATCH", `/api/plugins/${PLUGIN_ID}`, {
          config: {
            openai_api_key: "voice-smoke-fixture-key",
            openai_base_url: `http://127.0.0.1:${address.port}/transcriptions`,
          },
        });
        expect(config.ok).toBe(true);
        await expect.poll(async () => (await apiClient.rawRequest("POST", webhookPath)).status).toBe(400);
        const masked = await apiClient.rawRequest("GET", `/api/plugins/${PLUGIN_ID}/config`);
        expect(await masked.text()).not.toContain("voice-smoke-fixture-key");

        const audio = new FormData();
        audio.append("audio", new Blob(["fixture audio"], { type: "audio/wav" }), "smoke.wav");
        const transcript = await fetch(`${backend.baseUrl}${webhookPath}`, { method: "POST", body: audio });
        expect(transcript.status).toBe(200);
        expect(await transcript.json()).toEqual({ text: "SDK relay smoke transcript" });
        expect(receivedAuthorization).toBe("Bearer voice-smoke-fixture-key");
        expect(receivedBody).toContain("smoke.wav");

        expect((await apiClient.rawRequest("POST", `/api/plugins/${PLUGIN_ID}/disable`)).ok).toBe(true);
        expect((await apiClient.rawRequest("POST", `/api/plugins/${PLUGIN_ID}/enable`)).ok).toBe(true);
        const saved = await apiClient.rawRequest("GET", SETTINGS_PATH);
        expect((await saved.json()).value).toMatchObject(webSpeechSettings);
        await expect.poll(async () => (await apiClient.rawRequest("POST", webhookPath)).status).toBe(400);
      } finally {
        await new Promise<void>((resolve, reject) => upstream.close((error) => error ? reject(error) : resolve()));
      }
    });

    test("uses one correctly sized action in task chat, Quick Chat, task creation, and new-session", async ({
      testPage,
      voiceMobilePage,
      apiClient,
      seedData,
    }: any, testInfo: any) => {
      testPage = selectProjectPage(testPage, voiceMobilePage, testInfo);
      test.setTimeout(180_000);
      const touch = testInfo.project.name === "mobile-chrome";
      await installVoice(testPage, apiClient);

      // Launch Quick Chat before opening a task so the host gives it an
      // independent quick-chat composer identity.
      await testPage.goto("/");
      const { dialog: quickDialog, editor: quickEditor } = await openQuickChat(
        testPage,
        touch,
      );
      const quickButton = quickDialog.getByTestId("voice-plugin-button");
      // Current Quick Chat sessions are task-backed; the host reports their
      // composer surface as task-chat while keeping the composer session ID
      // distinct for stale-result fencing.
      await expectActionPathAndGeometry(
        quickButton,
        "quick-chat",
        touch,
        "task-chat",
      );
      await exerciseAction(
        testPage,
        quickButton,
        quickEditor,
        touch,
        "quick-chat",
      );

      const { task, chat, editor } = await createTask(
        testPage,
        apiClient,
        seedData,
        `Voice host smoke ${testInfo.project.name}`,
      );
      const taskButton = chat.getByTestId("voice-plugin-button");
      await expectActionPathAndGeometry(taskButton, "task-chat", touch);
      await exerciseAction(testPage, taskButton, editor, touch, "task-chat");

      await testPage.goto("/");
      if (touch) {
        await testPage.getByTestId("mobile-fab").tap();
      } else {
        await testPage.getByTestId("create-task-button").first().click();
      }
      const createDialog = testPage.getByTestId("create-task-dialog");
      const description = createDialog.getByTestId("task-description-input");
      const createButton = createDialog.getByTestId("voice-plugin-button");
      await expect(description).toBeVisible();
      await expectActionPathAndGeometry(createButton, "task-create", touch);
      await exerciseAction(
        testPage,
        createButton,
        description,
        touch,
        "task-create",
      );
      await createDialog
        .getByRole("button", { name: "Cancel", exact: true })
        [touch ? "tap" : "click"]();
      await expect(createDialog).toBeHidden();

      await testPage.goto(`/t/${task.id}`);
      await testPage
        .locator('[data-testid="session-chat"]:visible')
        .first()
        .waitFor();
      const launchDialog = await openNewSession(testPage, touch);
      const newSessionDescription = launchDialog.getByTestId(
        "task-description-input",
      );
      const newSessionButton = launchDialog.getByTestId("voice-plugin-button");
      await expect(newSessionDescription).toBeVisible();
      await expectActionPathAndGeometry(newSessionButton, "new-session", touch);
      await exerciseAction(
        testPage,
        newSessionButton,
        newSessionDescription,
        touch,
        "new-session",
      );
    });

    test("delivers dictation into the task chat composer on the legacy host", async ({
      testPage,
      voiceMobilePage,
      apiClient,
      seedData,
    }: any, testInfo: any) => {
      testPage = selectProjectPage(testPage, voiceMobilePage, testInfo);
      const touch = testInfo.project.name === "mobile-chrome";
      await installVoice(testPage, apiClient);
      const { chat, editor } = await createTask(
        testPage,
        apiClient,
        seedData,
        "Voice legacy delivery",
      );
      const button = chat.getByTestId("voice-plugin-button");
      await expectActionPathAndGeometry(button, "task-chat", touch);
      await editor.fill("VOICE PREFIX ");
      const before = await speechCount(testPage);
      if (touch) await button.tap();
      else {
        await button.focus();
        await button.press("Space");
      }
      await expect(button).toHaveAttribute("data-state", "recording");
      if (touch) await button.tap();
      else await button.press("Space");
      await finishSpeech(testPage, before, "VOICE TASK CHAT RESULT");
      await expect(editor).toContainText("VOICE TASK CHAT RESULT");
    });

    test("uses real pointer capture for hold-to-talk and stops on release, cancel, and lost capture", async ({
      testPage,
      voiceMobilePage,
      apiClient,
      seedData,
    }: any, testInfo: any) => {
      testPage = selectProjectPage(testPage, voiceMobilePage, testInfo);
      test.skip(
        testInfo.project.name === "mobile-chrome",
        "phones use the touch toggle fallback",
      );
      await installVoice(testPage, apiClient, {
        ...webSpeechSettings,
        deviceMode: "hold",
      });
      const { chat } = await createTask(
        testPage,
        apiClient,
        seedData,
        "Voice pointer capture",
      );
      const button = chat.getByTestId("voice-plugin-button");
      await expectActionPathAndGeometry(button, "task-chat", false);
      await button.evaluate((element: HTMLElement) => {
        element.addEventListener(
          "pointerdown",
          (event) =>
            ((window as any).__voiceE2E.lastPointerId = event.pointerId),
          { capture: true },
        );
      });
      const box = await button.boundingBox();
      if (!box) throw new Error("Voice action has no hit target");
      const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

      await testPage.mouse.move(center.x, center.y);
      await testPage.mouse.down();
      await expect(button).toHaveAttribute("data-state", "recording");
      const pointerHeld = await button.evaluate((element: HTMLElement) => {
        const pointerId = (window as any).__voiceE2E.lastPointerId;
        return element.hasPointerCapture(pointerId);
      });
      expect(pointerHeld).toBe(true);
      let index = (await speechCount(testPage)) - 1;
      await testPage.mouse.up();
      await finishSpeech(testPage, index, "VOICE POINTER RELEASE");
      await expect(button).toHaveAttribute("data-state", "idle");

      await testPage.mouse.move(center.x, center.y);
      await testPage.mouse.down();
      await expect(button).toHaveAttribute("data-state", "recording");
      index = (await speechCount(testPage)) - 1;
      await button.evaluate((element: HTMLElement) => {
        const pointerId = (window as any).__voiceE2E.lastPointerId;
        element.dispatchEvent(
          new PointerEvent("pointercancel", { bubbles: true, pointerId }),
        );
      });
      await finishSpeech(testPage, index, "");
      await expect(button).toHaveAttribute("data-state", "idle");
      await testPage.mouse.up();

      await testPage.mouse.move(center.x, center.y);
      await testPage.mouse.down();
      await expect(button).toHaveAttribute("data-state", "recording");
      index = (await speechCount(testPage)) - 1;
      await button.evaluate((element: HTMLElement) => {
        const pointerId = (window as any).__voiceE2E.lastPointerId;
        element.releasePointerCapture(pointerId);
      });
      await finishSpeech(testPage, index, "");
      await expect(button).toHaveAttribute("data-state", "idle");
      await testPage.mouse.up();
    });

    test("routes the dictation shortcut to the focused composer and delivers only there", async ({
      testPage,
      voiceMobilePage,
      apiClient,
      seedData,
    }: any, testInfo: any) => {
      testPage = selectProjectPage(testPage, voiceMobilePage, testInfo);
      test.skip(
        testInfo.project.name === "mobile-chrome",
        "mobile coverage uses touch activation",
      );
      await installVoice(testPage, apiClient);
      const { chat, editor: taskEditor } = await createTask(
        testPage,
        apiClient,
        seedData,
        "Voice focus target",
      );
      const taskButton = chat.getByTestId("voice-plugin-button");
      const { dialog, editor: quickEditor } = await openQuickChat(
        testPage,
        false,
      );
      const quickButton = dialog.getByTestId("voice-plugin-button");

      await taskEditor.fill("TASK DRAFT");
      await quickEditor.fill("QUICK CHAT DRAFT");
      const before = await speechCount(testPage);
      await quickEditor.focus();
      await testPage.keyboard.press("Control+Shift+m");
      await expect(quickButton).toHaveAttribute("data-state", "recording");
      await expect(taskButton).toHaveAttribute("data-state", "idle");
      await testPage.keyboard.press("Control+Shift+m");
      await finishSpeech(testPage, before, "QUICK CHAT ONLY");

      await expect(quickEditor).toContainText("QUICK CHAT ONLY");
      await expect(taskEditor).not.toContainText("QUICK CHAT ONLY");
    });

    test("reports permission and model-download busy states without label-driven overflow", async ({
      testPage,
      voiceMobilePage,
      apiClient,
      seedData,
    }: any, testInfo: any) => {
      testPage = selectProjectPage(testPage, voiceMobilePage, testInfo);
      test.setTimeout(120_000);
      const touch = testInfo.project.name === "mobile-chrome";
      await installVoice(testPage, apiClient, whisperSettings);
      const { chat, editor } = await createTask(
        testPage,
        apiClient,
        seedData,
        "Voice model loading",
      );
      await revealTools(testPage, chat, touch);
      const button = testPage.getByTestId("voice-plugin-button").filter({ visible: true });
      await expectActionPathAndGeometry(button, "task-chat", touch);
      await testPage.evaluate(() => {
        const state = (window as any).__voiceE2E;
        state.mediaDeferred = true;
        state.holdWhisperReady = true;
      });

      if (touch) await button.tap();
      else await button.press("Enter");
      await expect(button).toHaveAttribute("data-state", "requesting");
      await expect(button).toHaveAccessibleName(
        "Requesting microphone permission",
      );
      await expect(button).toBeDisabled();
      const permissionBox = await button.boundingBox();
      expect(permissionBox).not.toBeNull();
      const expectedSize = touch
        ? process.env.VOICE_EXPECT_ACTION_API === "action"
          ? 44
          : 40
        : 28;
      // An active mode shows its label, so only the height stays fixed.
      expect(permissionBox!.height).toBeCloseTo(expectedSize, 0);

      await testPage.evaluate(() => (window as any).__voiceE2E.resolveMedia());
      await expect(button).toHaveAttribute("data-state", "recording");
      if (touch) await button.tap();
      else await button.press("Enter");

      const download = testPage.getByTestId("voice-plugin-model-load");
      await expect(download).toBeVisible({ timeout: 15_000 });
      await expect(download).toContainText("42%");
      await expect(button).toHaveAccessibleName("Transcribing dictation");
      await expect(button).toBeDisabled();
      const downloadingBox = await button.boundingBox();
      expect(downloadingBox).not.toBeNull();
      expect(downloadingBox!.height).toBeCloseTo(permissionBox!.height, 0);
      expect(downloadingBox!.width).toBeLessThan(260);
      if (process.env.VOICE_EXPECT_ACTION_API === "action") {
        await expect(button).toHaveAttribute("aria-busy", "true");
      }

      await testPage.evaluate(() =>
        (window as any).__voiceE2E.releaseWhisper(),
      );
      await expect(button).toHaveAttribute("data-state", "idle", {
        timeout: 30_000,
      });
      await expect(editor).toContainText("FAKE WHISPER RESULT", {
        timeout: 30_000,
      });
      await expect(download).toBeHidden();
    });

    test("changes a shortcut inside its mode card", async ({ testPage, voiceMobilePage, apiClient }: any, testInfo: any) => {
      const page = selectProjectPage(testPage, voiceMobilePage, testInfo);
      test.skip(process.env.VOICE_EXPECT_ACTION_API !== "action", "needs a host that places shortcut recorders");
      const touch = testInfo.project.name === "mobile-chrome";
      await installVoice(page, apiClient, { ...webSpeechSettings, cloudEnabled: true } as typeof webSpeechSettings);
      await page.goto(`/settings/plugins/${PLUGIN_ID}`);
      for (const mode of ["Device dictation", "Cloud dictation", "Talk to agent"]) {
        const card = page.getByRole("button", { name: `${mode} settings` });
        await expect(card).toBeEnabled();
        await card[touch ? "tap" : "click"]();
      }
      await expect(page.getByTestId("voice-plugin-settings")).toBeVisible();
      if (!touch) {
        const editor = page.getByTestId("voice-shortcut-device-editor");
        const recorder = editor.locator('[data-testid^="shortcut-recorder-"]');
        await expect(recorder).toBeVisible();
        await expect(page.getByTestId("plugin-shortcuts-card")).toHaveCount(0);
        await recorder.click();
        await page.keyboard.press("Control+Shift+y");
        await expect(recorder).toContainText("Y");
      }
      const press = touch ? "tap" : "click";
      const period = page.getByTestId("voice-keep-ready");
      await expect(period).toContainText("10 minutes");
      await period[press]();
      await expect(page.getByRole("option")).toHaveText([/^1 minute /, /^5 minutes /, /^10 minutes /, /^30 minutes /]);
      await page.getByRole("option", { name: "5 minutes after use" })[press]();
      await expect(period).toContainText("5 minutes");
      await page.screenshot({ path: testInfo.outputPath("settings.png"), fullPage: true });
      const stayConnected = page.getByRole("switch", { name: "Keep connection ready" });
      await stayConnected[press]();
      await expect(period).toHaveCount(0);
      await stayConnected[press]();
      await expect(period).toContainText("5 minutes");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });

    test("edits the draft by voice and keeps listening through a task switch", async ({
      testPage, voiceMobilePage, apiClient, seedData,
    }: any, testInfo: any) => {
      testPage = selectProjectPage(testPage, voiceMobilePage, testInfo);
      test.skip(process.env.VOICE_EXPECT_ACTION_API !== "action", "needs a host with draft commands");
      test.skip(testInfo.project.name === "mobile-chrome", "switches through the desktop sidebar");
      await installVoice(testPage, apiClient);
      const second = await createTask(testPage, apiClient, seedData, "Voice switch second");
      const first = await createTask(testPage, apiClient, seedData, "Voice switch first");
      const speak = (index: number, text: string, end = false) => testPage.evaluate(
        ({ index, text, end }: { index: number; text: string; end: boolean }) => {
          const recognition = (window as any).__voiceE2E.speech[index];
          recognition.emit(text);
          if (end) recognition.finish();
        }, { index, text, end });
      const start = await speechCount(testPage);
      await first.chat.getByTestId("voice-plugin-button").click();
      await expect.poll(() => speechCount(testPage)).toBe(start + 1);
      const text = () => first.editor.evaluate((element: HTMLElement) => element.innerText.replace(/\n+/g, "\n").trim());
      await speak(start, "First line");
      await speak(start, "Can dev new line");
      await speak(start, "second line");
      await expect.poll(text).toBe("First line\nsecond line");
      await speak(start, "Kandev, undo");
      await expect.poll(text).toBe("First line");
      await speak(start, "Kandev, clear");
      await expect.poll(text).toBe("");
      await speak(start, "Kandev, undo");
      await expect.poll(text).toBe("First line");

      await testPage.getByTestId("sidebar-task-item").filter({ hasText: "Voice switch second" }).first().click();
      const chat = testPage.locator('[data-testid="session-chat"]:visible').first();
      await expect(testPage).toHaveURL(new RegExp(second.task.id));
      await expect(chat.getByTestId("voice-plugin-button")).toHaveAttribute("data-state", "recording");
      // The browser finishes the last phrase only after the switch.
      await speak(start, "ends here", true);
      await expect.poll(() => speechCount(testPage)).toBe(start + 2);
      await speak(start + 1, "for the second task");
      const editor = chat.locator('.tiptap.ProseMirror[contenteditable="true"]').first();
      await expect(editor).toContainText("for the second task");
      await expect(editor).not.toContainText("ends here");
      await testPage.getByTestId("sidebar-task-item").filter({ hasText: "Voice switch first" }).first().click();
      await expect(testPage).toHaveURL(new RegExp(first.task.id));
      const back = testPage.locator('[data-testid="session-chat"]:visible .tiptap.ProseMirror[contenteditable="true"]').first();
      await expect(back).toContainText("ends here");
      await expect(back).not.toContainText("for the second task");
    });

    test("keeps dictating after the phone tools menu closes", async ({ voiceMobilePage: page, apiClient, seedData }: any, testInfo: any) => {
      test.skip(testInfo.project.name !== "mobile-chrome", "phone layout");
      await installVoice(page, apiClient);
      const { chat, editor } = await createTask(page, apiClient, seedData, "Voice phone menu");
      const before = await speechCount(page);
      await revealTools(page, chat, true);
      const button = page.getByTestId("voice-plugin-button").filter({ visible: true });
      await button.tap();
      await expect(button).toHaveAttribute("data-state", "recording");
      await editor.tap({ force: true });
      await page.keyboard.press("Escape");
      await expect(button).toHaveCount(0);
      await page.evaluate((index: number) => (window as any).__voiceE2E.speech[index].emit("Still listening"), before);
      await expect(editor).toContainText("Still listening");
    });

    test("cancels a pending microphone request when its composer unmounts", async ({
      testPage,
      voiceMobilePage,
      apiClient,
      seedData,
    }: any, testInfo: any) => {
      testPage = selectProjectPage(testPage, voiceMobilePage, testInfo);
      const touch = testInfo.project.name === "mobile-chrome";
      await installVoice(testPage, apiClient, whisperSettings);
      const { task } = await createTask(
        testPage,
        apiClient,
        seedData,
        "Voice async unmount",
      );
      const dialog = await openNewSession(testPage, touch);
      const button = dialog.getByTestId("voice-plugin-button");
      await testPage.evaluate(() => {
        (window as any).__voiceE2E.mediaDeferred = true;
      });

      if (touch) await button.tap();
      else await button.press("Enter");
      await expect(button).toHaveAttribute("data-state", "requesting");
      await dialog
        .getByRole("button", { name: "Cancel" })
        [touch ? "tap" : "click"]();
      await expect(dialog).toBeHidden();
      await testPage.evaluate(() => (window as any).__voiceE2E.resolveMedia());
      await expect
        .poll(() =>
          testPage.evaluate(() => (window as any).__voiceE2E.trackStops),
        )
        .toBe(1);
      expect(
        await testPage.evaluate(
          () => (window as any).__voiceE2E.recorderStarts,
        ),
      ).toBe(0);
      await expect(testPage.getByTestId("voice-plugin-button")).toHaveCount(1);
      await expect(testPage).toHaveURL(new RegExp(`/t/${task.id}`));
    });

    test("cancels and re-enables the chat action around a submitted native turn", async ({
      testPage,
      voiceMobilePage,
      apiClient,
      seedData,
    }: any, testInfo: any) => {
      testPage = selectProjectPage(testPage, voiceMobilePage, testInfo);
      test.setTimeout(150_000);
      const touch = testInfo.project.name === "mobile-chrome";
      await installVoice(testPage, apiClient);
      const { task, chat, editor } = await createTask(
        testPage,
        apiClient,
        seedData,
        "Voice disable re-enable",
      );
      const button = chat.getByTestId("voice-plugin-button");
      const before = await speechCount(testPage);
      if (touch) await button.tap();
      else await button.press("Enter");
      await expect(button).toHaveAttribute("data-state", "recording");
      await editor.fill(
        [
          'e2e:thinking("Voice composer disabled-state fixture")',
          "e2e:delay(8000)",
          'e2e:message("Voice composer re-enabled")',
        ].join("\n"),
      );
      const submit = chat.getByTestId("submit-message-button").first();
      await expect(submit).toBeEnabled({ timeout: 30_000 });
      if (touch) await submit.tap();
      else await submit.click();

      // Submission briefly disables the native composer, which must cancel
      // the in-flight recording even though the legacy host re-enables queued
      // input while the agent is still running.
      // Listening can restart at once, so look for the cancelled recording.
      await expect.poll(() => testPage.evaluate(() => (window as any).__voiceE2E.speechAbortCalls ?? 0)).toBeGreaterThan(0);
      await finishSpeech(testPage, before, "STALE VOICE RESULT");
      await expect(editor).not.toContainText("STALE VOICE RESULT");

      await expect
        .poll(
          async () => {
            const { sessions } = await apiClient.listTaskSessions(task.id);
            return sessions.find((session: any) => session.id === task.session_id)?.state;
          },
          {
            timeout: 90_000,
            message: "Voice E2E native turn should finish before re-enabling the action",
          },
        )
        .toBe("WAITING_FOR_INPUT");
      await expect(button).toBeEnabled({ timeout: 60_000 });
      // With task following on, listening continues once the composer is back.
      await expect(button).toHaveAccessibleName("Stop dictation");
    });
  });
}

export { registerVoiceActionTests };
