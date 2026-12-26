# PostgreSQL 集成测试

`test/postgres.test.mjs` 使用独立的 PostgreSQL 数据库运行迁移和数据层测试。测试会重建 `public` schema，因此只能连接临时测试数据库，不能连接生产库。

本地 Docker 运行示例：

```powershell
docker run -d --rm --name ameet-pg-test `
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=ameet `
  -p 127.0.0.1:55432:5432 postgres:17-bookworm

$env:AMEET_PG_TEST = '1'
$env:AMEET_PG_PASSWORD = 'postgres'
$env:PGHOST = '127.0.0.1'
$env:PGPORT = '55432'
$env:PGDATABASE = 'ameet'
npm.cmd run test:postgres

docker rm -f ameet-pg-test
```

也可以启动项目提供的本地 PostgreSQL 服务。密码只从环境变量读取，不写入 compose 文件：

```powershell
$env:POSTGRES_PASSWORD = '仅用于本机临时库的密码'
docker compose -f compose.postgres.yaml up -d --wait
$env:DATABASE_DRIVER = 'postgres'
$env:DATABASE_URL = 'postgres://postgres:仅用于本机临时库的密码@127.0.0.1:5432/ameet'
npm run check:migrations
```

正式服务器仍由 `compose.server.yaml` 的 `migrate` 服务使用 Docker Secret 执行迁移。应用启动和 `/readyz` 会核对全部迁移文件的编号、名称和 SHA-256 摘要，不再只检查某一个固定文件名。

GitHub Actions 使用独立的 PostgreSQL service。未设置 `AMEET_PG_TEST=1` 时，测试会跳过，普通 SQLite 测试只用于迁移完成前的兼容回归。
