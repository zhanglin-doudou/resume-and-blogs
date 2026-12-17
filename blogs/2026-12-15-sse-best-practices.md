---
title: 探索 SSE Best Practice（对比 Python、Java）
description: 长任务下 SSE 与轮询的取舍、后端架构资源模型差异，并给出 FastAPI + sse-starlette 与 Spring WebFlux + Reactor 的生产级伪代码，附带 LLM Token 流式 SSE 时序图。
date: 2026-12-15
tags: [SSE, FastAPI, sse-starlette, Spring WebFlux, Reactor, Redis Pub/Sub, 长任务, Agent]
slug: sse-best-practices
cover: /blog/assets/images/sse-best-practices-cover.png
---

![SSE 最佳实践封面](assets/images/sse-best-practices-cover.png)

> 长任务下，尤其是 Agent 执行长任务场景越来越多，SSE 和轮询该如何取舍、SSE 最佳实践是什么样的。这篇文章对比和收集 Python、Node、Java 的 SSE 最佳实践，以伪代码形式掌握其中关键点，并补一张 LLM Token 流式 SSE 的端到端时序图。
> 首发 [腾讯云社区]https://cloud.tencent.cn/developer/article/2811695

## SSE 与轮询对比

SSE（Server-Sent Events）和轮询在后端架构上的影响截然不同，**SSE 通常会显著提升并发吞吐量并降低服务器资源消耗**，而轮询（尤其是高频轮询）则容易成为并发瓶颈的根源。两者的核心差异在于资源消耗模型：轮询是"计算密集型"的，而 SSE 是"连接管理型"的。

| **对比维度**| **SSE** | **轮询**|
| ---------------------- | ---------------------- | --------------------------------------- |
| **CPU 效率** | 空闲连接几乎不消耗 CPU；推送时 CPU 使用率随客户端数增长平缓| 每次请求都消耗 CPU，高频轮询下 CPU 使用率随客户端数**线性甚至更快增长** |
| **可承载客户端数** | 单实例可轻松承载**数万至十万级**空闲长连接| 达到 CPU 瓶颈的客户端数远低于 SSE|
| **延迟特征** | 数据就绪即推送，延迟**低且稳定**| 延迟取决于轮询间隔，存在**系统性延迟**（最坏情况接近一个轮询周期）     |


