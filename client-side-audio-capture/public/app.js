/**
 * app.js — Client-side audio capture
 *
 * Simplified flow (no SigV4 in browser):
 *   getUserMedia → AudioContext (16kHz) → ScriptProcessorNode
 *     → raw PCM16 → WebSocket ws://localhost:3000/transcribe
 *       → server pipes to TranscribeStreamingClient (AWS SDK)
 *         → transcript JSON events → back to browser → UI
 */

// ─── State ───────────────────────────────────────────────────────────────────

const state = {
  audioContext: null,
  sourceNode: null,
  processorNode: null,
  mediaStream: null,
  ws: null,
  isCapturing: false,
  participantName: "Participant",
  role: "attorney",
  transcripts: [],
};

const ROLE_COLORS = {
  judge: "#7c3aed",
  attorney: "#1d4ed8",
  witness: "#059669",
  "court-reporter": "#92400e",
};

const $ = (id) => document.getElementById(id);

// ─── Init ─────────────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", async () => {
  const { region, hasCredentials } = await fetch("/api/config").then((r) => r.json());
  $("region-badge").textContent = region;

  if (!hasCredentials) {
    showStatus("⚠️ No AWS credentials — add them to .env and restart the server", "warn");
  }

  $("btn-start").addEventListener("click", startSession);
  $("btn-stop").addEventListener("click", stopSession);
  $("btn-demo").addEventListener("click", runDemo);
  $("btn-clear").addEventListener("click", clearTranscripts);

  $("role").addEventListener("change", (e) => {
    $("role-swatch").style.background = ROLE_COLORS[e.target.value] || "#6b7280";
  });
  $("role-swatch").style.background = ROLE_COLORS[$("role").value];
});

// ─── Session control ──────────────────────────────────────────────────────────

async function startSession() {
  const name = $("participant-name").value.trim() || "Participant";
  const role = $("role").value;
  const langCode = $("language-code").value;
  const showSpeaker = $("show-speaker-label").checked;

  state.participantName = name;
  state.role = role;

  showStatus("Requesting microphone access…");

  try {
    // 1. Mic
    state.mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });

    // 2. AudioContext resampled to 16kHz
    state.audioContext = new AudioContext({ sampleRate: 16000 });
    state.sourceNode = state.audioContext.createMediaStreamSource(state.mediaStream);
    state.processorNode = state.audioContext.createScriptProcessor(4096, 1, 1);

    // 3. Open WebSocket to our server proxy
    showStatus("Connecting to transcription server…");
    const protocol = location.protocol === "https:" ? "wss" : "ws";
    const wsUrl = `${protocol}://${location.host}/transcribe?language=${langCode}&sampleRate=16000&speakerLabel=${showSpeaker}`;
    await connectProxy(wsUrl);

    // 4. Wire audio pipeline
    state.processorNode.onaudioprocess = (e) => {
      if (!state.isCapturing || !state.ws || state.ws.readyState !== WebSocket.OPEN) return;
      const pcm16 = floatTo16BitPCM(e.inputBuffer.getChannelData(0));
      state.ws.send(pcm16);
    };

    state.sourceNode.connect(state.processorNode);
    state.processorNode.connect(state.audioContext.destination);

    state.isCapturing = true;
    setUIState("capturing");
    showStatus(`🎙 Live — ${name} (${role})`);
    addLogEntry(`Session started for ${name}`);

  } catch (err) {
    showStatus(`❌ ${err.message}`, "error");
    console.error(err);
    cleanupCapture();
  }
}

async function stopSession() {
  state.isCapturing = false;
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.close();
  }
  cleanupCapture();
  setUIState("idle");
  showStatus("Session stopped.");
  addLogEntry("Session stopped");
}

function cleanupCapture() {
  state.processorNode?.disconnect();
  state.sourceNode?.disconnect();
  state.audioContext?.close();
  state.mediaStream?.getTracks().forEach((t) => t.stop());
  state.audioContext = null;
  state.sourceNode = null;
  state.processorNode = null;
  state.mediaStream = null;
  state.ws = null;
}

// ─── WebSocket proxy connection ───────────────────────────────────────────────

function connectProxy(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    state.ws = ws;

    const timeout = setTimeout(() => {
      reject(new Error("Connection to transcription server timed out"));
      ws.close();
    }, 8000);

    ws.addEventListener("open", () => {
      clearTimeout(timeout);
      addLogEntry("Connected to transcription server");
      resolve();
    });

    ws.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === "partial") {
          $("interim-bar").textContent = `✍️ ${msg.text}`;
        } else if (msg.type === "final") {
          $("interim-bar").textContent = "";
          addTranscriptEntry(state.participantName, state.role, msg.text);
        } else if (msg.type === "error") {
          showStatus(`❌ Transcribe error: ${msg.message}`, "error");
          addLogEntry(`Transcribe error: ${msg.message}`);
        }
      } catch (e) {
        console.warn("Failed to parse message:", e);
      }
    });

    ws.addEventListener("error", () => {
      clearTimeout(timeout);
      reject(new Error("WebSocket connection failed — is the server running?"));
    });

    ws.addEventListener("close", (e) => {
      if (e.code !== 1000 && state.isCapturing) {
        showStatus(`⚠️ Disconnected (code ${e.code})`, "warn");
        addLogEntry(`WebSocket closed: ${e.code} ${e.reason}`);
      }
    });
  });
}

