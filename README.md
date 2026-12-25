# Turbo Meet

Turbo Meet is a self-hosted meeting workspace for browser meetings, local Chinese speech recognition, evidence-based minutes, and human-reviewed action items.

## Scope of this repository

- React and Vite web application
- Node.js API and meeting Agent
- LiveKit meeting transport
- PostgreSQL migrations and Docker Compose templates
- Local Paraformer ASR integration
- Optional local Qwen analysis
- Optional, explicitly authorized cloud ASR and text-model adapters
- Automated unit, browser, PostgreSQL, and LiveKit tests

The default design keeps recordings, transcripts, and local model inference inside the deployment environment. Cloud processing is disabled unless an administrator configures a provider and a meeting participant grants the corresponding authorization.

## Quick start

Requirements are Node.js 24, Docker Desktop, and a Chromium-based browser.

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run setup
npm.cmd run build
npm.cmd run launch
```

The local demo uses generated credentials and local data. Do not expose it to a network or import confidential recordings.

For a PostgreSQL and LiveKit deployment, use the templates in `compose.server.yaml` and the migration files in `migrations/`. Store passwords, LiveKit credentials, cloud keys, recordings, and model weights outside the repository.

## Development checks

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:postgres
npm.cmd run build
npm.cmd run diarization -- --status
```

The diarization command reports whether the optional local speaker-separation weights are installed. Shared-microphone diarization is not enabled in the normal meeting path until it has passed a Chinese evaluation set.

## Design notes

- The Agent extracts summaries, facts, decisions, questions, and task candidates in one evidence-linked model response.
- Meeting previews remain in memory until the meeting ends. A human reviews the post-meeting draft before publication.
- Final records require source references. Model output cannot publish tasks or send external messages by itself.
- Local ASR and external text analysis are separate choices. Cloud audio requires a separate authorization.
- See `CHANGELOG.md` for the first reproducible baseline and known limitations.

## Security

Do not commit `.env` files, database files, recordings, model weights, provider keys, invitation links, or production configuration. Review `git diff --cached` before every push.
