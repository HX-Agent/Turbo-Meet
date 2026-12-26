# AMeet 项目状态

更新时间：2026-12-26

## 当前基线

- 主分支：`main`
- 正式数据库目标：PostgreSQL 17
- 主分支迁移版本：`001_pilot.sql` 至 `005_model_calls.sql`。F-402 PR #45 会新增 `006_followups.sql`
- CI：类型检查、迁移连续性、普通测试、PostgreSQL 集成测试和 Vite 构建
- SQLite：仅保留为本地体验、兼容回归和旧库迁移输入，不再新增 SQLite 专用业务能力

## 已完成

- LiveKit 会议、权限、主持人转移和会议生命周期
- 本地中文 ASR、可选云端模型、Agent 会中预览和会后整理
- PostgreSQL 连接池、事务、乐观版本和迁移摘要校验
- PostgreSQL 专项回归已覆盖出席、跨会事项、报告、作业幂等和模型计量
- 迁移目录会拒绝未按规范命名的 SQL 文件，并验证版本连续性
- F-401 结构化会议摘要 PR [#44](https://github.com/HX-Agent/Turbo-Meet/pull/44)
- F-402 待确认遗留事项 PR [#45](https://github.com/HX-Agent/Turbo-Meet/pull/45)
- PostgreSQL 统一迁移基础设施分支正在开发

## 当前工作重点

1. 合并 PostgreSQL 标准化 PR，并在内网空库执行全部迁移。
2. 将本地开发和普通测试逐步切换到临时 PostgreSQL。
3. 继续推进边界优先的 TypeScript 迁移，不与业务功能混合提交。
4. 建立浏览器会议和弱网测试的手动或定时任务。

## 暂未完成

- SQLite 运行路径尚未删除，旧数据迁移和恢复演练仍需保留。
- 主要业务模块仍有 JavaScript 文件，尚未完成契约目录和 OpenAPI 生成。
- 真实设备、弱网、GPU ASR 和外部办公系统联调不属于当前 CI 自动验收。
- F-401、F-402 子 Issue 尚未因代码合并和业务验收而关闭。

## 验收要求

每个功能 PR 至少执行以下命令：

```powershell
npm run typecheck
npm run check:migrations
npm test
npm run test:postgres
npm run build
git diff --check
```

PostgreSQL 测试必须连接临时数据库，禁止连接生产库。新的 SQL 迁移必须保持编号连续、已应用摘要不可变，并同步更新部署说明和测试。
