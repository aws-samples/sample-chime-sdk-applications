# Sample Chime SDK Applications — Per-Participant Audio & Real-Time Transcription

Sample applications that capture **per-participant audio for real-time
transcription** at a scale beyond what a single Amazon Chime SDK media pipeline
provides, using Amazon Transcribe Streaming.

## The problem

The Amazon Chime SDK **server-side** media stream pipeline
(`CreateMediaStreamPipeline`) can deliver at most **10 `IndividualAudio` Kinesis
Video Streams per pipeline**. Raising the Service Quota on pipeline count helps
concurrency, but does not raise the per-pipeline per-participant cap. Meetings
that need per-speaker transcription for many participants (for example legal
depositions, multi-party interviews, or large panels) hit this limit.

These samples demonstrate two architectures that get individual per-speaker
audio without that bottleneck, and stream each speaker to Amazon Transcribe in
real time.

## Samples

| Sample | Stack | Approach | When to use |
|---|---|---|---|
| [`client-side-audio-capture`](client-side-audio-capture/) | Node.js + browser `getUserMedia` | Each browser opens its own WebSocket to Amazon Transcribe. No server-side media pipeline at all. | All participants are on the browser; you want the simplest path with no media infrastructure to run. |
| [`livekit-sfu-transcription`](livekit-sfu-transcription/) | Python + LiveKit SFU (self-hosted on ECS/EKS) | An agent subscribes to every audio track on the SFU and pipes each to Amazon Transcribe. | You need native/mobile clients, recording, or more control, and are comfortable self-hosting an SFU. |

Both samples send per-speaker transcripts that you can forward to a downstream
pipeline such as Amazon Bedrock for search or summarization.

### `client-side-audio-capture`
Browser-native audio capture (`getUserMedia` → `AudioContext` at 16 kHz) streamed
directly to Amazon Transcribe over a SigV4-presigned WebSocket. The server only
mints the presigned URL — AWS credentials never reach the browser. Each
participant's tab is an independent Transcribe connection, so there is no shared
server-side stream cap. See the [sample README](client-side-audio-capture/README.md).

### `livekit-sfu-transcription`
A self-hosted [LiveKit](https://livekit.io/) SFU receives all participant WebRTC
tracks. A Python agent subscribes to every audio track and runs one Amazon
Transcribe streaming session per speaker, emitting per-speaker transcript lines.
Includes Docker Compose for local development and Kubernetes manifests for EKS.
See the [sample README](livekit-sfu-transcription/README.md).

## Prerequisites

- An AWS account with access to Amazon Transcribe Streaming.
- Per-sample tooling (Node.js 18+, or Python 3.12+ / Docker) — see each sample's README.
- AWS credentials scoped to least privilege (e.g. `transcribe:StartStreamTranscription`).

> **Note:** These are proof-of-concept samples, not production-ready code. Each
> sample README lists its known limitations (authentication, reconnection,
> persistence, etc.). Review and harden before any production use.

## Security

See [CONTRIBUTING](CONTRIBUTING.md#security-issue-notifications) for information on
reporting security issues. Do not commit credentials — copy each sample's
`.env.example` to `.env` and supply your own values locally (`.env` is gitignored).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

This library is licensed under the MIT-0 License. See the [LICENSE](LICENSE) file.
