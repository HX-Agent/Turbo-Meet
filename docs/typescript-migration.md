# TypeScript migration boundary

Turbo Meet uses incremental TypeScript migration. The goal is stronger contracts at boundaries first, while keeping the running service compatible with the existing Node.js ESM layout.

## Current migrated surface

- `server/model-contracts.ts` defines browser and API model-management data.
- `server/models.ts` validates provider profiles, model policy, usage accounting, and cloud authorization.
- `server/agent-model.ts` validates model responses, evidence references, and anonymization boundaries.
- `server/agent.ts` types the meeting Agent context and model interaction boundary.
- `server/cloud-audio.ts` validates cloud transcription responses.
- `server/diarization.ts` types the optional local speaker-diarization adapter.
- `server/integration-contracts.ts` defines directory, message, business-reference, task-port, and F-406 versioned v1 exchange schemas.
- `server/integration-sandbox.ts` provides local-only identity/task adapters and receipt simulation fixtures for F-406.
- `server/task-port.ts` types the external task-system protocol and delivery records.
- `server/config.ts` types the runtime configuration and validates task-system settings.
- `server/integrations.ts` types directory synchronization, verified identities, messages, and business references.
- `server/audio.ts` types WAV conversion, local ASR scheduling, and transcription tracks.
- `server/extract.ts` types Chinese date parsing, transcript rows, rule extraction, and normalized analysis items.
- `server/structured-summary.ts` defines the versioned F-401 summary schema, evidence checks, and legacy fallback.
- `server/speaker-review.ts` defines the locked `meeting.speakerReview` contract, patch/preview/summary schemas, and shared-microphone speaker attribution helpers.
- `server/task-changes.ts` defines task correction proposals, delivery receipts, feedback schemas, and publish preview contracts.
- `server/monthly-attendance.ts` validates `meeting.attendanceFacts`, the read-only F-403 `speakerReview` contract, and F-405 monthly attendance statistics and detail queries.
- `server/meeting-lifecycle.ts` evaluates empty-room 10-minute cancellation protection, accurate last-departure end timestamps, and solo idle auto-close decisions.
- `web/Models.tsx` consumes the shared model-management types.

## Deliberately remaining in JavaScript

The database repository, HTTP route collection, meeting state machine, LiveKit recorder, reporting modules, and most React pages remain JavaScript or JSX. They have broader runtime coupling and need domain types, route tests, and UI behavior checks together. Renaming them without adding useful types would increase churn without improving safety.

## Migration rule

New cross-module data must have a Zod schema or a TypeScript type at its boundary. Modules are migrated when the boundary is stable and the existing tests cover the behavior. Runtime validation remains required because Node.js type erasure does not validate database rows, HTTP requests, or model responses.

Run `npm run typecheck` to check the migrated surface. `npm run build` runs the same check before producing web assets.
