"""
Spin up N fake participants to demonstrate no stream limit.
Contrast with Chime SDK's hard cap of 10.

Usage: python demo_scale.py [num_participants] [room_name]
  python demo_scale.py 20 deposition-scale
  python demo_scale.py 50 deposition-scale
"""

import asyncio
import sys
import os
import math
import struct

from livekit import rtc, api

NUM = int(sys.argv[1]) if len(sys.argv) > 1 else 20
ROOM = sys.argv[2] if len(sys.argv) > 2 else "deposition-scale"

ROLES = [
    "Attorney", "Witness", "CourtReporter", "Judge", "Paralegal",
    "ExpertWitness", "Clerk", "Videographer", "Interpreter", "Bailiff",
    "DefenseCounsel", "Plaintiff", "Defendant", "Mediator", "Arbitrator",
    "LegalAssistant", "NotaryPublic", "Guardian", "Prosecutor", "PublicDefender",
]


async def publish_tone(room: rtc.Room, identity: str, freq: float):
    """Publish a unique tone per participant."""
    sample_rate = 48000
    samples_per_frame = 480
    source = rtc.AudioSource(sample_rate, 1)
    track = rtc.LocalAudioTrack.create_audio_track("audio", source)
    await room.local_participant.publish_track(
        track, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE)
    )

    phase = 0.0
    while True:
        samples = []
        for _ in range(samples_per_frame):
            samples.append(int(2000 * math.sin(phase)))
            phase += 2.0 * math.pi * freq / sample_rate
        frame = rtc.AudioFrame(
            data=struct.pack(f"<{len(samples)}h", *samples),
            sample_rate=sample_rate,
            num_channels=1,
            samples_per_channel=samples_per_frame,
        )
        await source.capture_frame(frame)
        await asyncio.sleep(0.01)


async def join_participant(i: int):
    """Connect a single fake participant to the room."""
    role = ROLES[i % len(ROLES)]
    identity = f"{role}-{i + 1}"
    freq = 220 + (i * 50)  # unique frequency per participant

    api_key = os.getenv("LIVEKIT_API_KEY", "devkey")
    api_secret = os.getenv("LIVEKIT_API_SECRET", "secret")
    url = os.getenv("LIVEKIT_URL", "ws://localhost:7880")

    token = (
        api.AccessToken(api_key=api_key, api_secret=api_secret)
        .with_identity(identity)
        .with_grants(api.VideoGrants(room_join=True, room=ROOM))
        .to_jwt()
    )

    room = rtc.Room()
    await room.connect(url, token)
    print(f"  [{i + 1:>2}/{NUM}] {identity} joined (tone: {freq}Hz)")
    asyncio.create_task(publish_tone(room, identity, freq))


async def main():
    print(f"\n{'=' * 60}")
    print(f"  LiveKit Scale Demo — {NUM} participants")
    print(f"  Room: {ROOM}")
    print(f"  Chime SDK limit: 10 | LiveKit limit: none")
    print(f"{'=' * 60}\n")

    tasks = []
    connected = 0
    for i in range(NUM):
        try:
            await join_participant(i)
            connected += 1
        except Exception as e:
            print(f"  [{i + 1:>2}/{NUM}] FAILED: {e}")
        await asyncio.sleep(1.0)

    print(f"\n  {connected}/{NUM} participants connected and streaming audio.")
    print(f"  Check agent terminal for {connected} separate subscriptions.")
    print(f"  Press Ctrl+C to disconnect all.\n")

    # Keep alive so participants stay connected
    try:
        await asyncio.Event().wait()
    except asyncio.CancelledError:
        pass


if __name__ == "__main__":
    asyncio.run(main())
