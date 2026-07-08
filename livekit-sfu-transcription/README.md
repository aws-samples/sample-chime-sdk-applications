# LiveKit SFU — Per-Speaker Audio Streaming & Transcription

Demonstrates LiveKit as an alternative to Amazon Chime SDK for capturing individual
audio streams from 32-64+ meeting participants, with real-time per-speaker
transcription via Amazon Transcribe.

## Why LiveKit over Chime SDK for this use case?

| | Chime SDK Media Stream Pipeline | LiveKit SFU |
|---|---|---|
| Individual audio streams | Max 10 (hard limit) | Unlimited |
| Per-speaker isolation | Limited by stream cap | Native per-track |
| Real-time processing | Via KVS | Via Track Egress / direct subscribe |
| Self-hosted on AWS | No (managed service) | Yes (ECS/EKS) |
| AWS Marketplace | N/A | [Available](https://aws.amazon.com/marketplace/pp/prodview-fkryfo4mzfn62) |

## Architecture

```
 Participants (WebRTC)
         |
         v
 +-------------------+
 | LiveKit SFU       | <-- runs on ECS/EKS
 | (self-hosted)     |
 +---------+---------+
           | subscribes to ALL audio tracks
           v
 +-------------------+
 | LiveKit Agent     | <-- agent.py
 | (Python)          |
 +---------+---------+
           | per-speaker PCM stream
           v
 +-------------------+
 | Amazon Transcribe | <-- one streaming session per speaker
 | (Streaming API)   |
 +---------+---------+
           | real-time transcripts
           v
   Amazon Bedrock
   (legal AI search)
```

## Quick Start

### Prerequisites
- Docker & Docker Compose
- Python 3.12+
- AWS credentials with Transcribe access
- [livekit-cli](https://docs.livekit.io/home/cli/cli-setup/)

### 1. Start LiveKit Server

```bash
docker compose up -d
```

### 2. Set up Python environment

```bash
cd livekit-sfu-transcription
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Edit .env with your AWS credentials
```

### 3. Run the transcription agent

```bash
python agent.py dev
```

The agent will connect to the local LiveKit server and wait for participants.

### 4. Join as a participant

Open `web-client/index.html` in your browser. Generate a token:

```bash
livekit-cli create-token \
  --api-key devkey \
  --api-secret secret \
  --join \
  --room deposition-001 \
  --identity "Attorney1"
```

Paste the token when prompted. Open multiple browser tabs with different
identities to simulate multiple deposition participants.

### 5. Observe per-speaker transcription

The agent's terminal will output JSON lines with per-speaker transcripts:

```json
{"speaker": "Attorney1", "text": "Can you state your name for the record?", "timestamp": "...", "confidence": 0.98}
{"speaker": "Witness1", "text": "My name is John Smith.", "timestamp": "...", "confidence": 0.97}
```

## Key Files

| File | Purpose |
|------|---------|
| `docker-compose.yml` | LiveKit server + Redis (local dev) |
| `agent.py` | LiveKit agent — subscribes to all audio tracks, pipes each to Transcribe |
| `transcribe_processor.py` | Amazon Transcribe streaming handler with per-speaker output |
| `web-client/index.html` | Browser client to join a room and publish audio |

## EKS Deployment (Production)

If you already run EKS, these manifests deploy directly into your cluster.

```
k8s/
├── namespace.yaml          # livekit namespace
├── redis.yaml              # Redis for LiveKit room state
├── livekit-server.yaml     # LiveKit SFU (2 replicas + NLB)
├── transcribe-agent.yaml   # Transcription agent (2 replicas + IRSA)
└── secrets.yaml            # LiveKit API keys
```

### Deploy

```bash
kubectl apply -f k8s/namespace.yaml
kubectl apply -f k8s/secrets.yaml
kubectl apply -f k8s/redis.yaml
kubectl apply -f k8s/livekit-server.yaml
kubectl apply -f k8s/transcribe-agent.yaml
```

### Key production details

- **NLB**: LiveKit needs a Network Load Balancer (not ALB) for UDP/WebRTC
- **IRSA**: Agent uses IAM Roles for Service Accounts for Transcribe access — no hardcoded AWS keys
- **Scaling**: LiveKit server scales horizontally via Redis-based room routing
- **Security**: Replace dev keys with Secrets Manager via ExternalSecrets operator
- **TLS**: Add cert-manager + ingress for wss:// in production
- **Storage**: Persist transcripts to S3 or DynamoDB for your downstream pipeline
- **Bedrock Integration**: Feed transcripts into Bedrock (Claude/Sonnet) for legal AI search

## References

- [LiveKit on AWS Marketplace](https://aws.amazon.com/marketplace/pp/prodview-fkryfo4mzfn62)
- [AWS Blog: LiveKit + Nova Sonic](https://aws.amazon.com/blogs/machine-learning/build-real-time-conversational-ai-experiences-using-amazon-nova-sonic-and-livekit/)
- [LiveKit Track Egress Docs](https://docs.livekit.io/transport/media/ingress-egress/egress/track/)
- [LiveKit AWS Plugin](https://docs.livekit.io/python/livekit/plugins/aws/index.html)
- [Amazon Transcribe Streaming](https://docs.aws.amazon.com/transcribe/latest/dg/streaming.html)
