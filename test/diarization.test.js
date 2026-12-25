import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeDiarizationSegments, diarizationStatus } from '../server/diarization.ts'

test('共享麦分离 · 无权重时保持不可用，不影响普通 ASR', () => {
  const status = diarizationStatus()
  assert.equal(status.provider, 'cpu')
  assert.equal(status.available, false)
  assert.match(status.reason, /missing_/)
})

test('共享麦分离 · 只接受有效区间并按时间排序', () => {
  assert.deepEqual(
    normalizeDiarizationSegments(
      [
        { start: 2, end: 3, speaker: 1 },
        { start: -1, end: 0.1, speaker: 0 },
        { start: 5, end: 4, speaker: 2 },
        { start: 1, end: 1.02, speaker: 0 },
        { start: 0.5, end: 1.5, speaker: 0 },
        { start: 1.5, end: 2.5, speaker: 0 },
        { start: 1, end: 2, speaker: -1 },
      ],
      3,
    ),
    [
      { start: 0, end: 0.1, speaker: 0 },
      { start: 0.5, end: 1.5, speaker: 0 },
      { start: 1.5, end: 2.5, speaker: 0 },
      { start: 2, end: 3, speaker: 1 },
    ],
  )
  assert.throws(() => normalizeDiarizationSegments([], 0), /时长/)
})
