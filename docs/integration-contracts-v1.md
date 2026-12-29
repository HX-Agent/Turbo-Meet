# F-406 统一身份与任务交换接口契约规范（v1.0）

本文档定义太韧会议（AMeet）一期预留的统一身份映射、任务创建/更新/取消、状态回执与错误响应契约，配合 [AMeet-integration-schemas.json](AMeet-integration-schemas.json) 与 [integration-examples-v1.json](integration-examples-v1.json) 交付。

> 边界说明：一期默认保持纯本地运行，不连接真实飞书、企业微信或 OA 租户；本地联调通过 `server/integration-sandbox.ts` 模拟器完成。模拟联调通过不等同于具体厂商真租户联调通过。

## 1. 公共必填包络字段

所有 `v1` 契约（`identityMappingV1`、`taskExchangeV1`、`taskExchangeReceiptV1`、`exchangeErrorV1`）均强制携带以下基础字段：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `schemaVersion` | `"1.0"` | 是 | 契约主/次版本标识 |
| `requestId` | `string (1..160)` | 是 | 单次请求的稳定追踪 ID（禁止控制字符） |
| `idempotencyKey` | `string (1..160)` | 除部分错误外必填 | 幂等键，同租户同来源同键同参数重放返回同一业务结果，异参数返回 `IDEMPOTENCY_CONFLICT` |
| `tenantId` | `string (1..48)` | 是 | 企业/租户范围标识（字母、数字、`_`、`.`、`-`） |
| `source` | `string (1..48)` | 是 | 来源系统标识（如 `飞书`、`企业微信`、`mock-office`），不得传 URL 或凭据 |
| `revision` | `integer` | 是 | 对象修订版本（身份映射与任务交换/回执为正整数 `>=1`，错误响应默认 `0`） |
| `occurredAt` | `integer (>0)` | 是 | 事件发生 Unix 毫秒时间戳 |

## 2. 四个版本化 Schema 与枚举值

### 2.1 `identityMappingV1`（版本化身份映射）
- 必填：`schemaVersion`、`requestId`、`idempotencyKey`、`tenantId`、`source`、`externalSubject`、`internalUid`、`revision`、`occurredAt`。
- 可选：`departmentId`（可空）、`enabled`（默认 `true`）、`expiresAt`（授权有效期毫秒时间戳）。
- 规则：管理员账号（`admin: true`）与已停用账号（`disabled: true`）禁止参与外部映射；后续二期接入单点登录时，OIDC `sub` 或 SAML `NameID` 统一映射到 `externalSubject`，再经本契约解析最小授权内部账号。

### 2.2 `taskExchangeV1`（版本化任务创建/更新/取消）
- 必填：`schemaVersion`、`eventId`、`requestId`、`idempotencyKey`、`tenantId`、`source`、`action`、`taskId`、`meetingId`、`projectId`、`revision`、`actorUid`、`occurredAt`、`payload`。
- `action` 枚举：`"create"` | `"update"` | `"cancel"`。
- `payload`（严格对象，禁止夹带会议原文/摘要/录音字段）：
  - `title`（必填，1–500）、`owner`（必填，内部 `uid`）、`due`（必填，`YYYY-MM-DD`）、`collaborators`（默认 `[]`，最多 200）、`status`（默认 `"pending"`）、`reason`（取消时必填，最多 600）。

### 2.3 `taskExchangeReceiptV1`（版本化状态回执）
- 必填：`schemaVersion`、`receiptId`、`requestId`、`idempotencyKey`、`tenantId`、`source`、`taskId`、`externalId`、`revision`、`status`、`outcome`、`occurredAt`。
- `status` 枚举：`"pending"` | `"doing"` | `"blocked"` | `"done"` | `"delay"` | `"wrong"` | `"cancelled"`。
- `outcome` 枚举：`"accepted"` | `"duplicate"` | `"rejected"` | `"conflict"` | `"timeout"` | `"failed"`。
- 规则：旧版本回执（`receipt.revision < currentRevision`）必须返回 `VERSION_CONFLICT` 拒绝覆盖；异常或取消状态必须携带 `note`；延期（`delay`）必须携带 `due`。

### 2.4 `exchangeErrorV1`（版本化错误响应）
- 必填：`schemaVersion`、`requestId`、`tenantId`、`source`、`revision`、`code`、`message`、`retryable`、`details`、`occurredAt`。
- `code` 枚举：
  - 鉴权与权限：`UNAUTHORIZED`、`FORBIDDEN`、`TENANT_MISMATCH`、`REVOKED`、`DISABLED_ACCOUNT`、`TRANSCRIPT_FORBIDDEN`
  - 幂等与版本：`VERSION_CONFLICT`、`IDEMPOTENCY_CONFLICT`
  - 参数与资源：`VALIDATION_ERROR`、`NOT_FOUND`
  - 通道与降级：`TIMEOUT`、`ADAPTER_DISABLED`

## 3. 权限矩阵与安全红线

| 能力 | 允许范围 | 拒绝条件与结果 |
| --- | --- | --- |
| 身份映射与解析 | 仅已授权租户与来源；管理员账号除外 | 跨租户 `TENANT_MISMATCH`、停用 `DISABLED_ACCOUNT`、撤权 `REVOKED` |
| 任务派发与回执 | 仅授权项目范围且在职内部账号 | 未授权项目 `FORBIDDEN`、旧版本 `VERSION_CONFLICT`、同键异参 `IDEMPOTENCY_CONFLICT` |
| 外部资源查询 | 仅最小字段的任务状态（`taskId/status/revision/due`） | 索取 `transcript` / `audio` / `raw_meeting_text` 一律拒绝 `TRANSCRIPT_FORBIDDEN` 并写 `audit_log` |
| 停用适配器 | 管理员随时关闭 `enabled: false` | 外部读写返回 `ADAPTER_DISABLED`，本地建会/纪要/任务照常运行 |
| 底层数据库 | 严禁向第三方开放直连 | 仅通过版本化 API / 适配器交互 |

## 4. 向后兼容策略

1. **次版本（`1.x`）**：只允许新增带默认值的可选字段或新增独立 `ports` 键；不得删除既有必填字段、收紧已有枚举或修改既有字段语义。
2. **主版本（`2.0`）**：涉及破坏性结构调整时，新增 `*V2` Schema 与独立路由/标识，保留 `v1` 至少一个过渡周期。
3. **契约防漂移**：`docs/AMeet-integration-schemas.json` 由 `contractSchemas()` 生成，CI 通过 `test/integrations.test.js` 校验运行时与交付 JSON Schema 完全一致；`docs/integration-examples-v1.json` 里的成功、拒绝与字段错误样例由 `test/integration-contracts.test.js` 持续回归校验。

## 5. 示例与本地联调夹具

- 可直接校验的成功、拒绝与字段错误 JSON 样例见 [integration-examples-v1.json](integration-examples-v1.json)。
- 本地安全模式联调入口：`server/integration-sandbox.ts`（管理端路由 `GET /api/integrations/sandbox`、`POST /api/integrations/sandbox/config`、`POST /api/integrations/sandbox/simulate`，均为管理员 `webOnly` 且默认不发起任何外部网络连接）。
