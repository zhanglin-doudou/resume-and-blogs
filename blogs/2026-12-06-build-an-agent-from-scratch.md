---
title: 从零做一个能上线的 Agent：以「星星助手」为例
description: 用一个真实上线的股票问答 Agent 当样板，拆解业务边界、固定图架构、工具白名单、数字校验、降级与回放，并给出 12 条上线前检查清单。
date: 2026-12-06
tags: [Agent, LLM, 架构设计, 工程实践]
slug: build-an-agent-from-scratch
repo: https://github.com/zhanglin-doudou/stock-analyze/blob/master/docs/blog
---

# 从零做一个能上线的 Agent：以「星星助手」为例

> 目标读者：会用大模型 API，但还没亲手搭过一个「能干活、不出错、可上线」的问答 Agent 的工程师。  
> 方法：不讲抽象概念，直接拿本仓的 **星星助手** 当样板，按「一轮回答」的时间顺序拆开看——**先想什么、后想什么、每一步在代码里长什么样**。  
> 一句话结论：**Agent 的成熟度，不取决于模型多聪明，而取决于你在模型之外套了多少「约束」和「兜底」。**
>
> 线上环境：[星星助手-交易复盘系统](https://www.xingst.site/guide)

---

## 0. 先对齐一个共识：Agent 不是「接个大模型 SDK」

很多人对 Agent 的想象是：装个 SDK、写段 prompt、调通接口，就结束了。但一个真正能上线的问答 Agent，至少要正面回答六个问题：

| # | 要回答的问题 | 对应能力 | 星星助手的做法 |
| --- | --- | --- | --- |
| 1 | 用户的话是什么意思？ | 理解 | LLM 解析意图/期间/实体，规则兜底 |
| 2 | 该去查哪些数据？ | 规划 / 工具选择 | 意图映射到 11 个只读工具，白名单 + 预算 |
| 3 | 查到的数据怎么变成人话？ | 生成 | 确定性模板打底，LLM 可选润色 |
| 4 | 模型胡说八道怎么办？ | 校验 / 降级 | 数字白名单 + 引用校验 + 降级文案 |
| 5 | 用户想停、模型超时怎么办？ | 控制 | SSE 流式 + 取消 + 独立任务落库 |
| 6 | 出了问题能不能复现？ | 留痕 / 回放 | 全量事件入库，支持 trace / replay |

星星助手的核心取舍是：**把这六件事做成一条固定流水线，而不是全丢给模型自由发挥。** 这是入门者最该先建立的观念——模型只负责「理解」和「措辞」，其余环节用确定性代码兜住。

---

## 1. 动手写代码前，先想清楚 4 件事

初学者最常见的路径是：`pip install langchain` → 写个 prompt → 调模型 → 「我的 Agent 做好了」。然后一问具体数字就错、一给建议就违规、一上线就被刷爆。

在写第一行代码前，先回答下面四个问题。星星助手的取舍可以当参照，但答案必须来自你自己的业务。

### 1.1 业务边界：它到底「能做什么、不能做什么」？

先画一条线：**哪些问题该回答、哪些该拒绝、哪些该澄清**。这条线会决定后面所有设计。

星星助手的线（[chat/AGENTS.md §2]($repo/../../backend/packages/delivery/src/stock_delivery/chat/AGENTS.md#L75-L85)）：

- ✅ 能：查自己的资产、收益、回合、流水、指标、归因、板块、数据质量（11 个只读工具）。
- ❌ 不能：给买卖建议 / 目标价 / 收益预测（[validator.py 禁建议词]($repo/../../backend/packages/delivery/src/stock_delivery/chat/validator.py#L118-L187)）。
- ❓ 要澄清：指代不明（例如「它涨了吗」没有唯一目标）时返回 `needs_clarification`，而不是瞎猜。

> 为什么先想这个？因为**边界就是安全**。一个没有边界的 Agent 迟早会说出不该说的话。把边界写进「语义契约」（见 §3.3），让理解、规划、校验都引用同一份，而不是散落在各处的 `if-else` 里。

### 1.2 正确性：回答错了怎么办，能不能证明它没错？

问答类 Agent 最怕「一本正经地胡说」。星星助手的策略是**数字必须有出处**：

- 模型只能重述工具返回的数字，不能自己算、不能编。
- [validator.py]($repo/../../backend/packages/delivery/src/stock_delivery/chat/validator.py#L118-L187) 把答案里的每个数字拿去和「工具结果白名单」比对，不在白名单里就判失败。
- 引用必须用 `[[n]]` 标记，且编号要对应真实的 citation。

> 入门要点：**不要相信模型的算术，也不要相信它的记忆。** 关键数字一律从你的数据源拿，让模型只负责「措辞」。模型负责表达，程序负责事实。

### 1.3 安全与合规：数据会不会串号、会不会泄露、能不能审计？

- **租户隔离**：6 张表全带 `user_id`，PostgreSQL RLS 兜底，仓储方法显式接收 `user_id`（[models.py L419-L604]($repo/../../backend/packages/platform/src/stock_platform/models.py#L419-L604)）。A 用户永远看不到 B 用户的数据。
- **敏感信息**：API key 只从环境变量读，**不打日志、不入库、不写 trace**（[chat/AGENTS.md §5]($repo/../../backend/packages/delivery/src/stock_delivery/chat/AGENTS.md#L128-L156)）。`chat_llm_call` 存 request/response，但会剔除 key。
- **可审计**：每轮的理解结果、工具调用、LLM 请求、执行事件全量落库，可 trace、可 replay（见 §3.6）。

> 入门要点：从第一天就把「这个用户的数据别人能不能看到」「出了事能不能查到是谁、什么时候、调了什么」想清楚。补做隔离的成本，远高于一开始就做。

### 1.4 成本与体验：花多少钱、等多久、失败了长什么样？

- **成本**：LLM 调用要钱也要时间。星星助手限制每轮最多 3 个（legacy）/ 6 次（平台）工具调用，`LLM_RETRY_ON_429` 最多重试 3 次，并用 `CHAT_RPM=3`、`CHAT_DAILY_TURNS=50` 限速（[config.py L186-L197]($repo/../../backend/packages/platform/src/stock_platform/config.py#L186-L197)）。
- **体验**：SSE 流式输出，而不是转圈等十秒；支持中途停止；失败时给降级文案，而不是 500。

> 入门要点：**先算清「一次回答的成本和延迟上限」，再决定用多大的模型、调几次。** 免费额度也会用完；429 时无脑加大重试，只会把自己打挂。

把四个问题收拢成一张表，后面每一节都能对得上：

| 问题 | 落成的设计约束 | 典型代码位置 |
| --- | --- | --- |
| 业务边界 | 意图目录 + 拒绝/澄清分支 | `catalog.py` / `understanding.py` |
| 正确性 | 数字白名单 + 引用校验 | `validator.py` |
| 安全合规 | 租户隔离 + 只读工具 + 不落 key | `models.py` / `executor.py` |
| 成本体验 | 工具预算 + 重试上限 + 限速 + 流式 | `config.py` / `runtime.py` |

---

## 2. 再想架构：分层、端口与固定图

### 2.1 为什么要分层？——「换模型」不该改业务代码

星星助手的分层大致是这样：

```
前端（展示） → api（协议/SSE） → delivery（编排） → review（业务取数） → platform（DB/配置）
                                      ↑ 只认契约端口
                              contracts（DTO/枚举/端口/语义契约，零依赖）
```

核心手法叫 **端口与注入（Ports & Adapters）**：delivery 层只依赖接口，不依赖实现。

看真实代码——`delivery` 要查数据，但它**不 import** `stock_review`，只认一个协议 [ChatDataPort]($repo/../../backend/packages/contracts/src/stock_contracts/chat/ports.py#L12-L15)：

```python
class ChatDataPort(Protocol):
    async def invoke(self, tool: ToolName, args: Mapping[str, Any]) -> ToolResult: ...
```

真正的实现 `ChatQueryFacade` 在 `stock_review`，由 **api 层**构造好注入进来（[router L564]($repo/../../backend/services/api/src/stock_api/routers/chat.py#L564)）。

这样做的直接好处：

1. 编排逻辑可以单独测试——塞个 fake 数据端口就行；
2. 换数据源、换模型，都不用改编排；
3. import-linter 会强制这条边界（`make typecheck`），下层一旦反向 import 上层就报错。

入门者常犯的错，是把「调模型」「查数据库」「拼 HTTP 响应」全写在一个文件里，结果改一处崩三处。**先画分层图，再写代码。**

### 2.2 固定图 vs 自由 Agent Loop：新手该选哪个？

这是 Agent 开发最核心的架构抉择：

| 维度 | 固定图（星星助手） | 自由 Agent Loop（如 ReAct） |
| --- | --- | --- |
| 流程 | 节点和连线写死，模型只在节点内干活 | 模型自己决定「下一步思考 / 调工具 / 回答」，可循环 |
| 正确性 | 高——每一步可控、可校验 | 低——可能绕圈、漏步骤、调错工具 |
| 灵活性 | 低——加能力要改图 | 高——给个新工具就能自己用 |
| 成本 | 可预测——调用次数有上限 | 不可控——可能无限循环烧 token |
| 适合 | 业务边界清晰、要合规、要对账的场景 | 开放式探索、研究助理、容忍出错的场景 |

星星助手选了**固定图**，因为它要回答的是「我这个月赚了多少」这类**必须准确**的问题，错一个数字就是事故。它的拓扑写死在 [graph.py L13-L45]($repo/../../backend/packages/delivery/src/stock_delivery/chat/graph.py#L13-L45)：

```
load_context → understand → (clarify | execute_tools) → compose → (answer | validate)
answer → validate → (persist | retry | fallback) → persist → END
```

并且**故意不用** LangGraph 的 checkpointer（会话状态从数据库读，不从 checkpoint 恢复），也不用 `AgentExecutor`（[chat/AGENTS.md §依赖铁律]($repo/../../backend/packages/delivery/src/stock_delivery/chat/AGENTS.md#L33-L39)）。

> 给入门者的建议：**第一个 Agent 用固定图。** 等你能稳定控制「模型什么时候被调用、调用几次、结果怎么校验」之后，再尝试给模型更多自主权。一上来就做自由 Agent，99% 的时间会花在排查「它为什么又瞎调工具 / 死循环」上。

### 2.3 怎么选：先看边界和错误代价

把上面的取舍压缩成一张决策图：

```mermaid
flowchart TD
    Q[要做一个问答 Agent] --> B{业务边界清晰<br>且出错代价高?}
    B -->|是| FIXED[选固定图: 理解→工具→答案→校验→降级]
    B -->|否| LOOP[可考虑自由 Agent Loop]
    FIXED --> P{数据来自自有系统?}
    P -->|是| PORT[用端口注入: delivery 不碰 DB/HTTP]
    P -->|否| RAG[考虑 RAG / 向量检索]
    LOOP --> GUARD[必须加: 最大步数 / 工具白名单 / 预算 / 人类确认]
```

一句话：**先确定「错了代价多大」，再决定「给模型多少自由」。**

### 2.4 一条最小可跑的流水线长什么样

去掉框架，固定图的骨架其实很短。下面这段伪代码保留了星星助手的关键约束：规则兜底、澄清优先、工具预算、模板打底、校验失败降级。

```python
MAX_TOOL_CALLS = 6

async def run_turn(question: str, deps) -> TurnState:
    st = TurnState(question=question)

    # 1. 理解：LLM 给建议，低质量输出回落规则
    st.intent = await understand(question, deps.llm)
    if st.intent.confidence <= 0 or not st.intent.resolved_query:
        st.intent = rule_based_intent(question)

    # 2. 指代不明：先澄清，不猜
    if st.intent.needs_clarification:
        st.answer = ask_for_clarification(st.intent)
        return st

    # 3. 取数：只调白名单内的只读工具，且有预算
    for call in plan_tools(st.intent):
        if st.tool_calls >= MAX_TOOL_CALLS:
            st.degrade_reason = "TURN_BUDGET_EXCEEDED"
            break
        st.tool_results[call.name] = await deps.data.invoke(call.name, call.args)
        st.tool_calls += 1

    # 4. 生成：模板打底，模型只做措辞
    draft = compose_template(st.intent, st.tool_results)
    st.answer = await polish(draft, deps.llm) or draft

    # 5. 校验：失败重试一次，再失败走降级
    verdict = validate(st.answer, st.tool_results)
    if not verdict.ok:
        st.answer = await polish(draft, deps.llm) or draft
        verdict = validate(st.answer, st.tool_results)
    if not verdict.ok:
        st.answer = compose_fallback(st.intent, verdict.reason)
        st.degrade_reason = verdict.reason

    return st
```

这段代码不依赖任何 Agent 框架，但已经具备「可控」的基本形状：**模型被调用几次、能调哪些工具、答案怎么校验、失败给什么，都是显式写出来的。**

---

## 3. 拆开一轮回答：六个关键节点

下面按「一轮回答」的时间顺序过一遍真实代码。目标不是让你背代码，而是看到**每个设计决策在代码里的落点**。

### 3.1 语义理解：别全信模型，要有规则兜底

`understand` 节点（[runtime.py L151-L231]($repo/../../backend/packages/delivery/src/stock_delivery/chat/runtime.py#L151-L231)）调 LLM 解析出意图、期间、实体和指代。但模型会抽风——比如小模型可能返回 `confidence=0`、`period.value=null`。

所以有一条铁律（[chat/AGENTS.md §3]($repo/../../backend/packages/delivery/src/stock_delivery/chat/AGENTS.md#L99-L115)）：

> 低质量输出（`confidence <= 0` 或 `resolved_query` 为空）**必须回落到规则理解**，不能把每个问题都变成「请补充」。

此外，像「本月赚了多少」这种高确定性问法，由 `understanding._explicit_intents()` **规则优先覆盖**模型输出，强制归到 `portfolio`（读资产表）而不是 `performance`（读指标）——因为业务上「赚了多少元」和「收益率多少」是两个口径。

> 入门要点：**LLM 输出是「建议」，不是「事实」。** 在它后面接一层确定性规则做修正和兜底，体验和准确率都会上一个台阶。

### 3.2 工具：白名单 + 只读 + 预算

工具是 Agent 的「手」。星星助手的手有严格约束（[chat/AGENTS.md §2]($repo/../../backend/packages/delivery/src/stock_delivery/chat/AGENTS.md#L62-L97)）：

1. **白名单**：只有 11 个内置只读工具，模型不能自己发明工具。
2. **只读**：[ToolExecutor 强制 `side_effect == "read"`]($repo/../../backend/packages/delivery/src/stock_delivery/chat/tools/executor.py#L69-L71)，否则拒绝。聊天不做写操作。
3. **预算**：单轮工具调用上限 `CHAT_MAX_TOOL_CALLS`（默认 6），超了返回 `TURN_BUDGET_EXCEEDED`，而不是继续调。
4. **去重**：相同 `(tool_id, args)` 命中缓存，不重复查。
5. **schema 校验 + 超时**：参数不对直接报错；每个工具独立超时。

> 入门要点：**永远不要让模型能调用任意工具或任意代码。** 即使是开源框架的默认行为，也要加白名单和预算。工具是 Agent 出事的最高发区。

### 3.3 语义契约：让「理解 / 规划 / 校验 / 前端」说同一种语言

这是星星助手里很值得学的一个设计：把「意图、能力、槽位、工具」做成一份**单一来源**的目录 [catalog.py]($repo/../../backend/packages/contracts/src/stock_contracts/chat/catalog.py#L1-L15)，放在零依赖的 contracts 层，谁都能引用：

- 理解 prompt 从它渲染；
- `LlmPlanner` 从它渲染工具列表做规划；
- 能力发现 API（`GET /chat/capabilities`）把它推给前端「能力介绍」弹窗；
- 前端空态的建议问法 chips 也和它同源。

好处很直接：**改一个意图，全链路同步**，不会出现「后端认这个意图、前端没提示」的漂移。

> 入门要点：当你发现同一个概念（比如「意图」「工具」）在三个地方各写了一份，就该把它上提成一份契约了。**重复定义 = 漂移的温床。**

### 3.4 生成答案：模型只「措辞」，不「算数」

`composer` 先产出一个**确定性模板答案**（带 citations，模型挂了也能用），然后 `answer` 节点可选地让 LLM 把模板润色成人话（[chat/AGENTS.md §6]($repo/../../backend/packages/delivery/src/stock_delivery/chat/AGENTS.md#L158-L173)）。

关键约束：**金额、比率只渲染后端给的字符串，delivery 层不做任何计算**（根 AGENTS.md 坑 1：全仓禁止 float，金额用标度整数，边界才转字符串）。模型不许算新数字、不许给买卖建议。

> 入门要点：把「算」和「说」分开。程序算（精确、可复现），模型说（自然、得体）。让模型算数，是 Agent 出 bug 的重灾区。

### 3.5 校验与降级：给模型上最后一道闸门

[validator.py]($repo/../../backend/packages/delivery/src/stock_delivery/chat/validator.py#L118-L187) 在答案出门前检查四件事：

1. 数字有没有出处；
2. 引用编号对不对；
3. 有没有出现建议词；
4. 有没有 HTML / 脚本注入。

失败不抛 500，而是走降级链：重试 1 次 → 还失败 → `fallback` 输出模板文案，并附带 `degrade_reason` 和 `what_to_do`。

> 入门要点：**设计「失败时用户看到什么」和设计「成功时」一样重要。** 永远要留一条降级路径，让用户在模型抽风时仍能得到体面、可操作的回应，而不是一个报错页。

### 3.6 SSE 流式 + 中途停止 + 留痕回放

**流式输出**：[router chat.py L663-L857]($repo/../../backend/services/api/src/stock_api/routers/chat.py#L663-L857) 用 SSE，事件顺序是：

```
meta → step → delta → done
```

正文按 48 字一片、20ms 一片推送，让用户感觉在「实时打字」，而不是盯着转圈。

**中途停止**：用户点停止 → 后台任务取消 → 半写回滚 → 用**独立任务 + `asyncio.shield`** 落库一条「用户已停止对话」（`status=abort`）→ 推送 `turn.cancelled` + `done`。细节是：即使前端断连，落库也要完成（`_ORPHAN_PERSIST_TASKS`）。

**留痕回放**：每轮的工具参数/结果、LLM request/response、执行事件全量入库，提供 `GET /trace` 和 `POST /replay`（`deterministic | llm | full`）。线上出问题，拿 `turn_id` 就能原样复现。

> 入门要点：流式、停止、回放，是「demo Agent」和「产品 Agent」的分水岭。流式决定体验，停止决定可控，回放决定能不能排障。**没有回放的 Agent，线上出问题你只能猜。**

---

## 4. 扩展性：现在能用，以后变大怎么办？

做第一个 Agent 时不用追求完美，但要**留好长大的口子**。

### 4.1 多模型 / 多供应商

模型供应商做成目录 [config/llm_providers.json]($repo/../../config/llm_providers.json)，用统一的 `OpenAiCompatProvider`（任何 OpenAI-compatible 接口都能接）。用户可在设置页选模型，按请求动态路由（`_resolve_llm`，[router L518-L529]($repo/../../backend/services/api/src/stock_api/routers/chat.py#L518-L529)），改了下条消息生效，不用重启。

CI 用 `FakeProvider`，不花真钱、不依赖网络。

> 入门要点：**把「模型」当成可替换的依赖**，用一个薄适配层包住。这样从 A 模型换到 B 模型，业务代码一行不动。

### 4.2 多工具

新工具的真实扩展点：`stock_review/application/chat/provider.py` 的 `BUILTIN_SPECS` + handler（`TOOL_PLATFORM_ENABLED=true` 路径），或 legacy 的 `ToolName` + `_tools_for()`（`false` 路径）。注意**两条路径都要补**，并且要补 citations 和测试。

> 现状槽点（事实）：双路径长期并存是维护负担，理想是收敛到一条。入门者学的时候看一条就行，别被两条绕晕。

### 4.3 长上下文

策略是「滑动窗口 + 压缩」，而不是「无限堆 token」：默认取最近 10 轮，超过 160K token 就压缩（工具结果瘦身 → 滚动摘要 → 截断），摘要写回 `chat_conversation.summary`（[context.py L47-L118]($repo/../../backend/packages/delivery/src/stock_delivery/chat/context.py#L47-L118)）。

> 入门要点：**上下文不是越大越好。** 越大越贵越慢，模型注意力也越分散。先想好「一轮回答真正需要哪些历史」，再决定窗口和压缩策略。

### 4.4 多副本：这里是星星助手的已知短板

`ChatInflightRegistry` 是**单进程内存**的（[chat_inflight.py]($repo/../../backend/packages/platform/src/stock_platform/chat_inflight.py)），部署也是单进程 uvicorn。好处是简单，坏处是**多副本时 in-flight 计数和停止信号不跨进程同步**，只能 best-effort。

> 入门要点：单进程内存状态（计数器、锁、正在运行的 task 引用）是最容易被忽略的扩展瓶颈。**如果一开始就预计要多副本，把这些状态放到 Redis / PG**；如果确定单进程，就在文档里写清楚「不支持多副本」，别让人误以为能横向扩。

### 4.5 可观测

每次 LLM 调用写结构化日志（成功 `info` / 失败 `error`，包含 provider/model/tokens/latency，**不含 messages 正文和 key**）；`chat_turn` 记录 `llm_used`、`fallback`、`degrade_reason`、`latency_ms`；`chat_turn_event` 记录完整轨迹。这些是排障和成本分析的基础。

---

## 5. 业务角度：技术之外的事

技术能跑通，不代表能上线。星星助手在「业务正确」上有几个坚持：

- **零口径**：前端只渲染后端给的 `*_pct` / `*_display` 字符串，不做 `Number()` / `parseFloat`，避免浮点误差（根 AGENTS.md 板块铁律 6，聊天回答同理）。
- **降级文案要可操作**：失败不只说「出错了」，而是给 `what_to_do`，比如「稍后重试，或缩小时间范围」。
- **合规可回放**：金融场景下，每一句回答都要能追溯到数据来源和计算过程，回放机制就是为此。
- **用户偏好**：模型选择、（未来的）回答风格都走用户偏好组，不写死。

> 入门要点：把自己当成**挑剔的用户 + 合规审计员**，各用一遍你的 Agent。用户看到的每一个字、每一个状态、每一次失败，是不是都说得过去？

---

## 6. 对比成熟问答助手：DeepSeek / 豆包

把星星助手和成熟产品比，不是为了分高下，而是看清楚**不同设计哲学的取舍**。下面的事实基于公开文档（[DeepSeek API 文档](https://api-docs.deepseek.com/api/create-chat-completion)、[火山方舟文档](https://ark.volcengine.com/region:cn-beijing/docs/latest-model)），产品能力会随版本变化，以官方文档为准；星星助手的事实来自本仓代码。

### 6.1 它们是什么

| | 星星助手（本仓） | DeepSeek（API / 产品） | 豆包 / 火山方舟 |
| --- | --- | --- | --- |
| 定位 | 嵌入股票复盘工具的**垂直领域**问答 Agent | 通用大模型 + 推理模型（R1），开放 API | 通用助手 + 企业办公 + 开放平台（火山方舟） |
| 编排 | **固定图**，模型在节点内受控调用 | 提供模型能力 + function calling，**编排由调用方自定** | 提供模型 + Managed Agents 框架（记忆、沙箱工具等） |
| 推理 | 用 LLM 做理解/措辞，无显式 CoT | R1 有显式深度思考（推理链） | 支持 `thinking` / `reasoning_effort` 深度思考 |
| 上下文 | 10 轮窗口 + 160K 压缩 | 最高 128K 上下文 | 长上下文 + 可挂载 MemoryStore |

### 6.2 星星助手的优势

1. **确定性与可审计**：固定图 + 数字白名单 + 全量留痕回放，每一句回答都能复现和追责。这在金融、对账场景是刚需。
2. **数据安全边界硬**：租户 RLS 隔离 + 工具白名单 + 只读 + 禁建议词，模型「出事」的面被压到最小。
3. **成本可控**：调用次数、token、RPM 都有上限，不会出现自由 Agent 无限烧钱的情况。
4. **降级有保障**：模型挂了、校验失败了，都有模板兜底，用户永远拿到体面回应。

### 6.3 星星助手的不足（相对成熟产品）

1. **没有真正的记忆**：会话靠滚动摘要，没有跨会话的长期记忆库；豆包的 Managed Agents 支持 MemoryStore 异步整理（去重、合并、洞察沉淀），DeepSeek 生态也有各类记忆方案。
2. **没有 RAG / 知识库**：不能接外部文档检索；豆包企业版支持百万篇文档搜索，DeepSeek 也常配合 RAG 使用。星星助手是刻意不做。
3. **灵活性低**：固定图意味着加全新能力要改代码、改图、改测试；通用 Agent 给个新工具就能自己摸索着用。
4. **不支持开放式推理 / 多步探索**：R1 的深度思考、豆包的 deep-thinking 适合「帮我研究一下 X」这类开放问题；星星助手只擅长「查一个确定的数」。
5. **多副本扩展未解决**：in-flight 内存态限制了水平扩展；成熟平台天然支持分布式。

### 6.4 一句话总结取舍

> **星星助手 = 用「约束和兜底」换「准确和可控」**，适合边界清晰、出错代价高的垂直业务。  
> **DeepSeek / 豆包 = 用「模型能力和开放生态」换「灵活和通用」**，适合开放式、探索式场景，或作为你自己 Agent 的「模型供应商」。

两者并不冲突：你完全可以**用 DeepSeek 或豆包的模型当星星助手的 LLM 供应商**（它们都是 OpenAI-compatible 接口，接到 `OpenAiCompatProvider` 即可），同时保留固定图、校验、隔离这套「安全带」。这正是分层 + 端口注入的价值——**模型可换，安全不变。**

---

## 7. 上线前 Checklist

做一个 Agent 前，逐条确认：

**边界与正确性**

- [ ] **业务边界**写下来了吗？哪些能答、哪些拒绝、哪些澄清？
- [ ] **关键事实**是程序算的还是模型算的？（应该是前者）
- [ ] 有没有**校验闸门**？模型输出不合法时会怎样？
- [ ] 有没有**降级路径**？模型挂了用户看到什么？

**安全与合规**

- [ ] 有没有**留痕和回放**？出问题能复现吗？
- [ ] **租户隔离**做了吗？A 能看到 B 的数据吗？
- [ ] **API key** 不会进日志 / 数据库 / trace 吧？

**成本与体验**

- [ ] **成本和延迟**有上限吗？（工具次数、重试、限速）
- [ ] 支持**流式**和**中途停止**吗？

**架构与运维**

- [ ] **分层和端口**清晰吗？换模型要改编排吗？
- [ ] 是**固定图**还是自由 loop？如果是 loop，有最大步数和工具白名单吗？
- [ ] 文档里写清楚了**已知短板**（比如不支持多副本）吗？

做完这些，你的 Agent 就从「能跑的 demo」变成「能上线的产品」了。

---

## 延伸阅读

- [chat 子模块约定]($repo/../../backend/packages/delivery/src/stock_delivery/chat/AGENTS.md)（意图表、工具约束、依赖铁律）
- [delivery 层依赖边界]($repo/../../backend/packages/delivery/AGENTS.md)
- [智能分析助手完整设计]($repo/../../docs/architecture/2026-11-20-intelligent-assistant-design.md)
- [LLM Planner 开发设计]($repo/../../docs/architecture/2026-11-25-llm-planner-design.md)
- [模型供应商切换]($repo/../../docs/architecture/2026-11-22-llm-provider-switching.md)