**并发情况对比**（联网数据，未亲自验证） 
 * 在一项针对 **25,000 个客户端**的基准测试中，**SSE 能够完全服务**，而**轮询在 8,000 个客户端时已达到极限**。SSE 可服务的客户端数量是轮询的 **3 倍以上**。<br/>
 * 另一项研究同样指出，在"用户希望尽快收到更新"的场景下，SSE 在**服务器 CPU 使用率、客户端延迟和可服务客户端数量**三个维度上全面优于轮询，其可服务的客户端数量**超过轮询的两倍**。—— [researchportal.be 论文](https://www.researchportal.be/en/publication/comparing-polling-and-push-based-approach-live-open-data-interfaces#1)<br/>
 * 从生产实践看，经过优化的 SSE 服务，单台 8C16G 机器承载 **10 万+ 空闲长连接**是可行的；Node.js 单实例承载 **5-8 万并发连接**也是常规表现。 —— [火山引擎文章](https://www.volcengine.com/article/4470136#1)                                     

### 轮询（Polling）

**无状态的计算模型**：短轮询保持了 HTTP 的无状态性，后端只需像处理普通请求一样不断响应客户端的查询。但这带来了巨大的**无效计算开销**。在高频轮询下，绝大多数请求都可能没有新数据，但服务器仍然需要为每一次请求完成连接建立、身份验证、路由和解析的全套流程。这种模式下的服务器压力是持续且与客户端数量成正比的。

### SSE：有状态的长连接管理

SSE 会为每个客户端维持一个持久的 HTTP 长连接。这意味着后端必须从"无状态"转变为**"有状态"**，需要：

* **维护连接注册表**：在内存中保存所有活跃连接，以便在数据产生时进行定向推送或广播。
* **引入连接管理组件**：单机架构下可用本地内存维护连接列表；在多实例水平扩展时，通常需要引入 **Redis Pub/Sub** 或消息队列来实现跨实例的消息广播。
* **适配非阻塞 I/O 模型**：这是 SSE 架构的关键。如果使用传统的**同步阻塞模型**（如 PHP-FPM 的同步模式），每个 SSE 连接会独占一个工作进程/线程，导致并发能力极低。例如，在默认配置的 PHP-FPM 下，仅 50 个并发 SSE 连接就可能占满所有进程，使服务器对新请求完全无响应。SSE 要求后端采用**事件驱动、非阻塞 I/O** 的架构（如 Node.js、Go、Netty、WebFlux 等），让一个线程可以管理成千上万个空闲连接。

---

## Python 中的 SSE Best Practice

在 Python 生产环境中实现高并发 SSE，核心挑战不在于"如何写出一个能推送的接口"，而在于**如何管理大量有状态的空闲连接，同时避免慢客户端拖垮整个进程，并确保多实例部署下的消息可达性**。

任何在 SSE 生成器内部发生的同步阻塞调用（`time.sleep`、同步数据库驱动、同步 Redis 客户端）都会冻结整个事件循环，导致该 worker 上的**所有 SSE 连接同时卡死**。如果必须调用同步库，使用 `asyncio.to_thread()` 隔离，但仅适用于释放 GIL 的 I/O 操作；CPU 密集型任务不应放在 SSE 推送路径中。

下面以 FastAPI + `sse-starlette` 为技术基底，给出一个可落地的生产级伪代码架构（备选库 `fastapi-sse-events` 需要开发者自己补起细节）。

```python
# ============================================================
# 伪代码：FastAPI + sse-starlette 高并发 SSE 生产架构
# 关键组件：连接注册表 / 有界队列 / 心跳 / 优雅关闭 / Redis 广播
# ============================================================

import asyncio
import json
import logging
from typing import AsyncGenerator

import redis.asyncio as aioredis
from fastapi import FastAPI, Request
from sse_starlette import EventSourceResponse, ServerSentEvent

logger = logging.getLogger(__name__)
app = FastAPI()

# ---------- 全局连接注册表（单实例内） ----------
# 每个 SSE 连接对应一个 (client_id, asyncio.Queue) 条目
# 队列必须有界：maxsize 是背压控制的第一道防线
CONNECTION_REGISTRY: dict[str, asyncio.Queue] = {}
MAX_QUEUE_SIZE = 128          # 每连接最多缓冲 128 条未消费事件，避免生产大于消费而撑爆内存
MAX_CONNECTIONS_PER_WORKER = 10_000  # 单 worker 连接上限，按内存和 fd 上限调整


# ---------- 连接生命周期管理 ----------
async def register_connection(client_id: str) -> asyncio.Queue:
    if len(CONNECTION_REGISTRY) >= MAX_CONNECTIONS_PER_WORKER:
        raise RuntimeError("connection_limit_reached")
    queue: asyncio.Queue = asyncio.Queue(maxsize=MAX_QUEUE_SIZE)
    CONNECTION_REGISTRY[client_id] = queue
    return queue


async def unregister_connection(client_id: str) -> None:
    CONNECTION_REGISTRY.pop(client_id, None)


# ---------- 事件注入：从 Redis Pub/Sub 到连接队列 ----------
async def redis_listener():
    """后台任务：订阅 Redis 频道，将事件投递给本 worker 上的订阅者。"""
    redis = aioredis.from_url("redis://redis-cluster:6379/0")
    pubsub = redis.pubsub()
    await pubsub.subscribe("sse:events")

    async for message in pubsub.listen():
        if message["type"] != "message":
            continue
        payload = json.loads(message["data"])
        target_ids = payload.get("targets")  # None 表示广播

        targets = (
            [CONNECTION_REGISTRY[target_ids]]
            if target_ids and target_ids in CONNECTION_REGISTRY
            else CONNECTION_REGISTRY.values()
        )

        for queue in targets:
            try:
                queue.put_nowait(payload)
            except asyncio.QueueFull:
                # 关键：队列满时不阻塞广播循环，也不无限堆积内存
                # 策略 A：丢弃最旧事件（适合可丢的实时通知）
                # 策略 B：标记该连接为慢连接，主动断开，让客户端重连追赶
                logger.warning("slow_consumer_detected, evicting connection")
                # 伪代码：queue 与 client_id 的映射需要额外维护，此处省略
                # 生产实现中可维护一个 client_id -> queue 的反向索引


# ---------- SSE 生成器（每个连接一个协程） ----------
async def sse_event_generator(
    request: Request,
    client_id: str,
    queue: asyncio.Queue,
) -> AsyncGenerator[ServerSentEvent, None]:
    try:
        while True:
            # 1) 断开检测：客户端关闭后立即退出，释放资源
            if await request.is_disconnected():
                break

            # 2) 非阻塞取事件，同时允许心跳定时触发
            try:
                event = await asyncio.wait_for(queue.get(), timeout=15.0)
            except asyncio.TimeoutError:
                # 3) 心跳：15 秒无数据时发送注释帧，防止代理/负载均衡器切断连接
                yield ServerSentEvent(comment="keepalive")
                continue

            # 4) 结构化输出，携带 event id 支持 Last-Event-ID 续传
            yield ServerSentEvent(
                data=json.dumps(event["data"]),
                event=event.get("event", "message"),
                id=event.get("id"),
            )

    except asyncio.CancelledError:
        # 客户端断开或服务器关闭时，sse-starlette 会取消此协程
        raise
    finally:
        # 5) 无论何种退出路径，务必清理注册表
        await unregister_connection(client_id)


# ---------- 路由入口 ----------
@app.get("/stream/{client_id}")
async def stream(request: Request, client_id: str):
    try:
        queue = await register_connection(client_id)
    except RuntimeError:
        return JSONResponse({"error": "too_many_connections"}, status_code=503)

    return EventSourceResponse(
        sse_event_generator(request, client_id, queue),
        ping=15,                         # 库级心跳兜底（与生成器心跳二选一，通常用库的即可）
        shutdown_event=app.state.shutdown_event,
        shutdown_grace_period=5.0,       # 允许生成器发送 farewell 事件
    )


# ---------- 优雅关闭 ----------
@app.on_event("shutdown")
async def shutdown():
    app.state.shutdown_event.set()
    # 给连接 5 秒发送 farewell，然后强制清理
    await asyncio.sleep(5)
    CONNECTION_REGISTRY.clear()
```

其它注意事项：

（1）生产部署时显式设置 Uvicorn 的并发上限，避免健康检查失败和级联超时

```bash
# 与单 worker 的 MAX_CONNECTIONS_PER_WORKER 协同设定
uvicorn app:app --workers 1 --limit-concurrency 5000 --timeout-keep-alive 60
```

（2）多 Worker 部署：连接状态不能放在进程内存里。**将"连接归属"与"事件产生"分离**

```
事件生产者 → Redis Pub/Sub / Streams → 每个 worker 的监听器 → 本 worker 的连接队列
```

### LLM Token 流式 SSE 端到端时序图

LLM Agent 长任务（如文档分析、代码生成、多轮规划）的典型模式是：客户端发起 SSE 订阅 → 后端调用 LLM streaming API → 把 LLM 吐出的 token 即时转译成 SSE event 推给客户端。下面的时序图展示一条端到端路径上的关键交互，包括中间层如何做连接管理、如何处理 LLM 内部阻塞调用、以及客户端如何消费 token。

```mermaid
sequenceDiagram
    autonumber
    participant C as 客户端<br/>（浏览器 / IDE）
    participant S as FastAPI SSE 端点<br/>（EventSourceResponse）
    participant L as LangChain / 自定义 LLM 封装<br/>（async streaming iterator）
    participant M as LLM Provider<br/>（OpenAI / DeepSeek / 本地模型）
    participant R as Redis Pub/Sub<br/>（跨 worker 广播）

    C->>+S: GET /stream/{client_id}（HTTP long connection）
    S->>+S: register_connection(client_id, bounded_queue)
    S-->>-C: 200 OK · Content-Type: text/event-stream
    Note over S: 连接已就绪，SSE 生成器协程<br/>进入 while 循环等 queue.get()

    C->>S: POST /agent/run（任务入口，触发 LLM 调用）
    S->>L: invoke_with_stream(task) 或 stream()
    L->>+M: POST /v1/chat/completions<br/>stream: true
    M-->>-L: 立即返回 chunked response 流

    loop 每个 token chunk
        M-->>L: delta: { role: assistant, content: "你" }
        L->>L: 解析 delta，组装增量内容
        L->>S: yield ServerSentEvent(<br/>  event="delta",<br/>  data='{"content":"你","index":1}',<br/>  id="evt-001"<br/>)
        S->>S: queue.put_nowait(payload)
        S-->>C: data: {"content":"你"}\n\n
    end

    opt 中途发生事件（工具调用、进度更新）
        L->>R: PUBLISH sse:events {targets:client_id, event:"tool_call", ...}
        R->>S: PUBLISH 到达本 worker
        S->>C: event: tool_call\ndata: {"name":"bash",...}\n\n
    end

    L-->>S: LLM 流结束，yield ServerSentEvent(event="done", ...)
    S-->>C: event: done\ndata: {"usage":{...}}\n\n
    S->>+S: asyncio.wait_for(queue.get(), timeout=15s)
    alt 15s 无新事件
        S-->>C: : keepalive\n\n
    else 客户端发起重连<br/>（携带 Last-Event-ID）
        C->>S: 重连请求<br/>Last-Event-ID: evt-001
        S->>R: 从 Redis Streams 回溯未消费事件
        R-->>S: 历史 events
        loop 每个未消费事件
            S-->>C: 补推该 event
        end
    end
    S->>-S: unregister_connection(client_id)<br/>CONNECTION_REGISTRY.pop(...)

    Note over S: 断开检测（request.is_disconnected()）<br/>会导致 while 循环提前 break<br/>finally 块保证注册表清理
```

**关键落点**（对照图中标号）：

1. SSE 端点**立即返回 200 OK** 进入长连接模式，生成器协程卡在 `queue.get()` 上等待——这一步不占 CPU，只占 fd 和一条内存队列。
2. LLM streaming 必须是 **async 迭代器**。任何在 token 循环里发生的同步阻塞（`time.sleep`、同步 Redis、同步 DB）都会冻结**整个 event loop**，该 worker 上的所有 SSE 连接全部停摆。
3. Redis Pub/Sub 用来处理"中途事件"（工具调用、进度更新、Agent 状态变更）——**不是用来转发 LLM token**。Token 直接在发起 SSE 的那个 worker 上推，不走 Redis，否则多一跳延迟。Redis 只负责跨 worker 的状态广播。
4. 客户端重连携带 `Last-Event-ID`，后端从 Redis Streams 回溯未消费事件补推，而不是从头开始。这要求事件**必须持久化**（Redis Streams / Kafka / DB），不能只存在内存队列里。
5. **断开检测 + finally 清理**。LLM 调用慢、客户端切页、代理断连都会导致异常退出。Python 代码里 `await request.is_disconnected()` 是第一道闸门，`finally` 里 `unregister_connection` 保证注册表不泄漏。

---

## Java 中的生产级 SSE

Java 中的 SSE 也有多重实现方式。假如存量同步代码多、阻塞式下游、团队不想全面切响应式，那可以选择 **SseEmitter + Java 21 虚拟线程**，编程方式上更接近 Python。但如果是新功能、流式数据链路、大量空闲长连接、LLM token 推送等场景，最好选择声明式编程方式：**Spring WebFlux + Reactor Netty + `Flux<ServerSentEvent>`**。

伪代码实现：

```java
// ============================================================
// 伪代码：Spring WebFlux + Flux<ServerSentEvent> 生产级 SSE
// 核心：Sinks 多播 / 背压 / Redis 跨实例 / 优雅关闭
// ============================================================

@Configuration
public class SseConfig {
    // 每个 worker 的连接注册表：userId -> Sinks.Many<ServerSentEvent<?>>
    private final Map<String, Sinks.Many<ServerSentEvent<?>>> registry =
            new ConcurrentHashMap<>();

    @Bean
    public RedisMessageListenerContainer sseListener(RedisConnectionFactory cf,
            ObjectMapper mapper) {
        var container = new RedisMessageListenerContainer();
        container.setConnectionFactory(cf);
        container.addMessageListener((message, pattern) -> {
            var payload = mapper.readValue(message.getBody(), EventPayload.class);
            var target = payload.targetUserId();
            var sink = registry.get(target);
            if (sink == null) return;   // 目标连接不在本 worker，静默忽略
            // 关键：tryEmitNext 不阻塞 Redis 监听线程
            var result = sink.tryEmitNext(toSseEvent(payload));
            if (result.isFailure()) {
                // 背压或已终止：记录慢消费者，按策略处理
                log.warn("emit failed for {}, reason={}", target, result);
                registry.remove(target, sink);
                sink.tryEmitComplete();
            }
        }, new PatternTopic("sse:event:*"));   // 按用户维度频道
        return container;
    }
}

@RestController
public class SseController {
    private final Map<String, Sinks.Many<ServerSentEvent<?>>> registry;
    private final AtomicInteger activeConnections = new AtomicInteger();
    private static final int MAX_CONNECTIONS = 12_000;   // 单 worker 硬上限

    @GetMapping(value = "/stream/{userId}",
                produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public Flux<ServerSentEvent<?>> stream(@PathVariable String userId) {
        if (activeConnections.incrementAndGet() > MAX_CONNECTIONS) {
            activeConnections.decrementAndGet();
            return Flux.error(new ResponseStatusException(
                    HttpStatus.SERVICE_UNAVAILABLE, "connection limit"));
        }

        // 1) 创建背压可控的 Sink
        //    multicast().onBackpressureBuffer(256)：
        //    下游消费慢时，最多缓冲 256 个事件，超出按溢出策略处理
        Sinks.Many<ServerSentEvent<?>> sink =
                Sinks.many().multicast().onBackpressureBuffer(256);

        // 2) 注册到本地表，供 Redis 监听器投递
        registry.put(userId, sink);

        // 3) 构造响应流：sink 的数据 + 心跳 + 断开清理
        Flux<ServerSentEvent<?>> heartbeat = Flux.interval(Duration.ofSeconds(15))
                .map(i -> ServerSentEvent.<Object>builder()
                        .comment("keepalive").build());

        Flux<ServerSentEvent<?>> events = sink.asFlux();

        // merge 心跳与业务事件；doFinally 是 WebFlux 的断开清理钩子
        return Flux.merge(events, heartbeat)
                .doFinally(signal -> {
                    // 客户端断开（由 Netty 底层事件驱动，自动感知）/ 取消 / 错误都会走到这里
                    registry.remove(userId, sink);
                    sink.tryEmitComplete();
                    activeConnections.decrementAndGet();
                });
    }
}

// 事件发布入口（由业务侧调用）
@Service
public class EventPublisher {
    private final StringRedisTemplate redis;
    public void publish(String userId, EventPayload payload) {
        // 发布到 Redis，所有 worker 实例订阅同一频道
        // 只有持有该 userId 连接的 worker 会命中 registry 并推送
        redis.convertAndSend("sse:event:" + userId, toJson(payload));
    }
}
```

业务流程：

```
┌─────────────────────────────────────────────────────────────┐
│  业务层 (Service)  ← 业务代码写在这里                         │
│    orderService.shipOrder(orderId)                          │
│      └─ 事务内: 改 DB 状态                                    │
│      └─ 事务提交后: publisher.publish(userId, event)          │
│                       │                                     │
│                       ▼                                     │
│  事件发布层 (EventPublisher)  ← 业务不直接调 Redis             │
│    redis.convertAndSend("sse:event:" + userId, json)        │
│                       │                                     │
│                       ▼                                     │
│  Redis Pub/Sub (跨 worker 广播)                              │
│                       │                                     │
│                       ▼                                     │
│  各 worker 的 RedisMessageListenerContainer                  │
│    → registry.get(userId) → sink.tryEmitNext(event)         │
│                       │                                     │
│                       ▼                                     │
│  SseController 的 Flux → Netty 写出 → 浏览器                 │
└─────────────────────────────────────────────────────────────┘
```

---

## SSE 的基础设施

* **禁用代理缓冲**：Nginx 默认会缓冲响应体，SSE 需要 `proxy_buffering off;` 和 `proxy_cache off;`
* **读超时大于心跳间隔**：如果心跳是 15 秒，代理的 `proxy_read_timeout` 必须显著大于 15 秒（如 60 秒），否则代理会在两次心跳之间主动断开连接。
* **Last-Event-ID 恢复连接**：要求事件在**持久化存储（Redis Streams / Kafka / 数据库）中保留一段时间**，恢复时从该 ID 续取事件进行推送，而不是从头开始。
* **上游事件不阻塞下游**：Redis 监听器、消息队列 consumer、业务 Service 都不能直接写 SSE OutputStream——必须经由**有界队列 / 非阻塞 Sink**。一旦推送循环阻塞，会级联拖垮整个 worker。
* **连接归属与事件产生分离**：多实例部署下事件生产者不知道谁持有目标连接，它只需要"把事件扔给 Redis"——持有连接的那个 worker 会命中本地注册表并完成定向推送。
