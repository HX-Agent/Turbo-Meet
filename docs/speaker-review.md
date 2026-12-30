# F-403 共用麦克风的发言人与责任人核对

本功能在不新增数据库迁移的前提下，把「共用麦克风」场景的发言人归属核对结果持久化在 `meeting.speakerReview`。
创建者（`m.host`）与审核主持人（`!agent && canReview(m, uid)`）在审核页核对本场角色、音轨与逐段归属；
普通参会人仅在会议发布后看到已核实的归属与核实状态，不暴露候选成员、角色草稿与核对历史。

## 存储契约（锁定）

`meeting.speakerReview` 对应 `server/speaker-review.ts` 的 `speakerReviewSchema` / `LockedSpeakerReview`，`version: 1`，字段为
`sharedTrackIds`、`roles`、`segments`、`history`。`server/postgres.js` 的 `save('meeting', value)` 自动将除
`rows/media/items/summary` 外的顶层字段写入 `meetings.body` JSONB（受 `generation` 乐观锁保护），SQLite 存入 `records`。
为避免 SSE 刷新与列表查询携带大字段：

- `server/domain.js` 的 `listFor()` 解构剔除 `speakerReview`；
- `server/postgres.js` 的 `listDocuments()` 使用 `(m.body-'context'-'guest'-'blocked'-'speakerReview') AS meta`。

角色编号仅限本场有效（`role-A` / `role-B` / `role-C` …），由 `initSpeakerReview(meeting)` 仅根据当前会议 `meeting.rows`
（识别 `说话人A`、`说话人1`、`角色A`、`Speaker 1` 等标签）与 `meeting.media` 生成，默认至少 3 个角色，
所有未核实角色 `mappedUid: null`、`status: 'unverified'`。绝不读取历史会议角色，绝不改写 `meeting.rows[].speaker` 或 `text`。

## 接口

| 方法与路径 | 权限 | 说明 |
| --- | --- | --- |
| `GET /api/meetings/:mid/speaker-review` | `webOnly` + `m.host` 或 `canReview` | 返回 `review`（未初始化时按当前会议生成）、`speakerView`、`speakerAttendance` |
| `POST /api/meetings/:mid/speaker-review/preview` | 同上，限审核中 | 校验 `rev`，返回受影响的片段与纪要条目，以及已核实出席人数变化；不修改会议 |
| `POST /api/meetings/:mid/speaker-review` | 同上，限审核中 | 校验 `rev === meeting.rev`（否则 409），在事务内保存核对与审计记录，返回最新 `rev` |

访客、普通参会人、`blocked` 成员及 agent token 均被拒绝（403/404）。
`GET /api/meetings/:mid/audio/:track` 在 `m.status !== 'published'` 时仅 `m.host` 或 `!req.agent && canReview(m, req.uid)` 可回听；
发布后仅内部成员可以回听，`blocked` 成员也禁止回听。原文到期清除时一并清除发言人核对与历史。

## 核心函数（`server/speaker-review.ts`）

- `initSpeakerReview(meeting)`：生成本场初始 `LockedSpeakerReview`，不读写历史会议。
- `previewSpeakerReview(meeting, patch, users?)`：非破坏性影响预览。
- `applySpeakerReview(meeting, patch, actor, users?)`：Zod 校验 patch、校验 `rev`、校验 `mappedUid` 必须为有效且未停用的目录用户或显式 `null` + `status: 'unknown'`；支持 `sharedTrackIds`、按角色映射/新增角色、单片段覆盖映射与 `batchConfirm`；记录 `before`/`after`、`verifiedBy: actor`、`verifiedAt: Date.now()` 到 `history`；不改写 `meeting.rows` 与 `item.owner`。
- `presentSpeakerView(meeting, users?, { publicOnly })`：返回原始发言标签、核实状态、核实姓名及归属来源；公开视图省略角色草稿、候选、置信度与核实人记录。
- `summarizeSpeakerAttendance(meeting)`：返回 `{ verifiedUids, sharedTrackIds, unverifiedRoleCount, conflictSegmentCount }`。已核实人员从实际片段的核实结果去重，空角色和未核实身份不计入。

角色映射会传播到该角色下未被单独覆盖的片段。审核人可直接选择成员、批量确认或重新绑定已核实的角色来解决冲突。批量历史保存所选角色及所有受影响片段的前后状态。

## 行动项抽取与发布

共麦或归属待核实的片段，只能凭对应任务短句中明确指定的唯一、有效目录成员提取负责人。设备登录身份、本场角色、含混指代及同名成员不能作为自动派发依据。审核人可按目录 UID 明确选择负责人。发言人核对会更新原文和纪要中的归属显示及出席统计，行动项负责人由纪要审核单独维护。

包含发言归属冲突引用的任务须先核对或暂缓。未核实共麦原文支持的任务须有唯一明确的文本指派或由审核人选择有效负责人。将问题任务标为暂缓后，可以发布其他有据任务。

## 界面

`web/SpeakerReview.jsx` 在审核页显示「共麦发言人核对」卡片，发布详情在原文及引用条目中显示已核实的归属：

- 勾选本场共用麦克风音轨；
- 将至少 3 个本场角色映射到目录成员或显式保留「未知」，可新增角色；
- 按「全部 / 未知 / 冲突 / 低置信度 / 待核实」筛选片段，点击回听音轨并定位到 `Math.max(0, (row.at || 0) - (track.offset || 0))`；
- 逐段修改归属、批量确认、展示核实人姓名与时间、预览影响；
- 保存失败保留未保存表单草稿并展示错误提示；不使用浏览器原生 `prompt()`。
