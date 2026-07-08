# Client-Side Audio Capture PoC

Real-time per-participant transcription using browser-native audio capture + Amazon Transcribe Streaming. Demonstrates the architecture that bypasses the Chime SDK server-side `IndividualAudio` KVS stream limit.



---

## Why this works — the core insight

The Chime SDK **server-side** media stream pipeline (`CreateMediaStreamPipeline`) can only deliver **10 `IndividualAudio` KVS streams** per pipeline. Raising a Service Quota on the pipeline count helps concurrency but doesn't raise the per-pipeline per-participant cap.

This PoC sidesteps the problem entirely:

```
Browser mic
  └─► getUserMedia()              ← no Chime server involved
       └─► AudioContext (16 kHz)  ← browser resamples audio natively
            └─► ScriptProcessorNode → Float32 PCM frames
                 └─► floatTo16BitPCM()
                      └─► AWS Event Stream frame encoding
                           └─► wss://transcribestreaming.<region>.amazonaws.com
                                └─► real-time TranscriptEvent → UI / Bedrock
```

Each participant's **browser** opens its own independent WebSocket to Transcribe. 100 participants = 100 independent connections. There is no shared server-side bottleneck.

| | Chime SDK Server-Side Pipeline | This Architecture |
|---|---|---|
| Per-participant audio streams | Max 10 (hard KVS limit) | Unlimited (per browser tab) |
| Server infrastructure required | Yes (Chime managed) | No (just Transcribe) |
| Works with existing Chime JS meetings | N/A (different path) | ✅ additive — runs alongside |
| AWS credentials in browser | N/A | ❌ — server generates presigned URL |
| Transcribe cost model | Per audio stream minute | Per audio stream minute |
| Latency | ~500ms (KVS→Lambda→process) | ~200–400ms (direct WebSocket) |

---

## Local Setup

### Prerequisites

- Node.js ≥ 18
- An IAM user or role with `transcribe:StartStreamTranscription` permission
- AWS credentials (access key + secret, or a session token for temp creds)

### 1. Clone and install

```bash
cd /path/to/chime-client-audio-poc
npm install
```

### 2. Configure credentials

```bash
cp .env.example .env
```

Edit `.env`:

```
AWS_ACCESS_KEY_ID=AKIA...
AWS_SECRET_ACCESS_KEY=...
AWS_REGION=us-east-1
```

Minimal IAM policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": "transcribe:StartStreamTranscription",
    "Resource": "*"
  }]
}
```

### 3. Start

```bash
npm start
```

Server starts on `http://localhost:3000`. Open in Chrome or Firefox.

For live reload during development:
```bash
npm run dev
```

### 4. Try it

- Click **Run Demo** — plays a simulated deposition transcript without any credentials.
- Click **Start Live Capture** — uses your real microphone, streams to Amazon Transcribe, and displays the live transcript.

---

## Project Structure

```
chime-client-audio-poc/
├── server.js              # Express server — static files + presigned URL endpoint
├── public/
│   ├── index.html         # UI — controls, transcript feed, pre-call questions
│   ├── app.js             # Audio pipeline + Transcribe WebSocket client
│   └── style.css          # Styles
├── .env.example           # Credential template
├── package.json
└── README.md
```

---

## How the code works

### Server side (`server.js`)

The server does two things:

1. Serves `public/` as static files.
2. Exposes `POST /api/transcribe-token` — computes a **SigV4 presigned WebSocket URL** for Transcribe Streaming and returns just the URL. AWS credentials never leave the server.

The browser uses the returned `wss://` URL to open the WebSocket directly — no proxy, no relay.

### Client side (`public/app.js`)

**Audio capture:**
```js
const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
const ctx = new AudioContext({ sampleRate: 16000 });   // Transcribe requires 16kHz
const source = ctx.createMediaStreamSource(stream);
const processor = ctx.createScriptProcessor(4096, 1, 1);
processor.onaudioprocess = (e) => {
  const pcm16 = floatTo16BitPCM(e.inputBuffer.getChannelData(0));
  sendAudioEvent(pcm16);  // → Transcribe WebSocket
};
```

**Event Stream framing** — Transcribe WebSocket requires a binary envelope format:
```
[total_len:4][headers_len:4][prelude_crc32:4][headers][body][message_crc32:4]
```
`encodeEventStreamMessage()` in `app.js` implements this from scratch with a standard CRC32. No SDK dependencies in the browser.

**Decoding responses** — Transcribe returns the same format. `decodeTranscribeEvent()` reads the binary frame and extracts the JSON payload containing `TranscriptEvent.Transcript.Results`.

---

## Pre-Call Discovery Questions

Before recommending this architecture to a customer, confirm:

**Architecture**
- Are participants on browser or native app? (`getUserMedia` is browser-only)
- Are you using Chime SDK JS today, or a server-side SDK?
- Does a recording bot currently subscribe to Chime media pipelines, or is transcription per-participant?
- Do all participants have individual mics, or are some in a room sharing one mic?

**Scale & Quotas**
- Max participants per meeting?
- Peak concurrent meetings? *(Check Transcribe Streaming TPS quota in your region)*
- Do you need Transcribe speaker diarization (one mic, multiple speakers) or is per-tab isolation sufficient?

**Compliance & Data**
- Data residency requirements for audio and transcripts?
- Is AI transcription supplemental to a certified court reporter, or the primary record?
- E2E encryption requirements beyond TLS?
- Transcript retention requirements?

**Downstream**
- What consumes the transcript — real-time display only, or downstream AI pipeline (e.g. Bedrock)?
- Do you need word-level timestamps to sync with video?
- Custom vocabulary needed for legal terms, proper names, case-specific jargon?
- PII redaction or post-processing on transcripts?

---

## Known Limitations / Not Production-Ready

- **No authentication** on the `/api/transcribe-token` endpoint — in production, gate this behind your auth layer so only verified participants can get a Transcribe URL.
- **ScriptProcessorNode is deprecated** — the modern replacement is `AudioWorkletProcessor`. Works in all current browsers but the deprecation warning may appear in console.
- **No reconnection logic** — if the Transcribe WebSocket drops, the session ends. Production code should implement exponential backoff reconnect.
- **No transcript persistence** — transcripts exist only in-memory in the browser session. Wire to an API or S3 for persistence.
- **Single-channel only** — captures mono audio. For stereo or multi-channel room setups, additional channel routing is needed.

---

## Related

- [Amazon Transcribe Streaming docs](https://docs.aws.amazon.com/transcribe/latest/dg/streaming.html)
- [Chime SDK JS — startLocalAudioInput](https://aws.github.io/amazon-chime-sdk-js/interfaces/audiovideofacade.html)
- [Chime media pipeline limits](https://docs.aws.amazon.com/chime-sdk/latest/dg/media-pipelines-limits.html)
- [livekit-sfu-transcription](../livekit-sfu-transcription) — alternative architecture using LiveKit SFU for even more flexibility
