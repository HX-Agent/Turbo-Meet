# F-405 真实出席事实与月度统计明细回查

## 目标与红线

- 输出真实可核实的月度场次、时长、实际人次、人时，以及缺数/待核说明。
- **Q21 红线**：禁止输出任何个人费率、金额推断或无依据的会议效率结论。
- 企业时区固定 `Asia/Shanghai`（UTC+8），统计口径版本 `f405.v1`；两者由 `server/monthly-attendance.ts` 常量 `ENTERPRISE_TIMEZONE` 与 `STATS_POLICY_VERSION` 导出，并随每个统计接口返回。

## 存储契约（不新增迁移）

不新增 `migrations/*.sql`。出席补录与核实元数据持久化在 `meeting.attendanceFacts`，由 `server/postgres.js` 的 `save('meeting', value)` 写入 `meetings.body` JSONB，SQLite 模式写入 `records.body`。

```ts
{
  actualStartMs?: number | null,
  actualEndMs?: number | null,
  sharedDeviceSubjectIds: string[],
  manualAttendees: Array<{ uid, status: 'verified' | 'excluded', by, at, reason }>,
  history: Array<{ at, by, action, reason, uid? }>
}
```

- 结合现有 `002_attendance.sql` 的 `attendance_sessions`（真实连接区间）与 `004_project_reports.sql` 的 `meeting_effort`（既有日聚合，仅供旧报告使用）。
- 为避免 SSE 刷新与列表查询携带大字段：`server/domain.js` 的 `listFor()` 解构剔除 `attendanceFacts`；`server/postgres.js` 的 `listDocuments()` 使用 `(m.body-'context'-'guest'-'blocked'-'attendanceFacts') AS meta`。
- 统计专用查询读取有权查看的会议元数据和音轨，不加载纪要正文或转写。
- 人工补录、排除、修改实际起止时间与标记共用设备均要求非空 `reason`。服务端在 `by` 和 `at` 记录操作者与时间，校验人工补录与排除的成员身份，并在同一事务中更新事实、修订号和 `audit`。

## F-403 只读契约

只读消费 `meeting.speakerReview`（`version: 1`），不导入任何 F-403 新增文件，仅做运行时安全解析：

```ts
{
  version: 1,
  sharedTrackIds: string[],
  roles: Array<{
    roleId: string, label: string, trackId?: string | null,
    candidateUids: string[], mappedUid: string | null,
    confidence: 'high' | 'medium' | 'low' | 'unknown',
    status: 'unverified' | 'verified' | 'unknown' | 'conflict',
    verifiedBy?: string, verifiedAt?: number, note?: string
  }>,
  segments: Record<string, {
    segmentId: string, originalSpeaker: string, roleId: string | null,
    mappedUid: string | null, confidence: 'high' | 'medium' | 'low' | 'unknown',
    status: 'unverified' | 'verified' | 'unknown' | 'conflict',
    verifiedBy?: string, verifiedAt?: number
  }>
}
```

- `status === 'verified' && mappedUid` 计为已认证参会事实（`source: 'speaker_review'`）。
- `unverified` / `unknown` / `conflict` 角色写入 `pendingFacts`（`kind: 'unverified_role'`）。

## 出席事实提取

`extractMeetingAttendanceFacts(meeting, sessionRows, users)` 严格独立于 `meeting.participants`、`rsvp`、`consent_events`；邀请名单、RSVP、同意记录与声源数均不代替实际出席。

1. 过滤 `rec-*` 机器人，`guest-*` 访客连接单独计数 `guestConnections`，不计入内部人次/人时。
2. 按 `uid` 合并重连与多端区间。缺失离开时间时使用已有的 `last_seen_ms`，并记录不完整连接。参会证据须在已知的实际会议边界内有正时长。
3. `attendanceFacts.sharedDeviceSubjectIds` 直接标记共用设备。`speakerReview.sharedTrackIds` 通过 `meeting.media` 中对应音轨的 `uid`、`userId` 或 `subjectId` 关联设备。缺少归属时，只有唯一在线账号可作为设备匹配。未核实的设备记录为 `status: 'pending_verification', kind: 'shared_device'`，候选人不计为已认证出席。
4. 已核实的声源映射或人工补录可以认证共麦及线下人员。人工补录记录来源 `manual`、操作者、时间和原因。人工排除优先于其他来源，操作者与原因保留在 `excludedFacts` 中。已有明确处理结果的同一设备待核提示会收敛。

## 月度统计口径

`computeMonthlyStats` 与 `queryMonthlyDetails` 共享同一计算内核 `buildMonthly`，返回 `policyVersion: 'f405.v1'` 与 `timezone: 'Asia/Shanghai'`。

- 仅统计当前用户有权查看（`member(m, uid) && !m.blocked?.includes(uid)`）且已结束的真实会议；排除 `scheduled` / `live` / `processing` / `cancelled`、`m.example === true`、`m.purged` 以及重复导入会议。非创建者仅能看到已发布会议。
- 时区自然月 `[monthStartMs, nextMonthStartMs)` 两端均为 `Asia/Shanghai` 的月初零点。
- 当月实际开始的会议计 `meetingCount` 1 场及当场已认证 `participantVisits`（同人同场多端只计 1 人次，跨场累加）。
- 跨月会议在每个延续月计一次 `carriedCount` 并标记 `carriedOver: true`。当月时长取实际毫秒切片 `sliceDurationMs`，新场次和新增人次只计入开始月。
- 单场当月已认证人时 `personMs = sliceDurationMs * verifiedAttendeeCount`。
  - 60 分钟 3 人已认证 = 1 场、60 分钟、3 人次、3 人时。
  - 60 分钟 4 人 + 30 分钟 2 人 = 2 场、90 分钟、6 人次、5 人时。
- 缺少实际起止、缺少已认证出席或存在待核证据的会议计入 `pending`。原因代码有 `missing_duration`、`missing_attendance`、`shared_device`、`unverified_role` 和 `duplicate_import`。导入处理时间不能作为会议实际结束时间。
- `POST /api/meetings/:mid/import` 优先对转码前的原始上传字节计算 SHA-256，纯文本导入则散列规范化文本。按项目与 `importDigest` 在当前用户可见的已结束会议中选择最早创建的场次，创建时间相同时按会议 ID 比较。重复场次标为 `duplicate_import`，查询月份、会议 ID 和证据状态时沿用同一判定。

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/meetings/:mid/attendance-facts` | `webOnly`，仅 `m.host === req.uid`，校验 `rev`，强制 `reason`，写入 `audit` 与 `meeting.attendanceFacts` |
| `GET` | `/api/stats/monthly` | `month=YYYY-MM` 默认本月。可选 `project`、`mid`、`status=all\|verified\|pending`。返回筛选后的已认证总计和待核原因计数 |
| `GET` | `/api/stats/monthly/details` | 同样的参数与总计，附逐场证据明细 `rows` |

## 界面

- `web/MonthlyStats.jsx` 显示企业时区、口径版本、已认证总计和待核原因。可按月份、项目、证据状态筛选。展开场次可查看实际起止时间、人员核实来源与待核原因，也可跳转到会议详情。返回时从 `sessionStorage` 恢复月份和筛选。
- 入口：`web/Dashboard.jsx` 的 `Library`（全部会议页头）与 `web/ProjectReports.jsx`。
- 会议创建者可在会议详情的出席核实区填写实际起止时间、标记共用设备、补录或排除人员。所有操作共用页内原因字段。
