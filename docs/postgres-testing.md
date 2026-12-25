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

GitHub Actions 使用独立的 PostgreSQL service。未设置 `AMEET_PG_TEST=1` 时，测试会跳过，普通 SQLite 测试不需要数据库服务。
