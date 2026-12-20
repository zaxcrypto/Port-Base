import { applyBrandVars, asExtensionPalette, asExtensionTheme } from "./brand.ts";
import { CALL_MIC_PERMISSION_MESSAGE, type MicPermissionState } from "./call-sync.ts";

const title = document.getElementById("title");
const copy = document.getElementById("copy");
const button = document.getElementById("continue-button") as HTMLButtonElement | null;
const deniedSteps = document.getElementById("denied-steps");
const copySettingsButton = document.getElementById("copy-settings-button") as HTMLButtonElement | null;
const CHROME_MIC_SETTINGS_URL = "chrome://settings/content/microphone";
const params = new URLSearchParams(window.location.search);
const callId = params.get("callId");
const MEDIA_PROBE_STORAGE_KEY = "fazer.micPermissionMediaProbe.v1";

interface HelperMediaProbe {
  acquires: number;
  tracks: number;
  stopped: number;
}

function writeHelperMediaProbe(mutate: (probe: HelperMediaProbe) => HelperMediaProbe): void {
  try {
    const raw = window.localStorage.getItem(MEDIA_PROBE_STORAGE_KEY);
    const current = raw ? JSON.parse(raw) as Partial<HelperMediaProbe> : {};
    const probe = {
      acquires: typeof current.acquires === "number" ? current.acquires : 0,
      tracks: typeof current.tracks === "number" ? current.tracks : 0,
      stopped: typeof current.stopped === "number" ? current.stopped : 0,
    };
    window.localStorage.setItem(MEDIA_PROBE_STORAGE_KEY, JSON.stringify(mutate(probe)));
  } catch {
    // Diagnostic persistence is best-effort only.
  }
}

writeHelperMediaProbe(() => ({ acquires: 0, tracks: 0, stopped: 0 }));

function applySyncTheme(sync?: { theme?: unknown; palette?: unknown }): void {
  const theme = asExtensionTheme(sync?.theme);
  const palette = asExtensionPalette(sync?.palette);
  document.documentElement.classList.toggle("dark", theme === "dark");
  applyBrandVars(document.documentElement, palette, theme);
}

void chrome.storage.local.get("sync").then((stored) => {
  applySyncTheme(stored.sync as { theme?: unknown; palette?: unknown } | undefined);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !("sync" in changes)) return;
  applySyncTheme(changes.sync.newValue as { theme?: unknown; palette?: unknown } | undefined);
});

function render(state: MicPermissionState | null): void {
  if (!title || !copy || !button || !deniedSteps) return;
  deniedSteps.toggleAttribute("hidden", state !== "denied");
  if (state === "granted") {
    title.textContent = "Microphone ready";
    copy.textContent = "Connecting your call now.";
    button.textContent = "Connecting...";
    button.disabled = true;
    return;
  }
  if (state === "denied") {
    title.textContent = "Microphone is off";
    copy.textContent = "Allow microphone access for the Fazer extension, then return here.";
    button.textContent = "Check again";
    button.disabled = false;
    return;
  }
  title.textContent = "Microphone access";
  copy.textContent = "Fazer uses the extension microphone for encrypted voice calls.";
  button.textContent = "Allow microphone";
  button.disabled = false;
}

async function queryState(): Promise<MicPermissionState | null> {
  try {
    const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
    return status.state === "granted" || status.state === "denied" || status.state === "prompt" ? status.state : null;
  } catch {
    return null;
  }
}

let grantedPublished = false;
let grantInFlight = false;

async function publish(state: MicPermissionState, closeHelper = false): Promise<boolean> {
  // PermissionStatus.onchange and the initial asynchronous query can race. A duplicate granted
  // message must never resume the same call twice.
  if (state === "granted") {
    if (grantedPublished) return false;
    grantedPublished = true;
  }
  try {
    await chrome.runtime.sendMessage({ type: CALL_MIC_PERMISSION_MESSAGE, state, callId, closeHelper });
    return true;
  } catch {
    // A message that never reached the worker did not consume the one valid resume. Let a retry
    // publish it; only a successful worker acknowledgement keeps grantedPublished latched.
    if (state === "granted") grantedPublished = false;
    return false;
  }
}

async function publishGrantedAndClose(): Promise<void> {
  // Await the worker acknowledgement before closing. This keeps the premature-close ring restore
  // path strictly ordered after the one granted resume instead of racing the two events.
  if (await publish("granted", true)) window.close();
}

async function grantAndContinue(): Promise<void> {
  if (grantInFlight || grantedPublished) return;
  grantInFlight = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      video: false,
    });
    writeHelperMediaProbe((probe) => ({
      ...probe,
      acquires: probe.acquires + 1,
      tracks: probe.tracks + stream.getTracks().length,
    }));
    stream.getTracks().forEach((track) => {
      track.stop();
      writeHelperMediaProbe((probe) => ({ ...probe, stopped: probe.stopped + 1 }));
    });
    render("granted");
    await publishGrantedAndClose();
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "NotAllowedError" || name === "SecurityError") {
      // Chrome also uses NotAllowedError when a prompt is dismissed or when an automation/headless
      // surface cannot display it at all. In both cases the durable permission often remains
      // "prompt". Only a fresh denied permission state may replace the compact popup with the
      // normal-tab recovery instructions; otherwise the user must keep the popup and its button.
      const currentState = await queryState();
      if (currentState === "denied") {
        render("denied");
        void publish("denied");
      } else {
        render("prompt");
      }
    }
  } finally {
    grantInFlight = false;
  }
}

copySettingsButton?.addEventListener("click", () => {
  const showCopied = () => {
    if (!copySettingsButton) return;
    copySettingsButton.textContent = "Copied";
    setTimeout(() => {
      copySettingsButton.textContent = "Copy";
    }, 1800);
  };
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(CHROME_MIC_SETTINGS_URL).then(showCopied).catch(() => {});
  }
});

button?.addEventListener("click", () => {
  if (grantInFlight || grantedPublished) return;
  if (button) {
    button.textContent = "Checking...";
    button.disabled = true;
  }
  void grantAndContinue();
});

void queryState().then((state) => {
  render(state);
  if (state === "granted") void publishGrantedAndClose();
  else if (state) void publish(state);
  // Request Chrome's native microphone prompt immediately when entering in prompt state.
  if (state === "prompt") void grantAndContinue();
});

if (navigator.permissions?.query) {
  void navigator.permissions
    .query({ name: "microphone" as PermissionName })
    .then((status) => {
      status.onchange = () => {
        const state = status.state === "granted" || status.state === "denied" || status.state === "prompt" ? status.state : null;
        render(state);
        if (state === "granted") void publishGrantedAndClose();
        else if (state) void publish(state);
      };
    })
    .catch(() => {});
}
