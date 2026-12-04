---
title: 后端技术栈与面试考点：写给前端转全栈
description: 沿股票交易复盘 Agent 的真实代码，讲清请求链路、PG 队列、租约与心跳、事务边界、幂等键和 Outbox，每节附面试回答要点。
date: 2026-12-03
tags: [后端, FastAPI, PostgreSQL, 面试]
slug: backend-tech
repo: https://github.com/zhanglin-doudou/stock-analyze/blob/master/docs/blog
---

# 后端技术栈与面试考点（写给前端转全栈）

> 目标读者：熟悉 React / TypeScript / 浏览器请求模型，但没有系统写过后端服务的前端工程师。
> github: https://github.com/zhanglin-doudou/stock-analyze  
> 本文不按“技术百科”讲，而是沿着本仓真实代码走一遍：**请求进来发生什么、任务怎么排队、worker 怎么不丢任务、事务边界在哪、OpenAPI 契约怎么保证前后端不漂移**。每节末尾给出面试里最容易被追问的点，以及本仓的实际答案。
>
> 代码入口：`backend/`；架构约定：根目录 [AGENTS.md]($repo/../../AGENTS.md)；契约目录：[API-Catalog.md]($repo/../architecture/v2/API-Catalog.md)。

---

## 1. 先建立后端心智模型

前端最熟悉的是：`点击 → fetch → loading → setState → 渲染`。

后端同样是一条链，只是状态不在内存里，而在**请求上下文、数据库事务、进程**三者之间：

```
HTTP 请求
  → ASGI 中间件（request_id / 安全头 / 指标 / 日志）
  → FastAPI 路由（严格校验 query / body）
  → 依赖解析（凭证 → 租户上下文 → 数据库会话）
  → 应用层用例（ledger / review）
  → 仓储 + SQLAlchemy
  → PostgreSQL（RLS 再过滤一次）
  → 响应（JSON 或 202 + Location）
```

长任务不在这条链里做完，而是：

```
API 只写一行 platform.job（PENDING）并立即返回 202
  → 独立 worker 进程用 SELECT ... FOR UPDATE SKIP LOCKED 领取
  → 执行期间心跳续租
  → 完成后写终态 + 事件
  → 前端通过 GET /jobs/{id} 轮询或 SSE 订阅
```

把这张图记住，后面的 JWT、PAT、租约、心跳、单飞、worker、OpenAPI 都只是这张图上的某个局部。

### 前端概念对照

| 前端世界 | 后端对应物 | 本仓位置 |
|---|---|---|
| `AbortController` 取消请求 | 任务取消是**协作式检查点**，不是杀进程 | `JobQueue.request_cancel` / `is_cancel_requested` |
| Redux 存 UI 状态 | PostgreSQL 是唯一事实源；进程内存不存业务状态 | `platform.*` / `ledger.*` / `review.*` |
| `useEffect` cleanup | 应用启动/关闭钩子 | `app.py` 的 `lifespan` |
| Jest fake timers | 注入 `FrozenClock`，不用 `sleep` 测时间 | [clock.py]($repo/../../backend/packages/contracts/src/stock_contracts/clock.py) |
| 轮询接口 | `GET /jobs/{id}`；SSE 只是优化，轮询仍兜底 | [jobs.py]($repo/../../backend/services/api/src/stock_api/routers/jobs.py) |
| 表单校验 | Pydantic `StrictModel` + 严格 query 参数 | [schemas.py]($repo/../../backend/services/api/src/stock_api/schemas.py) / [routing.py]($repo/../../backend/services/api/src/stock_api/routing.py) |

---

## 2. 技术栈地图与分层

### 2.1 技术栈

| 层 | 技术 | 说明 |
|---|---|---|
| Web 框架 | FastAPI | 基于 Starlette / ASGI，异步 |
| ORM | SQLAlchemy 2.0 async | 显式事务、显式 `user_id` |
| 驱动 | asyncpg | PostgreSQL 异步驱动 |
| 迁移 | Alembic | 含 RLS 策略、schema 版本 |
| 数据库 | PostgreSQL 16 | 多 schema + RLS + JSONB + 部分唯一索引 |
| 队列 | PostgreSQL 表 | 不引入 Redis / RabbitMQ |
| Worker | 独立 Python 进程 | 轮询 + 租约 + 心跳 |
| 契约 | OpenAPI 3 + 快照 | `contracts/openapi.json` → 前端 TS 类型 |
| 质量 | ruff / mypy strict / import-linter / pytest | 分层违规会阻断 |

### 2.2 分层不是“目录好看”，是 import-linter 强制的

```
stock_contracts   零依赖：DTO / 枚举 / 错误码 / Clock 端口
stock_core        只依赖 contracts：纯计算、标度整数、FIFO
stock_platform    只依赖 contracts/core：DB、配置、队列、幂等、RLS
stock_ledger      依赖上面三层：流水域模型与用例
stock_review      业务域：回合/净值/资产/指标
stock_api         顶层：HTTP 适配
stock_worker      顶层：任务消费
```

规则在根 [AGENTS.md]($repo/../../AGENTS.md) 的 L1–L5，`make typecheck` 会跑 `lint-imports`。**下层不能 import 上层**——这条约束决定了为什么 DTO 要上提到 contracts，而不是从 api 里直接拿。

面试可讲：分层依赖倒置的好处是 core 可以 100% 单测（`make test-p2` 里 core 覆盖率门槛 100%），不拖数据库。

---

## 3. 认证与授权：JWT、Refresh Token、PAT

### 3.1 三种凭证

本仓同时支持：

| 凭证 | 形态 | 存放 | 适用 |
|---|---|---|---|
| Access JWT | `Authorization: Bearer <jwt>` | 客户端持有，服务端不存 | 浏览器会话 |
| Refresh Token | 随机串 | 数据库只存 SHA-256 哈希 | 换新 access |
| PAT | `X-API-Key: pat_xxx` 或 Bearer | 数据库只存 SHA-256 哈希 | 脚本 / 个人自动化 |

