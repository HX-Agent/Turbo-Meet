# Turbo Meet public architecture

## Runtime

The browser uses React and Vite. Node.js hosts the API, authorization checks, meeting Agent, and durable job queue. LiveKit handles WebRTC media. PostgreSQL stores structured meeting data in server deployments. Docker Compose supplies reproducible local and server templates.

## Meeting processing

LiveKit tracks are recorded only when the meeting authorization allows it. Each track is converted to 16 kHz mono PCM and sent to the local Paraformer adapter. Determined transcript segments are persisted with a track and time offset.

The meeting Agent uses one evidence context for summary, facts, decisions, questions, and task candidates. During a meeting, previews stay in process memory. At the end, a complete draft is generated for human review. Publishing is a separate permissioned action.

## External models

Cloud ASR and cloud text models use separate provider profiles and separate meeting-level authorization. Provider credentials remain server-side. Text sent to an external model is minimized and aliases known participants. Audio cannot be anonymized and therefore requires an explicit audio authorization.

## Speaker separation

The repository contains an optional local `sherpa-onnx` speaker-diarization adapter and an offline evaluation command. The normal meeting path does not use it yet. The adapter is enabled only when both segmentation and speaker-embedding weights are installed and an evaluation set has been reviewed.

## Data boundary

The repository contains source, migrations, tests, and example configuration. Runtime data, credentials, recordings, model weights, and deployment secrets are intentionally excluded.
