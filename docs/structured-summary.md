# F-401 结构化摘要

会议仍保留兼容性的 `summary` 文本字段，同时保存 `structuredSummary`。

```json
{
  "version": 1,
  "purpose": {"id": "purpose", "text": "确认交付范围", "refs": ["segment-id"]},
  "problems": [
    {
      "id": "item-id",
      "title": "接口是否仍待联调",
      "status": "pending",
      "handling": "安排联调",
      "result": "",
      "refs": ["segment-id"]
    }
  ],
  "results": [
    {
      "id": "item-id",
      "kind": "decision",
      "title": "采用方案 A",
      "status": "pending",
      "reason": "",
      "refs": ["segment-id"],
      "confirmed": false
    }
  ],
  "unresolved": [],
  "source": {"revision": 4, "generatedAt": 1735000000000, "engine": "本地规则"}
}
```

`status` 用于区分 `resolved`、`partial`、`pending` 和 `insufficient`。所有引用必须存在于当前会议转写片段。发布时，无引用的字段只能明确标记为 `insufficient`，不能借此变成正式结论。正式决策仍需要独立的授权签认。

结构化摘要和普通条目一起进入草稿版本和审计记录。旧会议没有该字段时，读取接口会从已有摘要和条目生成兼容视图，不修改原记录。
