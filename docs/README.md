# AMeet 文档索引

## 当前规范

- [项目状态](PROJECT_STATUS.md)
- [PostgreSQL 测试说明](postgres-testing.md)
- [结构化摘要](structured-summary.md)
- [待确认遗留事项](followups.md)
- [TypeScript 迁移](typescript-migration.md)
- [公开架构](public-architecture.md)

## 维护规则

- 数据库结构以 `migrations/` 为准，字段说明和迁移版本必须同步更新。
- API 和数据契约以服务端运行时校验与测试为准。
- 部署步骤以 `compose.server.yaml`、`deploy/docker/migrate.js` 和部署脚本为准。
- 验收结论写入对应 GitHub Issue 或 PR，不把临时截图和运行数据当作规范。

历史需求、演示截图和临时验收材料可以保留在本机工作区，但提交前必须确认它们属于正式文档范围。
