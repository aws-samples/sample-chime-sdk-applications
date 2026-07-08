"""
Per-speaker audio processor that streams PCM audio to Amazon Transcribe.
Each participant gets their own Transcribe stream for accurate per-speaker transcription.
"""

import asyncio
import json
from datetime import datetime, timezone
from amazon_transcribe.client import TranscribeStreamingClient
from amazon_transcribe.handlers import TranscriptResultStreamHandler
from amazon_transcribe.model import TranscriptEvent


class TranscriptHandler(TranscriptResultStreamHandler):
    """Handles transcript events from a single speaker's Transcribe stream."""

    def __init__(self, stream, participant_identity: str):
        super().__init__(stream)
        self.participant_identity = participant_identity

    async def handle_transcript_event(self, transcript_event: TranscriptEvent):
        results = transcript_event.transcript.results
        for result in results:
            # is_partial is a bool attribute on amazon_transcribe Result (not a method).
            # nosemgrep: is-function-without-parentheses
            if not result.is_partial:
                for alt in result.alternatives:
                    timestamp = datetime.now(timezone.utc).isoformat()
                    print(
                        json.dumps({
                            "speaker": self.participant_identity,
                            "text": alt.transcript,
                            "timestamp": timestamp,
                            "confidence": alt.items[0].confidence if alt.items else None,
                        })
                    )
