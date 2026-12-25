import React, { useState } from 'react'
import { createPortal } from 'react-dom'
import { useParticipants } from '@livekit/components-react'
import { ArrowRightLeft } from 'lucide-react'
import { api, Modal, useApp, Avatar } from './common'

export function canTakeOver(m, p) {
  return (
    !p.isLocal &&
    !p.identity.startsWith('guest-') &&
    !p.identity.startsWith('rec-') &&
    (m.host === p.identity || m.participants.includes(p.identity)) &&
    !m.unavailable?.includes(p.identity)
  )
}

// Missing candidates must never silently change the selected recipient.
export function Handoff({ m, initial, close, leave, end, dirty }) {
  const participants = useParticipants()
  const options = participants.filter((p) => canTakeOver(m, p))
  const [target, setTarget] = useState(initial)
  const onlyCandidate = options.length === 1 ? options[0].identity : ''
  React.useEffect(() => {
    if (!target && onlyCandidate) setTarget(onlyCandidate)
  }, [target, onlyCandidate])
  const { busy, run, toast, user } = useApp()
  const leaving = !initial
  const available = options.some((p) => p.identity === target)
  const label = leaving ? '转交主持并离开' : '设为主持人'
  function transfer() {
    if (!available || dirty) return
    run(async () => {
      await api('meetings/' + m.id + '/roles', { op: 'transfer', uid: target, roleRev: m.roleRev || 0 })
      close()
      if (leaving) leave()
      toast('已将主持权转交给' + user(target).name)
    })
  }
  return createPortal(
    <Modal title={leaving ? '离开会议' : '转交主持'} close={close}>
      <div className="handoff">
        {leaving ? (
          <label>
            接任主持人
            <select
              value={available ? target : ''}
              disabled={busy || !options.length}
              onChange={(e) => setTarget(e.target.value)}
            >
              <option disabled value="">
                {options.length ? '选择在线参会人' : '暂无在线内部参会人'}
              </option>
              {options.map((p) => (
                <option key={p.identity} value={p.identity}>
                  {p.name} · {p.identity}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <div className="inline">
            <Avatar uid={initial} />
            <b>{user(initial).name}</b>
            <small>{initial}</small>
          </div>
        )}
        {target && !available ? (
          <p className="warn" role="alert">
            对方已离线，请重新选择。
          </p>
        ) : leaving && !options.length ? (
          <p>只有在线的内部参会人能接任。你可以取消并邀请同事，或结束会议。</p>
        ) : (
          <p>
            {leaving ? '转交后会议继续，你将离开。' : '转交后你将作为参会人留在会议中。'}
            创建者和最终主持人都可以审核、发布纪要。
          </p>
        )}
        {dirty && <p className="warn">还有未添加的笔记。请取消并保存或清空笔记后再转交。</p>}
        <button className="primary" disabled={!available || busy || dirty} onClick={transfer}>
          <ArrowRightLeft />
          {label}
        </button>
        {leaving && (
          <button className="danger" disabled={busy} onClick={end}>
            结束会议
          </button>
        )}
        <button className="text" disabled={busy} onClick={close}>
          取消
        </button>
      </div>
    </Modal>,
    document.body,
  )
}
