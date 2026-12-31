import React, { useEffect, useRef, useState } from 'react'
import { useParticipants, useLocalParticipant } from '@livekit/components-react'
import { Clock } from 'lucide-react'
import { api, useApp } from './common'
import './solo-idle.css'

const SOLO_IDLE_MS = 15 * 60 * 1000
const COUNTDOWN_SEC = 60

export default function SoloIdleGuard({ m, host, leave }) {
  const { toast } = useApp()
  const participants = useParticipants()
  const { localParticipant } = useLocalParticipant()
  const humanCount = participants.filter((p) => !p.identity.startsWith('rec-')).length
  const isSolo = humanCount === 1
  const speaking = !!localParticipant?.isSpeaking
  const rowCount = m.rows?.length || 0

  const lastActiveRef = useRef(Date.now())
  const closingRef = useRef(false)
  const [countdown, setCountdown] = useState(null)
  const [submitting, setSubmitting] = useState(false)

  // Reset activity timer when someone else joins, user speaks, or new rows arrive.
  useEffect(() => {
    if (!isSolo) {
      lastActiveRef.current = Date.now()
      setCountdown(null)
      return
    }
    if (speaking) {
      lastActiveRef.current = Date.now()
      if (countdown !== null) setCountdown(null)
    }
  }, [isSolo, speaking])

  useEffect(() => {
    lastActiveRef.current = Date.now()
  }, [rowCount])

  // Track user interaction while warning modal is closed.
  useEffect(() => {
    if (!isSolo || countdown !== null) return
    const bump = () => {
      lastActiveRef.current = Date.now()
    }
    window.addEventListener('keydown', bump)
    window.addEventListener('pointerdown', bump)
    return () => {
      window.removeEventListener('keydown', bump)
      window.removeEventListener('pointerdown', bump)
    }
  }, [isSolo, countdown !== null])

  // Poll idle duration every second when solo.
  useEffect(() => {
    if (!isSolo) return
    const timer = setInterval(() => {
      if (closingRef.current) return
      setCountdown((cur) => {
        if (cur === null) {
          return Date.now() - lastActiveRef.current >= SOLO_IDLE_MS ? COUNTDOWN_SEC : null
        }
        return cur > 0 ? cur - 1 : 0
      })
    }, 1000)
    return () => clearInterval(timer)
  }, [isSolo])

  async function performClose() {
    if (closingRef.current) return
    closingRef.current = true
    setSubmitting(true)
    try {
      if (host) {
        const res = await api('meetings/' + m.id + '/auto-close', {
          lastActiveMs: lastActiveRef.current,
        })
        toast(res?.action === 'cancelled' ? '无人参会且无记录，会议已自动取消' : '长时间无人互动，会议已自动结束')
      } else {
        toast('长时间独处且无互动，已自动离开会议室')
      }
      leave()
    } catch (e) {
      closingRef.current = false
      setSubmitting(false)
      setCountdown(null)
      lastActiveRef.current = Date.now()
      if (e?.message) toast(e.message)
    }
  }

  useEffect(() => {
    if (countdown === 0 && !closingRef.current) {
      void performClose()
    }
  }, [countdown])

  if (countdown === null) return null

  return (
    <div className="soloIdleOverlay" role="alertdialog" aria-modal="true" aria-labelledby="soloIdleTitle">
      <div className="soloIdleCard">
        <div className="soloIdleHead">
          <Clock size={20} />
          <h3 id="soloIdleTitle">会议室仅剩你一人</h3>
        </div>
        <p>
          已超过 15 分钟无其他成员或互动，将在 <strong>{countdown} 秒</strong> 后自动
          {host ? '结算会议（有内容将结束并生成纪要，无内容将自动取消）' : '离开会议室'}。
        </p>
        <div className="soloIdleActions">
          <button
            type="button"
            className="primary"
            disabled={submitting}
            onClick={() => {
              lastActiveRef.current = Date.now()
              setCountdown(null)
            }}
          >
            继续开会
          </button>
          <button type="button" disabled={submitting} onClick={() => void performClose()}>
            {host ? '立即结算会议' : '立即离开'}
          </button>
        </div>
      </div>
    </div>
  )
}
