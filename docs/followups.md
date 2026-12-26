# F-402 待确认遗留事项

F-402 将会后仍未确认的问题保存为独立的 `followup` 记录。生产环境使用 PostgreSQL 的 `followups` 表，记录主体放在 `body jsonb` 中。SQLite 只用于本地回归测试，不是内网部署的数据源。

## 记录格式

```json
{
  "id": "followup:<source-meeting-id>:<source-item-id>",
  "kind": "followup",
  "project_id": "项目编号",
  "source": {"mid": "来源会议", "item": "来源问题条目", "revision": 4},
  "title": "供应商接口是否需要继续研究",
  "reason": "缺少联调结果",
  "refs": ["转写片段 ID"],
  "suggestedOwner": "",
  "status": "pending",
  "needsReview": false,
  "task_id": null,
  "carried": [],
  "history": []
}
```

`id` 由来源会议和来源条目组成。重复发布或重试只更新同一条记录。状态包括 `pending`、`needs_review`、`resolved` 和 `converted`。待确认事项没有任务、通知和逾期提醒。来源条目被新版本移除时保留记录并标记 `needs_review`，不会静默关闭。

## 接口

- `GET /api/followups?project=<项目>&mid=<当前会议>` 返回当前用户可见的待确认事项和来源证据状态。
- `POST /api/meetings/:mid/followups/carry` 由会议创建者把事项带入后续会议。重复调用保持幂等，不生成重复记录。
- `POST /api/meetings/:mid/followups/:id/convert` 由会议创建者填写责任人和截止日期后显式转为一条本地任务。任务的 `origin.followup_id`、来源会议和条目会保留，重复转换被拒绝。

跨会议读取先按当前用户可见的已发布会议过滤，再返回来源信息。原文过期或被清理时，事项仍可审计，但 `evidence` 为 `false`。
