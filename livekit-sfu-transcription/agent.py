"""
LiveKit Agent that subscribes to ALL participant audio tracks in a room
and streams each one individually to Amazon Transcribe.

Demonstrates the core value proposition:
- No participant limit (unlike Chime SDK's 10-stream cap)
- Per-speaker audio isolation without post-processing diarization
- Real-time transcription via Amazon Transcribe streaming API
"""

import asyncio
import os
import logging

from dotenv import load_dotenv
from livekit import rtc
from livekit.agents import JobContext, WorkerOptions, cli

load_dotenv()

logger = logging.getLogger("transcribe-agent")
logger.setLevel(logging.INFO)

# Track active transcription tasks per participant
active_sessions: dict[str, asyncio.Task] = {}


async def stream_to_transcribe(audio_stream: rtc.AudioStream, identity: str):
    """Stream a single participant's audio to Amazon Transcribe."""
    try:
        from amazon_transcribe.client import TranscribeStreamingClient
        from transcribe_processor import TranscriptHandler

        client = TranscribeStreamingClient(region=os.getenv("AWS_REGION", "us-west-2"))
        stream = await client.start_stream_transcription(
            language_code="en-US",
            media_sample_rate_hz=48000,
            media_encoding="pcm",
        )
        handler = TranscriptHandler(stream.output_stream, identity)
        handler_task = asyncio.create_task(handler.handle_events())

        async for event in audio_stream:
            frame = event.frame
            await stream.input_stream.send_audio_event(
                audio_chunk=frame.data.tobytes()
            )

        await stream.input_stream.end_stream()
        await handler_task
    except ImportError:
        # Fallback: just log audio frames if Transcribe deps aren't configured
        frame_count = 0
        async for event in audio_stream:
            frame_count += 1
            if frame_count % 100 == 0:  # Log every ~2 seconds at 48kHz
                logger.info(
                    f"[{identity}] Receiving audio - "
                    f"frames: {frame_count}, "
                    f"sample_rate: {event.frame.sample_rate}, "
                    f"channels: {event.frame.num_channels}"
                )
    except Exception as e:
        logger.error(f"Transcribe error for {identity}: {e}")
        # Fallback to frame counting
        frame_count = 0
        async for event in audio_stream:
            frame_count += 1
            if frame_count % 100 == 0:
                logger.info(f"[{identity}] Audio frames received: {frame_count}")


async def entrypoint(ctx: JobContext):
    """Main agent entrypoint — subscribes to all audio tracks in the room."""

    logger.info(f"Agent connecting to room: {ctx.room.name}")
    await ctx.connect()
    logger.info(f"Agent connected to room: {ctx.room.name}")

    def on_track_subscribed(
        track: rtc.Track,
        publication: rtc.RemoteTrackPublication,
        participant: rtc.RemoteParticipant,
    ):
        if track.kind != rtc.TrackKind.KIND_AUDIO:
            return

        identity = participant.identity
        if identity in active_sessions:
            return

        logger.info(
            f">>> Subscribed to audio from: {identity} "
            f"(total active: {len(active_sessions) + 1})"
        )

        audio_stream = rtc.AudioStream(track)
        task = asyncio.create_task(stream_to_transcribe(audio_stream, identity))
        active_sessions[identity] = task

    def on_participant_disconnected(participant: rtc.RemoteParticipant):
        identity = participant.identity
        task = active_sessions.pop(identity, None)
        if task:
            task.cancel()
            logger.info(
                f"<<< {identity} disconnected "
                f"(total active: {len(active_sessions)})"
            )

    ctx.room.on("track_subscribed", on_track_subscribed)
    ctx.room.on("participant_disconnected", on_participant_disconnected)

    # Pick up tracks already in the room
    for participant in ctx.room.remote_participants.values():
        for pub in participant.track_publications.values():
            if pub.track and pub.kind == rtc.TrackKind.KIND_AUDIO:
                on_track_subscribed(pub.track, pub, participant)

    logger.info("Agent ready — waiting for participants...")


if __name__ == "__main__":
    cli.run_app(
        WorkerOptions(
            entrypoint_fnc=entrypoint,
        )
    )