// ─── PCM conversion ───────────────────────────────────────────────────────────

function floatTo16BitPCM(float32Array) {
  const pcm = new Int16Array(float32Array.length);
  for (let i = 0; i < float32Array.length; i++) {
    const s = Math.max(-1, Math.min(1, float32Array[i]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return pcm.buffer;
}

// ─── UI helpers ───────────────────────────────────────────────────────────────

function addTranscriptEntry(name, role, text) {
  const color = ROLE_COLORS[role] || "#6b7280";
  const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

  // Remove empty state if present
  const empty = $("transcript-feed").querySelector(".empty-state");
  if (empty) empty.remove();

  const entry = document.createElement("div");
  entry.className = "transcript-entry";

  const meta = document.createElement("span");
  meta.className = "entry-meta";
  meta.style.color = color;

  const dot = document.createElement("span");
  dot.className = "entry-dot";
  dot.style.background = color;
  meta.appendChild(dot);
  meta.appendChild(document.createTextNode(` ${name} `));

  const roleSpan = document.createElement("span");
  roleSpan.className = "entry-role";
  roleSpan.textContent = role;
  meta.appendChild(roleSpan);

  const timeSpan = document.createElement("span");
  timeSpan.className = "entry-time";
  timeSpan.textContent = time;

  const textP = document.createElement("p");
  textP.className = "entry-text";
  textP.textContent = text;

  entry.appendChild(meta);
  entry.appendChild(timeSpan);
  entry.appendChild(textP);

  const feed = $("transcript-feed");
  feed.appendChild(entry);
  feed.scrollTop = feed.scrollHeight;
  state.transcripts.push({ name, role, text, time });
}

function addLogEntry(msg) {
  const log = $("log");
  const line = document.createElement("div");
  line.className = "log-line";
  line.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

function showStatus(msg, level = "info") {
  const el = $("status");
  el.textContent = msg;
  el.className = `status status-${level}`;
}

function setUIState(s) {
  const capturing = s === "capturing";
  $("btn-start").disabled = capturing;
  $("btn-stop").disabled = !capturing;
  $("btn-demo").disabled = capturing;
  $("capture-indicator").classList.toggle("active", capturing);
}

function clearTranscripts() {
  $("transcript-feed").innerHTML = '<div class="empty-state">Transcript will appear here as speech is detected…</div>';
  $("interim-bar").textContent = "";
  state.transcripts = [];
}

// ─── Demo mode ────────────────────────────────────────────────────────────────

const DEMO_SCRIPT = [
  { name: "Judge Martinez", role: "judge", text: "We're on the record. This is the deposition of the defendant in the matter of Acme Corp versus Smith. Counsel, please proceed." },
  { name: "Attorney Chen", role: "attorney", text: "Thank you, Your Honor. Mr. Smith, please state your name and current title for the record." },
  { name: "Witness Smith", role: "witness", text: "My name is David Smith. I serve as Chief Technology Officer at Acme Corporation." },
  { name: "Attorney Chen", role: "attorney", text: "Mr. Smith, were you involved in the procurement decision for the platform in question during Q3 of last year?" },
  { name: "Witness Smith", role: "witness", text: "Yes, I was the primary decision maker for that procurement. We evaluated three vendors over approximately six weeks." },
  { name: "Court Reporter", role: "court-reporter", text: "Excuse me, counsel. Could you spell the vendor name for the record?" },
  { name: "Attorney Chen", role: "attorney", text: "Of course. V-E-R-I-T-A-S Systems. Mr. Smith, what was the basis for selecting Veritas over the other two candidates?" },
  { name: "Witness Smith", role: "witness", text: "We prioritized three factors: data residency guarantees, SLA commitments, and their existing FedRAMP authorization. Veritas met all three. The other vendors did not." },
  { name: "Judge Martinez", role: "judge", text: "We'll take a short recess. Back on the record at two-fifteen." },
];

async function runDemo() {
  setUIState("capturing");
  showStatus("▶ Demo mode — simulating deposition transcript");
  clearTranscripts();
  addLogEntry("Demo mode started");
  $("capture-indicator").classList.add("active");

  for (const utterance of DEMO_SCRIPT) {
    await sleep(1400);
    $("interim-bar").textContent = `✍️ ${utterance.text.slice(0, 40)}…`;
    await sleep(700);
    $("interim-bar").textContent = "";
    addTranscriptEntry(utterance.name, utterance.role, utterance.text);
  }

  await sleep(800);
  setUIState("idle");
  $("capture-indicator").classList.remove("active");
  showStatus("Demo complete. Click Start Live Capture to use your microphone.");
  addLogEntry("Demo mode complete");
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