凭证解析在 [deps.py]($repo/../../backend/services/api/src/stock_api/deps.py#L102-L158) 的 `resolve_credential()`：

```python
if authorization and x_api_key:
    raise ApiError(ErrorCode.MULTIPLE_CREDENTIALS)   # 同时给两种 → 401
...
if raw.startswith("pat_"):
    return await _resolve_pat(request, raw)          # 先按前缀分流
claims = state.tokens.decode_access(raw)             # 否则当 JWT
```

**为什么先看前缀**：PAT 和 JWT 都是 Bearer 形态，靠 `pat_` 前缀区分，避免把 PAT 当 JWT 解析后报一个误导性的“签名错误”。

### 3.2 Access JWT 的真实实现

[security.py]($repo/../../backend/packages/platform/src/stock_platform/security.py#L109-L152)：

```python
payload = {
    "sub": str(user_id),
    "role": role,
    "tenant": str(user_id),
    "jti": str(uuid.uuid4()),
    "iat": int(issued.timestamp()),
    "exp": int(expires.timestamp()),
}
jwt.encode(payload, self._secret, algorithm=self._algorithm)   # 默认 HS256
```

- 默认 TTL `ACCESS_TOKEN_TTL_SECONDS = 900`（15 分钟），见 [constants.py]($repo/../../backend/packages/contracts/src/stock_contracts/constants.py#L34-L35)。
- 算法可配，默认 HS256；生产环境会校验 `STOCK_JWT_SECRET` 不能是开发默认值且长度 ≥ 32（[config.py]($repo/../../backend/packages/platform/src/stock_platform/config.py#L215-L221)）。
- 解析时区分两类错误：

```python
except jwt.ExpiredSignatureError:
    raise ApiError(ErrorCode.TOKEN_EXPIRED)      # 过期
except jwt.PyJWTError:
    raise ApiError(ErrorCode.TOKEN_REVOKED)      # 签名/格式错误，统一按“无效”处理
```

**注意一个面试高频追问**：JWT 是 stateless 的，服务端默认**无法在过期前主动作废**。所以本仓的策略是：

- access 只活 15 分钟；
- 真正的“长期会话”是数据库里的 refresh token；
- logout / 改密撤销的是 refresh 和 PAT，**已签发的 access 在剩余 TTL 内仍然可用**。

如果面试官问“怎么让 JWT 立即失效”，正确回答不是“删掉”，而是列方案并说清代价：

1. 短期 access + 刷新时查库（本仓做法）；
2. 维护 jti 黑名单（Redis / DB），每次校验多一次查询；
3. 引入 token version / `password_changed_at`，校验时比对；
4. 改用服务端 session。

本仓的 `jti` 已经写进 claims，为将来的黑名单留了口子，但当前没有实现黑名单——**不要把“有 jti”说成“已实现撤销”**。

### 3.3 Refresh Token：轮换 + 复用检测

签发在 [auth.py]($repo/../../backend/services/api/src/stock_api/routers/auth.py#L85-L119)，刷新在 [auth.py]($repo/../../backend/services/api/src/stock_api/routers/auth.py#L512-L555)：

```python
raw, digest = generate_refresh_token()      # 明文只返回给客户端
await RefreshTokenRepository(session).issue(
    user_id=user.id,
    token_hash=digest,                      # DB 只存 SHA-256
    ttl_seconds=settings.refresh_ttl_seconds,
    family_id=record.family_id,             # 同一条会话链
    ...
)
await repo.revoke(record, now=now)          # 旧 token 立刻作废
record.replaced_by = new_record.id
```

关键机制：

1. **轮换**：每次刷新都换新 refresh，旧的立即 `revoked_at`。
2. **家族**：同一登录会话的所有 refresh 共享 `family_id`（[tokens.py]($repo/../../backend/packages/platform/src/stock_platform/repositories/tokens.py#L25-L62)）。
3. **复用检测**：如果收到一个已撤销的 refresh，说明可能被窃取并重放，`revoke_family()` 把整族全部撤销，返回 `TOKEN_REUSED`。

```python
elif record.revoked_at is not None:
    await repo.revoke_family(record.family_id, now=now)
    failure = ErrorCode.TOKEN_REUSED
```

**为什么 DB 只存哈希**：数据库泄露时，攻击者拿不到可直接使用的 refresh token。这和密码哈希是同一个思路，但 refresh 是高熵随机串，用 SHA-256 足够，不需要 Argon2 的慢哈希。

**为什么 access 用 JWT、refresh 用数据库**：access 每个请求都要校验，追求无状态和低延迟；refresh 只在刷新时用一次，追求可撤销和可检测重放。

### 3.4 PAT：给脚本用的长期令牌

生成在 [security.py]($repo/../../backend/packages/platform/src/stock_platform/security.py#L102-L106)：

```python
secret = "".join(secrets.choice(PAT_ALPHABET) for _ in range(43))
raw = f"pat_{secret}"
return raw, raw[:8], sha256_hex(raw)     # 明文 / 前缀 / 哈希
```

- 明文 `pat_<43 位字母数字>` **只在创建响应里出现一次**；
- 列表只返回 `prefix`（如 `pat_ab12`），不返回明文；
- 创建只能由 **access 会话**发起，PAT 不能自我复制（[tokens.py]($repo/../../backend/services/api/src/stock_api/routers/tokens.py#L47-L50)）：

```python
if ctx.credential is None or ctx.credential.kind != "access":
    raise ApiError(ErrorCode.INSUFFICIENT_SCOPE, detail="创建令牌需要会话登录凭证")
```

- 默认 90 天，最长 365 天（`PAT_MAX_DAYS`）；
- 校验时查库并比对哈希（[deps.py]($repo/../../backend/services/api/src/stock_api/deps.py#L133-L158)），同时检查 `revoked_at`、`expires_at`、所属账号状态；
- **PAT 不存角色**，而是每次从 `platform.user` 读真实角色：

```python
role = Role(owner.role)
```

这是一个容易踩的权限坑：如果图省事在 PAT 校验里硬编码 `Role.USER`，管理员用 JWT 创建的 PAT 就会被降级，绕过 `ADMIN_CANNOT_READ_TRADES` 这类身份越权防线。代码注释里专门写了这一点。

### 3.5 角色不是“业务权限”，是身份边界

`TenantContext`（[tenant.py]($repo/../../backend/packages/platform/src/stock_platform/tenant.py)）提供三层检查：

```python
ctx.require_user()          # 必须登录
ctx.require_write()         # access 或带 write scope 的 PAT
ctx.require_admin()         # 必须是 admin
ctx.forbid_admin_trades()   # admin 反而不能读写业务明细
```

最后一条是产品规则：**运维管理员不是“超级用户”**。admin 读交易明细会返回 403 `ADMIN_CANNOT_READ_TRADES`，这是身份越权，不是资源归属越权。

而跨账号访问资源，一律返回 **404 `NOT_FOUND`**，不能返回 403——403 会泄露“这个资源存在但不属于你”。

### 3.6 面试速查：认证

| 问题 | 回答要点 |
|---|---|
| JWT 和 Session 怎么选？ | JWT 无状态、易水平扩展，但难撤销；Session 易撤销但需要共享存储。本仓 access 15 分钟 + refresh 查库，折中。 |
| 为什么 access 短、refresh 长？ | access 每个请求都用，泄露窗口要短；refresh 只换票，放数据库可撤销。 |
| 为什么 refresh 要轮换？ | 降低长期令牌泄露价值；配合家族撤销可检测重放。 |
| 为什么 PAT 不存明文？ | 与密码同理，DB 泄露不直接泄露可用凭证；前缀用于展示和排查。 |
| 多凭证同时出现怎么办？ | 直接 401 `MULTIPLE_CREDENTIALS`，避免歧义。 |
| admin 为什么不能读交易？ | 最小权限 + 隐私边界；这是产品约束，不是技术限制。 |

---

## 4. 多租户隔离：应用层过滤 + PostgreSQL RLS

### 4.1 两层防线

第一层：仓储方法必须显式收 `user_id`（根 AGENTS.md 铁律 3）：

```python
async def get_for_user(self, session, user_id: uuid.UUID, job_id: str) -> Job | None:
    return await session.scalar(
        select(Job).where(Job.user_id == user_id, Job.id == job_id)
    )
```

第二层：PostgreSQL Row Level Security。

> RLS 的核心思想是，你通过 CREATE POLICY 定义一条布尔表达式策略。当用户查询一张已启用 RLS 的表时，PostgreSQL 会自动将该策略的表达式作为一个隐式的 WHERE 条件，附加到用户的原始查询上。例如，若策略为 USING (user_id = current_setting('app.user_id')::int)，那么用户执行 SELECT * FROM orders 时，实际效果等同于: SELECT * FROM orders WHERE user_id = current_setting('app.user_id')::int;

也就是，在每个租户事务前先执行：

```sql
select set_config('app.user_id', :uid, true)
```

`true` 表示 `SET LOCAL`，**只在当前事务内有效**，事务结束自动失效，避免连接池串号。实现在 [db.py]($repo/../../backend/packages/platform/src/stock_platform/db.py#L69-L104)：

```python
@asynccontextmanager
async def session(self, *, user_id: UUID | None = None, begin: bool = True):
    async with self.sessionmaker() as session:
        if begin:
            async with session.begin():
                if user_id is not None:
                    await set_tenant(session, user_id)
                yield session
```

迁移里的策略（以 [0002_platform_tenant_rls.py]($repo/../../backend/migrations/versions/0002_platform_tenant_rls.py#L58-L76) 为例）：

```sql
ALTER TABLE platform.job ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON platform.job
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
```

`current_setting(..., true)` 在变量未设置时返回 `NULL`，`NULLIF(..., '')` 把空串也变成 `NULL`，比较结果不成立——**fail-closed**：忘了设置租户变量，就查不到任何行。

### 4.2 为什么 API 和 worker 用不同角色

- `stock_owner`：迁移、测试 TRUNCATE、队列控制面；
- `stock_app`：API / worker 业务读写，`NOBYPASSRLS`；
- `stock_backup`：只读。

Worker 里有两个连接池（[runner.py]($repo/../../backend/services/worker/src/stock_worker/runner.py#L38-L56)）：

```python
self.db = Database(self.settings, role="app")          # 数据面：handler 用，受 RLS
self.queue_db = Database(self.settings, role="owner")  # 控制面：claim/reap/heartbeat
```

为什么要拆？因为 worker 在**领取任务之前**不知道自己将处理哪个用户，必须跨租户扫描 `platform.job`；而 handler 一旦拿到 `user_id`，就必须回到 app 角色的租户事务里写业务表。这不是“运行时用 owner”，而是**控制面与数据面分离**。

### 4.3 哪些表没有 RLS

[0002 迁移的注释]($repo/../../backend/migrations/versions/0002_platform_tenant_rls.py#L21-L34)列得很清楚：`platform.user`、`refresh_token`、`api_token`、`login_attempt`、`rate_limit_bucket` 等认证前置表不启用 RLS，因为登录时还不知道 `user_id`。这些表靠仓储层的显式条件约束。

### 4.4 面试速查：多租户

| 问题 | 回答要点 |
|---|---|
| 只靠应用层过滤够不够？ | 不够。漏一个 `where user_id` 就串号。RLS 是第二道防线，且 fail-closed。 |
| RLS 变量为什么用 `SET LOCAL`？ | 事务级，连接归还不会残留；`SET SESSION` 会污染连接池。 |
| 跨账号为什么返回 404？ | 不泄露资源存在性；403 等于承认“存在但你没权限”。 |
| 为什么 worker 需要 owner？ | 跨租户领取/回收任务属于控制面；handler 仍用 app + 租户事务。 |
| RLS 有性能问题吗？ | 谓词会走 `user_id` 索引；本仓业务表普遍有 `(user_id, ...)` 复合索引。 |

---

## 5. PG 队列：为什么不用 Redis / Celery

### 5.1 表结构

`platform.job`（[models.py]($repo/../../backend/packages/platform/src/stock_platform/models.py#L169-L217)）关键字段：

| 字段 | 作用 |
|---|---|
| `kind` | 任务类型，如 `import_commit` / `rebuild_rounds` |
| `scope_key` | 单飞范围，如 `user_id:preview_id` |
| `dedupe_key` | `kind:scope:params_hash` |
| `canonical_params` / `params` | 参数及确定性序列化 |
| `status` | pending / running / succeeded / failed / cancelled |
| `priority` | 越小越先 |
| `attempt` / `max_attempts` | 重试 |
| `available_at` | 延迟/退避后可领取时间 |
| `lease_until` | 租约到期时间 |
| `heartbeat_at` | 最近心跳 |
| `cancel_requested` | 协作式取消标记 |
| `progress` / `stage` / `message` | 进度 |
| `result` / `result_ref` | 结果 |

单飞靠部分唯一索引（[0001 迁移]($repo/../../backend/migrations/versions/0001_phase1_schema.py#L582-L589)）：

```sql
CREATE UNIQUE INDEX uq_job_single_flight
ON platform.job (kind, scope_key)
WHERE status IN ('pending', 'running');
```

**只在活跃状态唯一**：终态任务不占索引，所以同一 `scope_key` 跑完后可以再跑一次。

### 5.2 入队：单飞 + 配额 + 参数摘要

[enqueue()]($repo/../../backend/packages/platform/src/stock_platform/jobs.py#L66-L136) 的顺序很讲究：

1. 规范化参数，去掉 `request_id`、`trace_id` 等易变字段，算 SHA-256；
2. 查同 `kind + scope_key` 的活跃任务：
   - 同参数 → 直接复用，返回 `(existing_id, True)`；
   - 异参数 → 409 `JOB_ALREADY_RUNNING`，**不能静默复用**，否则会跑错区间/模式；
3. 查该用户活跃任务数，超过 `USER_CONCURRENT_LIMIT=4` → `QUOTA_EXCEEDED`；
4. `INSERT ... ON CONFLICT DO NOTHING RETURNING id`；
5. 如果并发竞态导致没插进去，再查一次活跃任务，按同参/异参处理。

```python
def canonical_params(params):
    volatile = {"request_id", "idempotency_key", "trace_id", "ts"}
    cleaned = {k: v for k, v in params.items() if k not in volatile}
    return json.dumps(cleaned, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)
```

还有 `_INTERNAL_PARAMS = {"batch_id"}`：`batch_id` 是服务端每次请求新生成的内部参数，不能参与摘要，否则同一个业务请求第二次提交会被误判为“异参”。

### 5.3 领取：`FOR UPDATE SKIP LOCKED`

[claim()]($repo/../../backend/packages/platform/src/stock_platform/jobs.py#L202-L236)：

```python
selection = (
    select(Job.id)
    .where(
        Job.status == JobStatus.PENDING,
        Job.available_at <= now,
        Job.cancel_requested.is_(False),
    )
    .order_by(Job.priority, Job.available_at, Job.created_at)
    .with_for_update(skip_locked=True)
    .limit(1)
)
claimed = await session.scalar(
    update(Job)
    .where(Job.id == selection.scalar_subquery())
    .values(
        status=JobStatus.RUNNING,
        attempt=Job.attempt + 1,
        started_at=now,
        lease_until=now + timedelta(seconds=LEASE_SECONDS),
        heartbeat_at=now,
    )
    .returning(Job.id)
)
```

两个关键点：

- `SKIP LOCKED`：多个 worker 同时抢，直接跳过别人已锁住的行，不会互相等待；
- **先 `SELECT ... FOR UPDATE` 再 `UPDATE`**，且用条件更新，保证“检查 + 改状态”原子化。如果先 SELECT 再在应用里判断，会有 TOCTOU 竞态。

### 5.4 为什么本仓不引入 Redis / Celery

| 维度 | PG 队列（本仓） | Redis / Celery |
|---|---|---|
| 运维复杂度 | 已有 PG，无需新组件 | 多一个高可用组件 |
| 事务一致性 | 入队和业务写库可同事务 | 需要 outbox / 双写 |
| 延迟 | 轮询，空闲 `sleep(0.4)` | 阻塞弹出，延迟更低 |
| 吞吐 | 单表 + SKIP LOCKED，适合中小规模 | 更高吞吐 |
| 可观测 | SQL 直接查 job 表 | 需要额外面板 |

结论：**规模不大时，用数据库当队列是合理工程取舍**；面试时不要把它说成“比 Redis 更好”，而要说“当前规模下少一个组件、事务更简单”。

### 5.5 面试速查：队列

| 问题 | 回答要点 |
|---|---|
| `SKIP LOCKED` 解决什么？ | 多消费者竞争同一批行时，跳过已锁行，避免排队和死锁。 |
| 为什么不用 `SELECT` + 应用判断？ | 有竞态；必须锁行或条件更新。 |
| 单飞和幂等键有什么区别？ | 单飞防“同一资源同时跑两个任务”；幂等键防“同一个 HTTP 请求重试两次”。两者可以同时用。 |
| 任务重复执行怎么办？ | 队列是 at-least-once；业务侧靠去重键、唯一索引、幂等写入兜底。 |
| 消息丢了怎么办？ | 任务在 PG 里，不会丢；worker 崩溃靠租约回收。 |
| 为什么有 `priority` 还要 `available_at`？ | 前者是业务优先级，后者是重试退避/延迟执行。 |

---

## 6. 租约、心跳、回收：worker 崩了任务怎么办

### 6.1 三个常量

```python
LEASE_SECONDS = 90        # 租约 90 秒
HEARTBEAT_SECONDS = 20    # 每 20 秒心跳
# reaper 每 15 秒扫一次
```

定义在 [jobs.py]($repo/../../backend/packages/platform/src/stock_platform/jobs.py#L26-L29)，回收循环在 [runner.py]($repo/../../backend/services/worker/src/stock_worker/runner.py#L88-L95)。

### 6.2 心跳

[heartbeat()]($repo/../../backend/packages/platform/src/stock_platform/jobs.py#L238-L244) 只做一件事：把 `lease_until` 往后推。

```python
update(Job)
.where(Job.id == job_id, Job.status == JobStatus.RUNNING)
.values(heartbeat_at=now, lease_until=now + timedelta(seconds=LEASE_SECONDS))
```

Worker 在 handler 执行期间单独起一个协程（[runner.py]($repo/../../backend/services/worker/src/stock_worker/runner.py#L130-L145)）：

```python
heartbeat = asyncio.create_task(self._heartbeat_loop(job_id))
try:
    async with self.db.tenant_tx(user_id) as session:
        await handler(...)
finally:
    heartbeat.cancel()
```

**为什么心跳必须用独立 session**：handler 的长事务可能几十秒不提交，如果心跳复用同一个 session，会被主事务的行锁/事务状态绑架。心跳是控制面动作，必须另开 owner 连接。

### 6.3 回收

[reap_expired_leases()]($repo/../../backend/packages/platform/src/stock_platform/jobs.py#L388-L439)：

```python
expired = (
    Job.status == "running",
    Job.lease_until.is_not(None),
    Job.lease_until < now,
)
locked_ids = await session.scalars(
    select(Job.id).where(*expired).with_for_update(skip_locked=True)
)
```

先锁住过期行，再做两次条件 UPDATE：

- `attempt < max_attempts` → 回 `pending`，`available_at = now`，等待重投；
- 否则 → 终态 `failed`，`error_code = JOB_LEASE_EXPIRED`。

**为什么要“先锁再条件更新”**：即使两个 reaper 同时扫到同一行，`SKIP LOCKED` 让一个跳过；条件更新又要求 `status='running' AND lease_until < now`，二次校验。双保险。

### 6.4 时间线举例

```
t=0     worker A claim，lease_until=90
t=20    A 心跳，lease_until=110
t=40    A 进程被 kill
t=105   reaper 扫到 lease_until=110? 还没到
t=110+  reaper 扫到过期 → attempt < max → 回 pending
t=111   worker B claim，attempt+1，重新执行
```

最坏检测延迟约为 `LEASE_SECONDS + reaper 间隔`。所以心跳间隔必须明显小于租约，本仓是 20s vs 90s，留了 4 次重试余量。

### 6.5 重试与退避

[fail_or_retry()]($repo/../../backend/packages/platform/src/stock_platform/jobs.py#L360-L386)：

```python
if job.attempt < job.max_attempts and not job.cancel_requested:
    job.status = "pending"
    job.available_at = now + timedelta(seconds=min(2**job.attempt * 5, 60))
```

即 10s、20s、40s、60s 封顶。超过 `max_attempts` → `failed`。

### 6.6 面试速查：租约/心跳

| 问题 | 回答要点 |
|---|---|
| 租约和心跳是什么关系？ | 租约是一段时间的所有权；心跳是持有者定期续约。没有心跳，租约到期就可以被回收。 |
| 为什么不用“worker 死了就立刻发现”？ | 分布式系统无法区分“死了”和“慢”；租约是折中，用时间换确定性。 |
| 心跳为什么不能和业务事务共用连接？ | 长事务会阻塞/污染连接，心跳需要独立短事务。 |
| 回收会不会重复执行？ | 会，队列语义是 at-least-once；业务必须幂等。 |
| 为什么 reaper 也要 `SKIP LOCKED`？ | 多个 worker 都可能跑 reaper，避免重复回收同一行。 |

---

## 7. 单飞（Single Flight）：同一时刻只跑一个

### 7.1 两层单飞

1. **数据库层**：部分唯一索引 `(kind, scope_key) WHERE status IN ('pending','running')`；
2. **应用层**：`enqueue()` 先查活跃任务，同参复用、异参 409。

索引负责最终一致性，应用层负责给出友好语义（复用还是冲突）。

### 7.2 参数摘要为什么要“语义化”

同一个业务请求可能带不同的 `request_id`、`trace_id`，甚至服务端重新生成的 `batch_id`。如果直接哈希整个 `params`，第二次请求会被误判为“不同任务”，从而 409。

所以 [jobs.py]($repo/../../backend/packages/platform/src/stock_platform/jobs.py#L32-L53) 做了两层清洗：

```python
volatile = {"request_id", "idempotency_key", "trace_id", "ts"}
_INTERNAL_PARAMS = frozenset({"batch_id"})
```

面试可讲：这是“幂等/去重”里最容易被忽略的细节——**去重键必须只包含业务语义，不包含请求元数据**。

### 7.3 和分布式锁的区别

- 分布式锁：保护一段临界区，锁释放后任务结束；
- 单飞：保护一个**业务资源**，只要同 scope 有活跃任务，新请求就复用/拒绝。

本仓没有引入 Redis 锁，直接用数据库唯一索引实现单飞。优点是崩溃后不会留下“死锁”（索引随状态变化自动释放），缺点是高并发插入会有冲突，需要 `ON CONFLICT` + 重查兜底。

### 7.4 面试速查：单飞

| 问题 | 回答要点 |
|---|---|
| 单飞解决什么？ | 防止同一个用户/同一个区间同时跑两个重建任务，导致重复计算或写冲突。 |
| 为什么用部分唯一索引？ | 只约束活跃状态，终态不占位；DB 保证原子性。 |
| 同参复用和异参 409 的边界？ | 业务语义参数相同才复用；区间/模式不同必须拒绝，不能“随便跑一个”。 |
| 进程崩溃后锁会残留吗？ | 不会；任务进入终态或租约回收后，索引条件不再成立。 |

---

## 8. Worker 进程模型

### 8.1 进程里有什么

[WorkerRunner.run()]($repo/../../backend/services/worker/src/stock_worker/runner.py#L76-L86)：

```python
tasks = [asyncio.create_task(self._loop()) for _ in range(self.concurrency)]  # 默认 2
tasks.append(asyncio.create_task(self._reaper()))
await asyncio.gather(*tasks)
```

- N 个消费协程（默认 2）；
- 1 个租约回收协程；
- 收到 SIGINT/SIGTERM 时设置 `_stopping`，循环退出。

### 8.2 一次任务执行

[`_execute()`]($repo/../../backend/services/worker/src/stock_worker/runner.py#L177-L221)：

1. 从 `HANDLERS` 按 `kind` 找处理器；
2. 起心跳协程；
3. 用 `self.db.tenant_tx(user_id)` 打开**租户事务**；
4. 调 handler；
5. 异常分类：
   - `ApiError` → 可重试，`fail_or_retry`；
   - 未知异常 → 终态 `failed` + `INTERNAL_ERROR`；
6. finally 取消心跳。

关键细节：**handler 必须带租户上下文**。否则 RLS 会让业务表查不到任何行，表现为假 404（比如 `IMPORT_PREVIEW_NOT_FOUND`）。

### 8.3 Handler 注册表

[handlers.py]($repo/../../backend/services/worker/src/stock_worker/handlers.py#L188-L196)：

```python
HANDLERS = {
    "import_commit": _import_commit,
    "import_revoke": _import_revoke,
    "reclassify": _reclassify,
    "rebuild_rounds": _rebuild_rounds,
    "build_assets": _build_assets,
    "rebuild_period": _rebuild_period,
    "rebuild_trade_flags": _rebuild_trade_flags,
    "refresh_round_insights": _refresh_round_insights,
}
```

所有 handler 签名统一：

```python
(queue, session, job, clock, market_data) -> dict | None
```

handler 内部延迟 import ledger/review 应用层，避免模块循环依赖。

### 8.4 为什么 worker 不做 HTTP / 鉴权

它只消费内部任务，没有外部请求，不需要 JWT。`user_id` 来自 job 行，不是来自请求头。这个边界让 worker 可以独立扩容，也避免把认证逻辑散到两个进程。

### 8.5 面试速查：worker

| 问题 | 回答要点 |
|---|---|
| worker 和 API 为什么要拆？ | 长任务不能占 HTTP 线程/连接；worker 可独立扩容、重启、限流。 |
| 多进程会不会重复消费？ | 会，靠 `SKIP LOCKED` + 租约保证同一时刻只有一个持有者；崩溃后仍可能重复，业务要幂等。 |
| 任务异常会不会打挂消费循环？ | `_execute` 兜底所有异常，`_loop` 不会因单任务退出。 |
| 优雅停机怎么做？ | 信号 → `_stopping=True` → 循环退出 → `dispose()` 两个连接池。 |
| 为什么 handler 用 `uuid.UUID(str(job["user_id"]))`？ | job dict 是跨进程/DB 序列化结果，`user_id` 是字符串。 |

---

## 9. 事务：本仓最容易被问倒的部分

### 9.1 会话配置

[db.py]($repo/../../backend/packages/platform/src/stock_platform/db.py#L38-L51)：

```python
create_async_engine(dsn, pool_pre_ping=True, pool_recycle=1800, ...)
async_sessionmaker(self.engine, expire_on_commit=False, autoflush=False)
```

- `expire_on_commit=False`：提交后 ORM 对象仍可读，避免 API 序列化时触发额外查询；
- `autoflush=False`：不自动 flush，行为更可控；代价是 `emit()` 里必须手动 `flush`（见下）；
- `pool_pre_ping`：从池里拿连接前先探活，防止拿到被数据库断开的连接。

### 9.2 `session(begin=True)` 的语义

```python
async with state.db.session(user_id=uid, begin=True) as session:
    ...
```

- 进入时 `BEGIN`，并 `SET LOCAL app.user_id`；
- 正常退出 `COMMIT`；
- 抛异常 `ROLLBACK`；
- 连接归还池。

API 层里这是业务入口的唯一写法；禁止在 router 里自己 `create_async_engine`。

### 9.3 Worker 的长事务

worker 的 handler 被包在**一个事务**里（[runner.py]($repo/../../backend/services/worker/src/stock_worker/runner.py#L196-L197)），目的是让业务写入和 `queue.finish()` 原子提交：

```python
async with self.db.tenant_tx(user_id) as session:
    await handler(self.queue, session, job, self.clock, self.market_data)
```

这带来两个真实问题：

1. **进度不可见**：`queue.progress()` 只 `flush` 不提交，事件要等主事务结束才可见；
2. **行锁**：长事务持有 job 行锁，心跳/取消可能被挡。

本仓的解法是 `progress_committed()`（[jobs.py]($repo/../../backend/packages/platform/src/stock_platform/jobs.py#L266-L288)）：

```python
async with self._db.tenant_tx(user_id) as session:
    await self.progress(session, job_id, percent=percent, stage=stage, message=message)
```

它**另开一条连接**（app 池 + RLS 租户上下文）在 stage 边界独立提交。所以：

- 进度立即可见；
- 心跳/取消不被主事务挡住；
- 业务数据仍只由 handler 主事务提交，进度是 best-effort。

这是“长事务 + 实时进度”冲突的标准解法，面试里很加分。

### 9.4 保存点：只回滚半截写入

[imports.py]($repo/../../backend/packages/ledger/src/stock_ledger/application/imports.py#L237-L244)：

```python
savepoint = await session.begin_nested()
...
await queue.finish(session, job_id, status=JobStatus.SUCCEEDED, result=result)
await savepoint.commit()
except BaseException as exc:
    if session.in_nested_transaction():
        await savepoint.rollback()
    return await _fail_job(queue, session, job_id, exc)
```

为什么不能直接 `session.rollback()`？

> application 层被 worker 调用时，worker 外层有自己的事务（为了 `queue.finish` 的原子性）。如果 application 直接 rollback，会把 worker 的外层事务也滚掉，后续 SQL 会报 “Can't operate on closed transaction inside context manager”。

所以用 **savepoint（嵌套事务）**：失败只回滚本次半截写入，外层事务还能继续写失败状态。

### 9.5 并发控制：乐观锁 vs 悲观锁

本仓两种都用：

- 乐观锁：流水修正用 `If-Match: <version>`，版本不匹配 → `VERSION_CONFLICT`（[deps.py]($repo/../../backend/services/api/src/stock_api/deps.py#L220-L234)）；
- 悲观锁：队列领取、租约回收用 `FOR UPDATE SKIP LOCKED`。

面试可讲选择依据：

| | 乐观锁 | 悲观锁 |
|---|---|---|
| 冲突频率 | 低 | 高 |
| 代价 | 冲突时重试 | 持锁阻塞 |
| 本仓场景 | 用户编辑流水 | worker 抢任务 |

### 9.6 面试速查：事务

| 问题 | 回答要点 |
|---|---|
| 事务的 ACID 是什么？ | 原子性、一致性、隔离性、持久性。 |
| PG 默认隔离级别？ | READ COMMITTED；可能出现不可重复读/幻读。 |
| 为什么用 savepoint？ | 只回滚局部，不终结外层事务；嵌套事务在 PG 里就是 savepoint。 |
| 长事务有什么问题？ | 锁持有久、MVCC 膨胀、进度不可见、连接占用。本仓用独立短事务上报进度缓解。 |
| `autoflush=False` 有什么坑？ | 不手动 flush，`max(seq)` 读不到本事务未落库的行；`emit()` 里已处理。 |
| 连接池会不会串租户？ | `SET LOCAL` 事务级失效；归还时还有清理钩子兜底。 |

---

## 10. 幂等键：重试不重复下单

### 10.1 三态语义

[IdempotencyStore]($repo/../../backend/packages/platform/src/stock_platform/idempotency.py#L27-L74)：

```
同键同体   → 复用首响应（200/202 + Idempotency-Replayed: true）
同键异体   → 422 IDEMPOTENCY_KEY_REUSED
处理中     → 409 IDEMPOTENCY_IN_PROGRESS（可能带 job_id）
默认有效期 → 24 小时
```

实现：

```python
pg_insert(IdempotencyKey)
.values(user_id=..., endpoint=..., key=..., request_hash=...)
.on_conflict_do_nothing(constraint="uq_idempotency_user_endpoint_key")
.returning(IdempotencyKey.id)
```

首次插入成功 → 返回 `None`，继续执行业务；冲突 → 查已有记录比较 `request_hash`。

### 10.2 在路由里怎么用

以 [imports.py]($repo/../../backend/services/api/src/stock_api/routers/imports.py#L297-L472) 为例：

1. 要求 `Idempotency-Key` 长度 16~128；
2. 对**规范化后的 body** 做 SHA-256：

```python
body_json = json.dumps(payload.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))
request_hash = hashlib.sha256(body_json.encode("utf-8")).hexdigest()
```

3. `idempotency.begin(...)`；
4. 若命中已完成记录，直接重放响应，带 `Idempotency-Replayed: true` 和 `Location`；
5. 否则入队，`idempotency.complete(...)` 记录 202 响应体与 job_id。

### 10.3 幂等键 vs 单飞

| | 幂等键 | 单飞 |
|---|---|---|
| 防什么 | 同一 HTTP 请求被重试两次 | 同一业务资源同时跑两个任务 |
| 键 | `user_id + endpoint + key` | `kind + scope_key` |
| 冲突语义 | 同体重放 / 异体 422 | 同参复用 / 异参 409 |
| 存储 | `platform.idempotency_key` | `platform.job` 部分唯一索引 |

两者组合使用：客户端重试 → 幂等键挡住；两个不同客户端同时提交 → 单飞挡住。

### 10.4 面试速查：幂等

| 问题 | 回答要点 |
|---|---|
| 为什么需要幂等键？ | 网络超时/客户端重试/网关重放都可能让同一请求到达两次。 |
| 键存在哪里？ | 服务端数据库，按用户+端点+key 唯一。 |
| 同键异体为什么 422？ | 说明客户端复用了 key 但改了请求体，继续执行会得到不可预测结果。 |
| 处理中怎么办？ | 409 + job_id，让客户端去订阅已有任务，而不是再起一个。 |
| 幂等键能替代数据库唯一约束吗？ | 不能，前者是请求级，后者是数据级，需配合。 |

---

## 11. Outbox：同一事务里写事件

[outbox.py]($repo/../../backend/packages/platform/src/stock_platform/outbox.py)：

```python
async def publish(session, *, event_type, aggregate, aggregate_id=None, user_id=None, payload=None):
    session.add(OutboxEvent(...))     # 与业务同一个事务，不单独提交
```

消费端：

```python
select(OutboxEvent)
.where(OutboxEvent.published_at.is_(None))
.order_by(OutboxEvent.occurred_at, OutboxEvent.id)
.limit(100)
.with_for_update(skip_locked=True)
```

**解决什么问题**：如果业务写库成功、发消息失败，就会出现“数据变了但下游不知道”；如果先发消息再写库，又可能“下游收到了但数据回滚”。Outbox 把“写业务”和“写事件”放进同一个数据库事务，再由独立发布器异步投递，保证至少一次。

本仓现状：`publish()` 已在流水写操作中接入（如 [trades.py]($repo/../../backend/packages/ledger/src/stock_ledger/application/trades.py#L278-L281)），`outbox_event` 表也启用了 RLS；`fetch_unpublished` / `mark_published` 已实现，但**还没有常驻发布器消费**，属于为跨进程事件预留的基础设施。面试时如实说“写入侧已接入，投递侧尚未成为主链路”，比硬说“完整实现”更稳。

---

## 12. 异步任务 API：202 + Location + SSE

### 12.1 为什么不是同步接口

导入提交、回合重建、月度编排都可能跑几十秒。同步接口会：

- 占住 HTTP 连接；
- 触发网关超时；
- 用户无法取消/看进度；
- 失败后无法重试。

所以长任务统一：

```
POST /api/v1/imports
→ 202 Accepted
→ Location: /api/v1/jobs/{job_id}
→ body: { job_id, links: { self, events } }
```

### 12.2 SSE 事件流

[jobs.py]($repo/../../backend/services/api/src/stock_api/routers/jobs.py#L123-L239)：

- 先校验归属，跨账号直接 404，**不建立流**；
- `Last-Event-ID` 支持断线续传；
- 每秒轮询 `job_event`，按 `seq` 增量读取；
- 15 秒无事件发 `:keep-alive`；
- 终态补发一次 `done` / `error`，保证客户端收尾。

```python
def _sse_name(db_event_type):
    if db_event_type in ("succeeded", "cancelled"):
        return "done"
    if db_event_type == "failed":
        return "error"
    return "progress"
```

事件表 `job_event` 有 `UNIQUE(job_id, seq)`（[models.py]($repo/../../backend/packages/platform/src/stock_platform/models.py#L220-L238)），写入时 [emit()]($repo/../../backend/packages/platform/src/stock_platform/jobs.py#L442-L453)：

```python
await session.flush()      # 先让本事务已有事件落库
seq = await session.scalar(select(func.coalesce(func.max(JobEvent.seq), 0))...)
session.add(JobEvent(job_id=job_id, seq=seq + 1, ...))
```

**为什么先 flush**：`autoflush=False` 时，`max(seq)` 看不到本事务里刚 `add` 的事件，连续两次 emit 会算出同一个 seq，撞唯一约束。

### 12.3 为什么用 SSE 而不是 WebSocket

- 进度是**单向**服务端推送，SSE 足够；
- SSE 走普通 HTTP，网关/代理兼容性更好；
- 前端可用 `EventSource`，断线自动重连并带 `Last-Event-ID`；
- 代价：每个连接在服务端占一个协程 + 每秒一次 DB 查询。当前规模可接受。

轮询 `GET /jobs/{id}` 仍是兜底：SSE 只是优化，不是唯一事实源。

### 12.4 取消是协作式的

`request_cancel()`（[jobs.py]($repo/../../backend/packages/platform/src/stock_platform/jobs.py#L290-L323)）：

- PENDING → 直接 `cancelled`，立即终态；
- RUNNING → 只置 `cancel_requested=true`，由 handler 在检查点退出。

不能从 API 直接改 RUNNING 的终态，因为 handler 正在写库，强行改会造成状态与数据不一致。

### 12.5 面试速查：异步任务

| 问题 | 回答要点 |
|---|---|
| 202 和 200 的区别？ | 202 表示“已接受、未完成”，配合 Location 指向任务资源。 |
| 为什么返回 Location？ | REST 语义：任务是一个可查询资源；客户端可轮询或订阅。 |
| SSE 和 WebSocket 怎么选？ | 单向推送用 SSE；双向交互（聊天、协作）才用 WebSocket。 |
| 断线重连怎么不丢事件？ | 事件持久化 + `Last-Event-ID` 从 seq 续读。 |
| 取消为什么不能立即杀？ | 进程内强杀会留下半截事务；协作式检查点能保证一致性。 |

---

## 13. OpenAPI：契约先行，防止前后端漂移

### 13.1 本仓的契约链路

```
路由 + Pydantic schema（operation_id 必填）
  → app.openapi()
  → apply_contract_metadata()       # 补 x-* / 2xx 示例 / problem+json
  → make api-snapshot               # 写 contracts/openapi.json
  → make api-check                  # 与 API-Catalog 对账
  → make sdk                        # 生成前端 TS 类型
```

### 13.2 `operation_id` 不是可选装饰

每个端点都要求 `operation_id`，例如：

```python
@router.post("/imports", response_model=JobAcceptedOut, operation_id="commitImport")
```

`api-check` 会校验：

- operationId 唯一；
- 与 [API-Catalog]($repo/../architecture/v2/API-Catalog.md) 的端点表匹配；
- 错误码在 `ErrorCode` 枚举和 Catalog §3 中都存在；
- 每个端点有 `application/problem+json` 错误响应；
- 2xx 示例和 `x-*` 元数据齐全。

`make api-snapshot` 会生成规范化 JSON；`make api-check` 中的快照比对能发现“代码改了但契约没更新”。实际实现见 [cli.py]($repo/../../backend/services/api/src/stock_api/cli.py#L212-L416)。

### 13.3 严格输入：宁愿 400，不要静默忽略

- 未登记的 query 参数 → 400 `UNKNOWN_QUERY_PARAM`（[routing.py]($repo/../../backend/services/api/src/stock_api/routing.py#L28-L49)）；
- Pydantic `extra="forbid"` → 拼错字段名 422，而不是被忽略（[schemas.py]($repo/../../backend/services/api/src/stock_api/schemas.py#L16-L17)）。

前端视角：这相当于 TypeScript 的 `strict` + ESLint，把“拼错 key 但页面不报错”的问题提前暴露。

### 13.4 生成的 TS 类型怎么用

`contracts/openapi.json` 是唯一契约源，`frontend/packages/api-client/src/api/generated/schema.d.ts` 由 `openapi-typescript` 生成。前端传输层是手写的，但类型来自后端契约——改字段会直接让前端 `tsc` 报错。

面试可讲：**契约测试不是“多写文档”，而是让类型系统在编译期发现前后端不一致**。这比口头约定可靠。

### 13.5 面试速查：OpenAPI

| 问题 | 回答要点 |
|---|---|
| OpenAPI 是什么？ | 描述 REST API 的机器可读规范；可生成文档、客户端、服务端骨架、测试。 |
| operationId 有什么用？ | 生成客户端方法名、保证端点唯一、契约对账。 |
| 快照有什么用？ | 把契约纳入版本控制，CI 比对漂移；Review 时能看到 API 变化。 |
| 为什么严格拒绝未知 query？ | 静默忽略会让前端拼写错误变成“数据不对但没报错”。 |
| 契约先行和代码先行怎么选？ | 对外/多人协作优先契约先行；本仓用快照 + 校验折中。 |

---

## 14. 错误模型：RFC 7807 + 稳定错误码

[errors.py]($repo/../../backend/services/api/src/stock_api/errors.py#L30-L54) 统一输出：

```json
{
  "type": "https://stock-analyze.local/errors/TRADE_NOT_FOUND",
  "title": "找不到资源",
  "status": 404,
  "detail": "trade trd_xxx 不存在",
  "code": "TRADE_NOT_FOUND",
  "user_message": "找不到该流水。",
  "what_to_do": "请刷新列表后重试。",
  "retryable": false,
  "request_id": "req_xxx"
}
```

要点：

- 业务代码只抛 `ApiError(ErrorCode.X, detail=...)`，禁止 `HTTPException`；
- 错误码必须在 `ErrorCode` 枚举里，且被 API-Catalog 收录；
- `request_id` 与日志、响应头 `X-Request-ID` 对齐，方便排查；
- 跨账号 404，身份越权 403，两者语义不同。

前端收益：可以根据稳定的 `code` 做分支，而不是解析人类可读的 `detail`。

---

## 15. 限速与可观测性

### 15.1 限速

[ratelimit.py]($repo/../../backend/packages/platform/src/stock_platform/ratelimit.py#L30-L47) 用 PG 窗口桶：

```python
pg_insert(RateLimitBucket)
.values(key=key, window_start=window, count=1)
.on_conflict_do_update(
    index_elements=[RateLimitBucket.key, RateLimitBucket.window_start],
    set_={"count": RateLimitBucket.count + 1},
)
.returning(RateLimitBucket.count)
```

窗口按 `epoch - epoch % window_seconds` 取整。登录失败另有 `login_attempt` 表，5 次/5 分钟触发 `LOGIN_RATE_LIMITED`（[auth.py]($repo/../../backend/services/api/src/stock_api/routers/auth.py#L469-L509)）。

为什么不用 Redis 计数器？同样是“少一个组件”的取舍；PG 的原子 upsert 足以支撑当前规模。

### 15.2 观测

[RequestContextMiddleware]($repo/../../backend/services/api/src/stock_api/middlewares.py#L34-L84) 做四件事：

1. 透传或生成 `X-Request-ID`；
2. 响应加安全头（`nosniff`、`DENY`、`no-referrer` 等）；
3. Prometheus 指标：in-flight、请求数、延迟；
4. 结构化访问日志。

日志里带 `request_id`、`user_id`，与错误响应中的 `request_id` 对齐。

---

## 16. 数值与时间：两个“看起来小题大做”的约定

### 16.1 禁止 float，全部标度整数

[values.py]($repo/../../backend/packages/core/src/stock_core/values.py#L135-L168)：

| 类型 | 标度 | 示例 |
|---|---|---|
| `Money` | 2 位（分） | `12345` = 123.45 元 |
| `Price` | 6 位 | `12345678` = 12.345678 |
| `Qty` | 4 位 | `10000` = 1 股 |
| `Ratio` | 8 位 | 收益率 |

数据库列以 `_units` 结尾，`BigInteger` 存储；API 边界才转定点字符串：

```python
quantity=str(Qty(dto.quantity_units))
price=str(Price(dto.price_units))
amount=str(Money(dto.amount_units))
```

为什么：浮点误差在对账/收益复算里会累积成“假断链”。前端拿到的是字符串，直接展示，不做 `Number()` 运算。

### 16.2 Clock 注入

[clock.py]($repo/../../backend/packages/contracts/src/stock_contracts/clock.py)：

```python
class Clock(Protocol):
    def now(self) -> datetime: ...
    def today(self) -> date: ...
    def business_today(self) -> date: ...

class FrozenClock:   # 测试用，可 advance
```

domain/core 禁止直接 `datetime.now()` 或 `time.time()`。测试用 `FrozenClock` 精确控制时间，不靠 `sleep`。

面试可讲：这是依赖注入在“时间”上的应用；好处是时间相关逻辑可确定性复放，尤其是租约/冷却/交易日。

---

## 17. 一条完整调用链：从点击“提交导入”到进度条

以 `POST /api/v1/imports` 为例：

```
1. 前端带 Idempotency-Key 提交
2. FastAPI → StrictQueryRoute → 认证依赖解析 JWT
3. get_tenant 写入 contextvars / request.state
4. imports.commit_import:
   - 校验 key 长度、mode/range
   - 规范化 body → SHA-256
   - idempotency.begin()
   - queue.enqueue(kind="import_commit", scope="{user}:{preview_id}", params=...)
   - idempotency.complete(202, job_id)
   - 返回 202 + Location
5. worker:
   - queue_db(owner) claim → 拿到 job
   - 起心跳协程
   - db(app).tenant_tx(user_id) → handler
   - commit_batch: begin_nested → 写批次/明细 → queue.finish → savepoint.commit
   - 入队 rebuild_rounds（失败只记日志，不回滚主任务）
6. 前端:
   - SSE GET /jobs/{id}/events（Last-Event-ID 续传）
   - 或轮询 GET /jobs/{id}
   - 收到 done 后刷新资产/回合
```

这条链把本文所有概念串起来了：JWT、RLS、幂等、单飞、队列、租约、心跳、事务、保存点、SSE、OpenAPI。

---

## 18. 面试高频问答（按主题速查）

### 18.1 认证与安全

**Q：JWT 的 payload 能放敏感信息吗？**
A：不能。JWT 只是签名，不是加密，任何人 base64 解码都能看。本仓只放 `sub/role/tenant/jti/iat/exp`。

**Q：HS256 和 RS256 怎么选？**
A：单服务/内部服务用 HS256 简单；多服务需要公钥验证时用 RS256，避免把签名密钥发给每个验证方。本仓默认 HS256，算法可配。

**Q：refresh token 为什么不用 JWT？**
A：需要可撤销、可检测重放、可轮换；数据库记录比无状态 JWT 更合适。

**Q：PAT 和 OAuth 的 token 有什么区别？**
A：PAT 是用户自己创建、自己撤销的长期凭证，适合脚本；OAuth 是授权委托协议，涉及第三方客户端。本仓没有 OAuth。

**Q：为什么密码用 Argon2 而不是 SHA-256？**
A：密码低熵，需要慢哈希 + 内存硬；Argon2id 抗 GPU/ASIC 暴力破解。refresh/PAT 是高熵随机串，SHA-256 足够。

### 18.2 数据库与事务

**Q：什么是 RLS？**
A：PostgreSQL 行级安全，按策略过滤行；本仓用 `app.user_id` 会话变量做租户谓词，应用层漏过滤时仍不会串号。

**Q：`SET LOCAL` 和 `SET` 的区别？**
A：`SET LOCAL` 只在当前事务有效，事务结束自动恢复；`SET` 会持续到连接关闭，连接池下会串号。

**Q：什么是 MVCC？长事务有什么影响？**
A：多版本并发控制，读不阻塞写；长事务会阻止 vacuum 回收旧版本，导致表膨胀，还会长期持锁。

**Q：乐观锁和悲观锁怎么选？**
A：冲突少用乐观锁（版本号/If-Match），冲突多用悲观锁（FOR UPDATE）；本仓流水编辑用乐观锁，队列领取用悲观锁。

**Q：savepoint 和事务有什么区别？**
A：savepoint 是事务内的保存点，可以回滚到该点而不终止整个事务；PG 的嵌套事务本质是 savepoint。

### 18.3 队列与分布式

**Q：为什么用数据库当队列？**
A：当前规模下少一个组件、可与业务同事务、可直接 SQL 观测；代价是轮询延迟和吞吐上限。

**Q：`SKIP LOCKED` 的原理？**
A：查询时跳过已被其他事务锁定的行，多个消费者可以并行领取不同任务，不会互相阻塞。

**Q：至少一次（at-least-once）和恰好一次（exactly-once）？**
A：分布式系统很难真正做到 exactly-once；本仓是 at-least-once，靠业务幂等（去重键、唯一索引、幂等键）收敛。

**Q：租约和心跳为什么需要？**
A：worker 可能崩溃；租约给任务一个“所有权到期时间”，心跳续约；到期未续约就回收重投。

**Q：单飞和分布式锁的区别？**
A：单飞按业务资源去重，活跃期间只允许一个；分布式锁保护临界区，锁释放即结束。本仓用部分唯一索引实现单飞。

**Q：任务取消为什么是协作式的？**
A：强杀进程会留下半截事务；协作式在检查点退出，保证数据一致性。

### 18.4 API 与契约

**Q：202 和 201 的区别？**
A：201 表示资源已创建；202 表示请求已接受但处理未完成，通常配 Location 指向任务。

**Q：SSE 和 WebSocket 的区别？**
A：SSE 单向、基于 HTTP、自动重连；WebSocket 双向、需要协议升级。进度推送用 SSE 足够。

**Q：为什么要 API 契约快照？**
A：把 OpenAPI 纳入版本控制，CI 比对漂移；前端类型从契约生成，字段变更在编译期暴露。

**Q：错误码为什么不能用字符串随手抛？**
A：前端要按稳定 code 分支；字符串无法被契约校验，也无法保证不重名/不改变含义。

**Q：跨账号为什么返回 404 而不是 403？**
A：403 泄露资源存在性；404 统一表示“你看不到”。

### 18.5 工程化

**Q：为什么禁止 float？**
A：二进制浮点无法精确表示十进制小数，金额/收益复算会累积误差；本仓全用标度整数，边界转字符串。

**Q：为什么要注入 Clock？**
A：时间相关逻辑（租约、冷却、交易日）必须可确定性测试；`FrozenClock` 可推进时间，不依赖真实 sleep。

**Q：import-linter 有什么用？**
A：强制分层依赖方向，防止下层反向依赖上层；`make typecheck` 会跑。

**Q：幂等键存在数据库会不会越来越大？**
A：会；本仓有 `expires_at` 和索引，实际生产需要定期清理过期记录（当前仓内未实现定时清理，属于可补充项）。

---

## 19. 本地怎么验证这些机制

```bash
# 起数据库并迁移
make db-up && make migrate

# 起 API / worker / 前端
make dev

# 只跑 worker
make worker

# 契约
make api-snapshot
make api-check
make sdk

# 质量门禁
make lint
make typecheck
make test-p2

# 队列语义单测（真实 PG，FrozenClock）
uv run pytest backend/tests/unit/platform/test_jobs_queue.py -q
```

关键测试文件：

- [test_jobs_queue.py]($repo/../../backend/tests/unit/platform/test_jobs_queue.py)：单飞、心跳续租、取消、租约回收；
- [test_worker_runner.py]($repo/../../backend/tests/unit/platform/test_worker_runner.py)：worker 循环与异常收口；
- [test_imports_trades_jobs.py]($repo/../../backend/tests/api/test_imports_trades_jobs.py)：导入/流水/任务的幂等与异步语义；
- [test_platform_rls.py]($repo/../../backend/tests/integration/test_platform_rls.py)：RLS 隔离；
- [test_jobs_semantics.py]($repo/../../backend/tests/api/test_jobs_semantics.py)：任务 API 语义。

---

## 20. 常见误区（面试/写代码都容易踩）

1. **“JWT 可以随时撤销”**：本仓没有黑名单，access 在 TTL 内仍有效；撤销的是 refresh/PAT。
2. **“PAT 存角色”**：角色每次从 user 表读，避免管理员 PAT 被降级。
3. **“队列是 exactly-once”**：是 at-least-once，业务必须幂等。
4. **“租约到期任务一定失败”**：还有 attempt 余量就重投，超过才 failed。
5. **“心跳和业务共用一个连接”**：长事务会挡住心跳，必须独立短事务。
6. **“进度用主事务提交就行”**：长事务提交前进度不可见，必须 `progress_committed`。
7. **“application 层可以随便 rollback”**：会终结 worker 外层事务，必须用 savepoint。
8. **“跨账号返回 403 更清楚”**：会泄露资源存在性，必须 404。
9. **“OpenAPI 只是文档”**：本仓用它做契约校验和前端类型生成。
10. **“金额可以用 JS number 算”**：后端返回定点字符串，前端只展示，不做浮点运算。

---

## 21. 文件索引

| 主题 | 文件 |
|---|---|
| 应用装配 / 中间件 | [app.py]($repo/../../backend/services/api/src/stock_api/app.py)、[middlewares.py]($repo/../../backend/services/api/src/stock_api/middlewares.py) |
| 认证 JWT / PAT / 哈希 | [security.py]($repo/../../backend/packages/platform/src/stock_platform/security.py)、[deps.py]($repo/../../backend/services/api/src/stock_api/deps.py) |
| 登录 / 刷新 / PAT 端点 | [auth.py]($repo/../../backend/services/api/src/stock_api/routers/auth.py)、[tokens.py]($repo/../../backend/services/api/src/stock_api/routers/tokens.py) |
| 租户上下文 | [tenant.py]($repo/../../backend/packages/platform/src/stock_platform/tenant.py) |
| 数据库 / RLS / 会话 | [db.py]($repo/../../backend/packages/platform/src/stock_platform/db.py)、[0002_platform_tenant_rls.py]($repo/../../backend/migrations/versions/0002_platform_tenant_rls.py) |
| 队列 / 租约 / 心跳 / 单飞 | [jobs.py]($repo/../../backend/packages/platform/src/stock_platform/jobs.py) |
| Worker | [runner.py]($repo/../../backend/services/worker/src/stock_worker/runner.py)、[handlers.py]($repo/../../backend/services/worker/src/stock_worker/handlers.py) |
| 幂等 | [idempotency.py]($repo/../../backend/packages/platform/src/stock_platform/idempotency.py) |
| Outbox | [outbox.py]($repo/../../backend/packages/platform/src/stock_platform/outbox.py) |
| 任务 API / SSE | [routers/jobs.py]($repo/../../backend/services/api/src/stock_api/routers/jobs.py) |
| 错误模型 | [errors.py]($repo/../../backend/services/api/src/stock_api/errors.py) |
| 严格输入 | [routing.py]($repo/../../backend/services/api/src/stock_api/routing.py)、[schemas.py]($repo/../../backend/services/api/src/stock_api/schemas.py) |
| 契约脚本 | [cli.py]($repo/../../backend/services/api/src/stock_api/cli.py)、[Makefile]($repo/../../Makefile) |
| 数值 / 时钟 | [values.py]($repo/../../backend/packages/core/src/stock_core/values.py)、[clock.py]($repo/../../backend/packages/contracts/src/stock_contracts/clock.py) |
| 架构约定 | [AGENTS.md]($repo/../../AGENTS.md)、[API-Catalog.md]($repo/../architecture/v2/API-Catalog.md) |
