/**
 * server.js — WebSocket proxy for Amazon Transcribe Streaming
 *
 * Architecture:
 *   Browser mic (PCM16) → WS to this server → TranscribeStreamingClient (SDK) → transcripts back to browser
 *
 * Why a proxy instead of presigned URL?
 *   SigV4 presigned WebSocket URLs for Transcribe are extremely sensitive to
 *   query param ordering and encoding. The AWS SDK handles all of this correctly.
 *   Credentials never touch the browser.
 */

require("dotenv").config();
const express = require("express");
const { WebSocketServer } = require("ws");
const http = require("http");
const path = require("path");
const {
  TranscribeStreamingClient,
  StartStreamTranscriptionCommand,
} = require("@aws-sdk/client-transcribe-streaming");

// This sample exposes only idempotent GET endpoints and a WebSocket; it has no
// state-changing form POSTs. Add CSRF protection (e.g. csurf) if you introduce
// authenticated, state-changing routes.
// nosemgrep: express-check-csurf-middleware-usage
const app = express();
app.use(express.static(path.join(__dirname, "public")));

// Config endpoint
app.get("/api/config", (req, res) => {
  const hasCredentials = !!(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY);
  res.json({ region: process.env.AWS_REGION || "us-east-1", hasCredentials });
});

// Fallback
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Local development server. In production, terminate TLS at a load balancer or
// reverse proxy (e.g. ALB, CloudFront, nginx) and serve the app over HTTPS/WSS.
// nosemgrep: using-http-server
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/transcribe" });

wss.on("connection", (ws, req) => {
  // Parse options from query string: ?language=en-US&sampleRate=16000&speakerLabel=false
  const url = new URL(req.url, "http://localhost");
  const languageCode = url.searchParams.get("language") || "en-US";
  const sampleRate = parseInt(url.searchParams.get("sampleRate") || "16000", 10);
  const showSpeakerLabel = url.searchParams.get("speakerLabel") === "true";

  console.log(`[transcribe] New connection — lang=${languageCode} sampleRate=${sampleRate} speakerLabel=${showSpeakerLabel}`);

  const client = new TranscribeStreamingClient({
    region: process.env.AWS_REGION || "us-east-1",
  });

  // We pipe browser PCM chunks into this async generator
  let resolve_chunk;
  let done = false;
  const audioQueue = [];

  async function* audioStream() {
    while (true) {
      if (audioQueue.length > 0) {
        const chunk = audioQueue.shift();
        if (chunk === null) { done = true; return; } // sentinel = stop
        yield { AudioEvent: { AudioChunk: chunk } };
      } else {
        // Wait for next chunk
        await new Promise((r) => { resolve_chunk = r; });
      }
    }
  }

  ws.on("message", (data) => {
    if (Buffer.isBuffer(data) || data instanceof Uint8Array) {
      audioQueue.push(data);
      if (resolve_chunk) { resolve_chunk(); resolve_chunk = null; }
    }
  });

  ws.on("close", () => {
    console.log("[transcribe] Browser disconnected");
    audioQueue.push(null); // signal the generator to stop
    if (resolve_chunk) { resolve_chunk(); resolve_chunk = null; }
  });

  ws.on("error", (err) => {
    console.error("[transcribe] WS error:", err.message);
  });

  // Start Transcribe streaming
  (async () => {
    try {
      const command = new StartStreamTranscriptionCommand({
        LanguageCode: languageCode,
        MediaSampleRateHertz: sampleRate,
        MediaEncoding: "pcm",
        ShowSpeakerLabel: showSpeakerLabel,
        AudioStream: audioStream(),
      });

      const response = await client.send(command);
      console.log("[transcribe] Stream started");

      for await (const event of response.TranscriptResultStream) {
        if (ws.readyState !== ws.OPEN) break;

        const results = event?.TranscriptEvent?.Transcript?.Results ?? [];
        for (const result of results) {
          const text = result.Alternatives?.[0]?.Transcript ?? "";
          if (!text) continue;
          // Serializing a message payload for transport, not deriving object keys.
          // nosemgrep: no-stringify-keys
          ws.send(JSON.stringify({
            type: result.IsPartial ? "partial" : "final",
            text,
            speakerLabel: result.Alternatives?.[0]?.Items?.[0]?.Speaker ?? null,
          }));
        }
      }

      console.log("[transcribe] Stream ended cleanly");
    } catch (err) {
      console.error("[transcribe] Transcribe error:", err.name, err.message);
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: "error", message: err.message }));
        ws.close();
      }
    }
  })();
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  const hasCredentials = !!(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY);
  console.log(`\n🎙  Chime Client Audio PoC`);
  console.log(`   Local:   http://localhost:${PORT}`);
  console.log(`   Region:  ${process.env.AWS_REGION || "us-east-1"}`);
  console.log(`   Creds:   ${hasCredentials ? "✅ loaded" : "❌ missing — copy .env.example → .env"}\n`);
});
