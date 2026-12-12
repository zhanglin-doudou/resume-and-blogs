---
title: Pi Agent 与 DSH 设计实现对比：一套可拼装 Agent 架构的两种路径
description: 结合源码拆解与架构图解，系统对比 Pi Agent 与 DeepSeek Harness（DSH）在整体架构、轮次模型、Loop 干预、工具设计、上下文组织与压缩机制上的核心差异。
date: 2026-12-12
tags: [Pi Agent, DSH, Agent Harness, Cordis, 架构对比, AI Agent]
slug: pi-agent-vs-dsh
cover: /blog/assets/images/pi-dsh-arch-cover.png
---

![Pi Agent 与 DSH 架构对比](assets/images/pi-dsh-arch-cover.png)

> 本文结合源码拆解与架构图解，系统梳理 Pi Agent（以下简称 Pi）与 DeepSeek Harness（以下简称 DSH）在设计哲学与工程实现上的核心差异。文中的流程图与源码片段为基于公开架构文档的示意性还原，用于辅助理解，不代表官方原始实现。

## 一、背景：两套 Harness，两种设计路线

Pi 由奥地利开发者 Mario Zechner 创建，定位是"越简单越强大"的极简 Agent Harness。其系统提示词加上所有工具定义合计不到 1000 token，默认只给模型四个工具：read、write、edit、bash。Pi 在 Terminal Bench 2.0 上与 Codex、Cursor、Windsurf 一同排进前五，并成为 OpenClaw 的核心引擎。

DSH 是 DeepSeek 于 2026 年 8 月 13 日随 V4-Pro 正式版一同开源的 Agent 运行框架。其关键词是"everything is a plugin"——模型接入、工具执行、会话记录、循环本身、界面，全部走插件机制。DSH 底层由开源插件框架 Cordis 驱动，发布后在 GitHub 获得约 17.37 万颗 Star。

两者的路线差异可以概括为：**Pi 把内核做到极薄，能力从外部扩展长出来；DSH 把一切做成可插拔的插件，用统一的运行时模型拼装整个系统**。

## 二、整体架构对比：一张图看懂两条路线

在钻进轮次、工具、上下文这些细节之前，先把两套系统的整体骨架摆在一起。一句话概括：**Pi 是"分层蛋糕"——极薄内核 + 外部扩展层；DSH 是"插件树"——Cordis 运行时图 + 只追加事件流，Agent Loop 夹在中间**。

### 2.1 Pi：极薄内核 + 分层包装式扩展

Pi 是一个 TypeScript monorepo，能力按层级切包，每一层只加自己这一层需要的能力，不越界：

```mermaid
flowchart TB
    subgraph UI["交互层 / 运行模式"]
        TUI["pi-coding-agent · TUI CLI"]
        WEB["pi-web-ui"]
        MODES["print/json · RPC · SDK 嵌入"]
    end
    subgraph CORE["运行时内核（极薄，<1000 token prompt）"]
        LOOP["pi-agent-core<br/>agent loop · 工具调度 · session 生命周期"]
        AI["pi-ai · 多模型统一 API"]
    end
    subgraph EXT["扩展层（按需挂载，不默认内置）"]
        EX["Extensions (TS 全系统访问)"]
        SK["Skills · 渐进披露"]
        TP["Prompt Templates"]
        TH["Themes"]
    end
    subgraph SESS["会话存储"]
        TREE["Session Tree · JSONL Append Only<br/>branch / fork / clone / compaction"]
    end

    USER["用户消息"] --> TUI
    TUI --> LOOP
    LOOP --> AI
    AI --> LLM["大模型 · 15+ provider BYOK"]
    LLM -->|tool calls| LOOP
    LOOP -->|read / write / edit / bash| FS["工作目录"]
    EXT -. 挂载 .-> CORE
    LOOP --> TREE
```

内核只做三件事：驱动循环、调度四个工具、管理 session 生命周期。模型接入、UI、技能、主题全部在扩展层，**需要才挂，不挂不进上下文**。这就是 Pi "主动不做" 清单（不内置 MCP / 子 Agent / Plan 模式 / 待办 / 权限弹窗 / 后台 bash）的架构根源——它们都被推到了扩展层。

### 2.2 DSH：Cordis 插件树 + 只追加事件流

DSH 启动时把一个个插件按顺序挂到一棵树上，产品就是这棵树跑起来的样子。它同时维护两套系统：**Cordis 运行时插件图（系统现在由什么组成）** 与 **Session 只追加事件流（系统刚才做过什么）**，Agent Loop 位于两者之间。

```mermaid
flowchart TB
    subgraph CFG["配置堆叠（后层覆盖前层）"]
        BUNDLE["profile 组合包 bundle"] --> PP["profile patch"]
        PP --> HP["home patch"]
        HP --> CP["CLI --patch 临时覆盖"]
    end
    subgraph RT["Cordis 运行时插件图 · 系统由什么组成"]
        ALOOP["core/agent-loop · Turn/Step 循环"]
        SESS["core/session · 只追加事件日志"]
        SP["core/system-prompt · PromptSection 拼接"]
        TOOLS["core/tools · 注册表 + 带把关执行流水线"]
        LLM["llm/llm · 消息 / 流式 / 模型适配"]
        PLUG["插件：模型 · 工具 · 技能 · 沙箱 · 存储 · 调度 · UI"]
        ALOOP --- SESS
        ALOOP --- SP
        ALOOP --- TOOLS
        ALOOP --- LLM
        PLUG -. 服务 / 事件 / effect .-> ALOOP
    end
    subgraph SEAM["Seam · 可替换能力三角色"]
        DEF["Service Definition 接口"]
        PROV["Provider 本地 / 远程沙箱"]
        CONS["Consumer 模型可见工具"]
    end

    EVT["事件分发：emit · waterfall · parallel · serial"]

    CFG --> RT
    ALOOP -->|读写事件| SESS
    PROV -. 替换 .-> CONS
    DEF -. 约束 .-> CONS
    EVT -. 串联插件协作 .-> RT
```

模型、工具、会话、沙箱、存储、循环、调度、界面全是树上的节点，通过 Cordis 的服务与事件协作，不走网络、同进程。"改装"不是打补丁，而是在旁边再挂一个插件——挂上去生效，摘下来恢复。

### 2.3 架构维度速查表

| **架构维度** | **Pi Agent** | **DSH** |
| --- | --- | --- |
| **组织形态** | 分层 monorepo，能力按包切层 | 插件树，所有能力都是 Cordis 插件 |
| **内核职责** | 极薄：循环 + 四工具 + session | Agent Loop 夹在插件图与事件流之间 |
| **扩展机制** | TS Extensions / Skills / Templates / Themes，打包成 Pi Package | 插件 + Seam（定义/提供方/使用方）+ patch |
| **能力替换** | 换 provider 走 pi-ai 统一 API | 换 Seam 的 Provider，整条能力链一起迁移 |
| **会话事实源** | Session Tree（JSONL，Append Only，树结构） | 只追加 session event log，Trajectory 从日志投影 |
| **模型可见历史** | 压缩插入新条目，原始记录永不删除 | Surface 视图指令 `replace`，旧事件不修改只追加 |
| **配置分层** | 全局 `~/.pi` + 项目 `.pi` settings.json | profile → bundle → profile/home/CLI 三层 patch |
| **进程模型** | 单进程，零后端（zero SaaS） | 单进程插件树，非微服务 |
| **改装是否改源码** | 否，写扩展即可 | 否，挂插件 / 写 patch 即可 |

这张表也解释了后面所有差异的来源：Pi 的极简是因为它把不确定性全推给了扩展层；DSH 的开放是因为它把所有能力都定义成了可替换的插件节点。

## 三、轮次与执行步骤定义

| **维度**  | **DSH**                                                         | **Pi**                              |
| ------- | --------------------------------------------------------------- | ----------------------------------- |
| 轮次/步骤模型 | Turn、Step（Step = 1 次模型调用 + 工具调用）                                | Trace、Turn（Turn = 1 次模型调用 + 工具调用）   |
| 轮次控制    | 单个工具可控制 `concludesTurn: true`；goal 模式下改为 `goal_complete` 触发模型总结 | 单步骤里所有工具都返回结束 `terminate: true` 才终止 |
| 自动结束条件  | ReAct 模式：无工具调用时自然结束                                             | ReAct 模式：无工具调用时自然结束                 |

在 Pi 中，Agent 的心跳是两个 while 循环嵌套的结构：

```
┌──────────────────────────────────────────┐
│  外层循环：等待用户下一条消息              │
│  ┌────────────────────────────────────┐  │
│  │  内层循环：模型 ↔ 工具              │  │
│  │  ┌──────┐   ┌──────┐   ┌───────┐  │  │
│  │  │ 模型  │→│ 工具  │→│ 结果回注│  │  │
│  │  │ 推理  │  │ 执行  │  │      │  │  │
│  │  └──────┘   └──────┘   └───────┘  │  │
│  │         ← 循环直到无工具调用 →      │  │
│  └────────────────────────────────────┘  │
│         ← steering / followUp 通道 →      │
└──────────────────────────────────────────┘
```

Pi 的执行引擎源码中，内层循环和外层循环的边界用寥寥几行就划得很清楚：

```typescript
// pi agent-loop.ts#L294-L308（示意）
while (hasMoreToolCalls || pendingMessages.length > 0) {
  // 运行一轮并执行工具
  pendingMessages = (await config.getSteeringMessages?.()) || [];
  // ...
}
// 内层循环结束，检查跟进消息
const followUp = (await config.getFollowUpMessages?.()) || [];
if (followUp.length > 0) {
  pendingMessages = followUp;
  continue;
}
```

DSH 的 Turn/Step 模型则构建在 Cordis 插件运行时之上，Agent loop 从插件图取得模型、工具、提示词和会话服务，再把执行过程写回追加式事件流。DSH 要求"模型看见的内容必须已经记进日志"，Trajectory 直接从 session event log 投影出来。

## 四、AgentLoop 干预机制

这是两者差异最显著的维度之一。

**DSH 提供五种干预方式**，覆盖从"最外层"到"最内层"的完整光谱：

| **干预方式**                 | **使用场景**             | **实现机制**             |
| ------------------------ | -------------------- | -------------------- |
| `agent.followup()`       | 需要开启新对话              | 在当前 Turn 结束后追加新 Turn |
| `agent.steer()`          | Agent 运行时补充或修正指令     | 保证上下文完整地插入消息         |
| `agent/pre-step` 钩子      | 在 Step 执行的"最后一刻"修改输入 | 请求层拦截                |
| `agent/turn-stopping` 事件 | Turn 即将结束时强制继续       | 监听事件 + 调用 steer()    |
| `dsh-inject` 插件          | 透明修改发给模型的内容而不污染历史    | 请求层注入                |

DSH 的事件分发支持四种模式：

```
┌─────────────────────────────────────────────────┐
│              DSH 事件分发四模式                    │
├───────────┬──────────────────────────────────────┤
│  emit     │ 简单广播，无返回值                     │
│  waterfall│ 中间件管道：(...args, next) => ...    │
│           │ 调用 next() 执行下游，不调用则短路      │
│  parallel │ 同时分发所有监听器，await 全部完成      │
│  serial   │ 按注册顺序依次执行，链式传递返回值       │
└───────────┴──────────────────────────────────────┘
```

其中 waterfall 是"最重要的模式"，语义是中间件管道：监听器接收 `(...args, next)`，调用 `next()` 会执行下游监听器，下游的返回值通过 `next()` 返回当前层，当前层可以包装后继续向外返回；不调用 `next()` 就会短路。

**Pi 则只有两条通道 + 一个中止**，设计上刻意保持极简：

```
                     ┌─────────────────────────┐
  用户输入 ──────────→│  区分消息类型            │
                     └────┬──────────┬─────────┘
                          │          │
                    steering    followUp
                          │          │
                          ▼          ▼
              ┌───────────────┐  ┌───────────────┐
              │ 内层循环中    │  │ 外层循环结尾  │
              │ 即时生效      │  │ 排队等待      │
              └───────────────┘  └───────────────┘
                          │          │
                          ▼          ▼
              ┌─────────────────────────────────┐
              │         模型下一次推理            │
              └─────────────────────────────────┘

  中止（abort）：排队未发消息回到输入框，不丢失
```

* **steering**：`runLoop` 开始前 + 内层循环每圈结尾（每步骤结尾），紧急插入消息，立即介入改变下一次大模型调用的方向
* **followUp**：内层循环全部结束后（轮次的结尾），"排队等叫号"
* **abort**：用户按停止，排队未发出的消息回到输入框还给你

Pi 还定义了 5 种扩展决策点（`tool_call`、`input`、`before_agent_start`、`context`、`tool_result`），返回 `block: true` 则阻断程序。

## 五、工具设计模式

### DSH：定义与实现分离，Seam 架构

DSH 的内置 Tool 通常是"Seam 的消费者（Consumer）"，而 Seam 是一个更底层的、可替换能力的架构抽象。在 DSH 中，一条可替换能力通常有三个角色：

```
┌──────────────────────────────────────────────┐
│              DSH Seam 三角色模型              │
├──────────────────────────────────────────────┤
│  Service Definition  → 定义接口和公共语义      │
│  Service Provider    → 提供本地/远程/沙箱实现  │
│  Consumer            → 通过 Context 使用能力   │
│                        （通常是模型可见工具）   │
└──────────────────────────────────────────────┘
```

以文件系统为例，通过 `ctx.effect()`、`ctx.provide()`、`ctx.on()` 登记 disposer，Cordis 在 Fiber 卸载时执行它们。工具注册通过 `ctx.tools.register` 完成。

YAML 声明期望拓扑，Context、Fiber 与 effect 负责让拓扑在运行时成立并安全退出：

```yaml
agent.cordis.yml
- id: filesystem
  name: cordis:group
  group: true
  isolate:
    fs: true
  config:
    - id: editor
      name: '@deepseek-ai/dsh-tool-str-replace-editor'
      inject: [tools, fs]
      config:
        maxOutputChars: 16000
    - id: fs-provider
      name: '@deepseek-ai/dsh-fs-local'
      config:
        cwd: !!js process.env.DSH_CWD ?? process.cwd()
```

`inject: [tools, fs]` 让 editor 在 tools 和 fs 都可解析之前保持等待，因此 YAML 行顺序不承担启动顺序；Provider 出现后，Cordis 才激活它。

### Pi：三层递进，Operations 实现

Pi 通过 `pi.registerTool` 注册工具，设计上注重层次分工：

```
┌──────────────────────────────────────────────┐
│              Pi 工具三层递进模型              │
├──────────────┬───────────────────────────────┤
│  Tool        │  "我能描述自己"                │
│  AgentTool   │  "我能被执行"                  │
│  ToolDefinition │ "我能被展示和扩展"         │
└──────────────┴───────────────────────────────┘
```

Pi 的内置工具只有四个：`Read`、`Write`、`Edit`、`Bash`，工具定义极简。grep、find、ls 等只读工具虽然也内置，但默认不塞进去，需要时自行开启。

Pi 对工具错误处理有一套鲜明的哲学：**错误信息是给模型的反馈，不是给框架的终止信号**，这使得 Agent 具备自我纠错能力。所有工具错误都被降级成一条工具结果消息回注给模型。这有两层理由：一是协议层要求模型每次发出的工具调用都必须在下一轮有对应结果，缺一条整个请求就会被拒绝；二是产品层——错误信息是模型自我修正最重要的输入，丢了它模型就只能在原地打转。

## 六、LLM 调用前的上下文组织

### DSH：PromptSection 有序拼接

DSH 的上下文组织以 `PromptSection` 的有序拼接为稳定骨架，以 `PromptContext` 承载动态事实，以按需求值的 `ToolSchema` 界定行动空间，以从日志派生的历史提供连续性。在此之上，用 Inline & Spill 策略将有限的窗口当作 Cache 来管理，并通过链式召回实现按需的多跳上下文展开。每个被召回的对象，其返回结果中都会**内联下一跳关联对象的摘要与 ID**。

System Prompt 由 persona、工具说明和插件注册的 prompt sections 拼起来。发请求前，`request/header` 会记下 system、model、temperature、max tokens 与 tools，`request/context` 记下 provider 和 context window。

### Pi：三类消息 + 两步转换

Pi 输出给 LLM 的只有 `user`、`assistant`、`toolResult` 三类消息，处理流程如下：

```
┌─────────────────────────────────────────────────┐
│            Pi 上下文组织流水线                    │
├─────────────────────────────────────────────────┤
│                                                 │
│  原始消息流                                      │
│      │                                          │
│      ▼  Step 1: transformContext                │
│  ┌───────────────────────────────┐              │
│  │ 同类型消息处理：裁剪、注入、压缩  │              │
│  └───────────────────────────────┘              │
│      │                                          │
│      ▼  Step 2: convertToLLM                    │
│  ┌───────────────────────────────┐              │
│  │ 把其它类型转成 user 类型消息     │              │
│  └───────────────────────────────┘              │
│      │                                          │
│      ▼                                          │
│  发给 LLM 的三类消息                             │
│                                                 │
└─────────────────────────────────────────────────┘
```

Pi 的系统提示是分层的，顺序固定：基础指令 → 工具清单 → 行为规则 → 上下文文件（AGENTS.md / CLAUDE.md）→ 技能目录 → 项目上下文 → 扩展注入。其中第 5 层的技能目录**只挂索引不加载正文**，一个技能可能有几千字的操作手册，但 Pi 在系统提示里只写它的名字和一句话描述，模型判断"这个任务需要那个技能"时才会去把正文读进来——这叫**渐进披露**。第 7 层的扩展注入可以覆盖同名段落，也就是说"系统提示长什么样"本身是可编程的。

Pi 的设计体现了"**内富外严**"原则：`AgentMessage` → `Message`（user、assistant、toolResult），每一层只加自己这个层级需要的能力，不越界。

## 七、上下文压缩机制

### DSH：以只追加日志为事实源的精密事务

DSH 的压缩逻辑是一套以只追加日志为事实源、以 Surface 为可变视图、以事务性事件为守护的精密机制，通过 `CompactionEngine` Seam 实现：

```
┌──────────────────────────────────────────────────────────┐
│              DSH Compaction 事务流程                      │
├──────────────────────────────────────────────────────────┤
│                                                          │
│  1. compaction/start    → 追加事件充当锁                  │
│         │                                                │
│         ▼                                                │
│  2. 选择压缩范围         → retainRatio 默认 0.16          │
│         │                                                │
│         ▼                                                │
│  3. llm.stream() 生成摘要                                 │
│         │                                                │
│         ▼                                                │
│  4. compaction/summary  → 记录摘要 + shadowedRange       │
│         │                                                │
│         ▼                                                │
│  5. Surface 替换（核心）  → 追加 user/message 事件         │
│     SurfaceOp: {op:'replace', startSeq, endSeq}          │
│         │                                                │
│         ▼                                                │
│  6. compaction/end      → 释放锁，事务完成                │
│                                                          │
└──────────────────────────────────────────────────────────┘
```

第 5 步是**唯一改变模型可见历史的步骤**：它并非修改旧事件，而是追加一条全新的 `user/message` 事件，携带一个关键的视图指令 `SurfaceOp: {op: 'replace', startSeq: <startNumber>, endSeq: <endNumber>}`。

### Pi：轮次结束后触发 + 切点算法

Pi 的历史对话压缩流程相对简洁：

```
┌──────────────────────────────────────────────────────┐
│              Pi Compaction 流程                       │
├──────────────────────────────────────────────────────┤
│                                                      │
│  轮次结束                                             │
│      │                                               │
│      ▼  prepareNextTurn 判断是否需压缩                 │
│  ┌─────────────────────────────────┐                 │
│  │ 是 → 选择切点                     │                 │
│  │     firstKeptEntryId             │                 │
│  │     切点算法：非 tool 消息节点     │                 │
│  │     user 节点优先 + 新鲜度变量      │                 │
│  └─────────────────────────────────┘                 │
│      │                                               │
│      ▼  LLM 生成结构化摘要 CompactionEntry             │
│  ┌─────────────────────────────────┐                 │
│  │ 写入 Session Tree                │                 │
│  │ 改动过的文件也会放到 Summary 里    │                 │
│  └─────────────────────────────────┘                 │
│      │                                               │
│      ▼  下个轮次调用 LLM 前重新组装 Context            │
│                                                      │
└──────────────────────────────────────────────────────┘
```

Pi 的关键区别在于：**压缩只插入一条新条目，原始记录一直在会话文件里，从不删除**。Session Tree 的结构是 Append Only + parentId 子找父：对话是一棵树，每条消息是一个节点，回退/分支不删数据，只是移动指针。

## 八、设计哲学对比

### Pi：极简内核，分层包装式扩展

Pi 的设计哲学可以归纳为四条：

1. **分层设计**，每一层只加自己这个层级需要的能力，不越界。`pi-ai` 管模型 → `pi-agent-core` 管循环 → `pi-coding-agent` 管业务。
2. **工具错误处理哲学**：错误信息是给模型的反馈，不是给框架的终止信号，使 Agent 具备自我纠错能力。
3. **Session Tree（Append Only）**：对话是一棵树，回退/分支不删数据，只是移动指针。
4. **极简内核，分层包装式扩展**：&#x20;
   * 只需写一个 `PLAN.md` 文件就可以开启 Plan 模式
   * 通过 `TODO.md` 文件解决 TODO 管理

Pi 的"主动不做"清单同样清晰：不内置 MCP、不做 Plan 模式、不做待办清单、不做后台 bash、不做子 Agent、不做权限弹窗。Mario 的态度是：需要就先单独开一个会话把上下文收集完，产出 artifact，再带着干净上下文开工。

### DSH：Cordis 为核心，一切能力皆插件

DSH 的设计哲学围绕 Cordis 展开：

1. Cordis 同时处理五个通常彼此分离的问题：插件能看到哪些能力、必需能力未出现时是否启动、同名 service 能否在不同作用域解析到不同实现、插件退出时由谁清理、静态配置怎样变成运行时插件树。
2. DSH 可以理解为两套同时运行的系统：**Cordis 维护运行时插件图**（系统现在由什么组成），**Session 维护追加式事件流**（系统刚才做过什么）。Agent loop 位于两者之间。
3. 三种配置概念分层：Bundle（分发一组 Cordis 配置和插件代码）、Profile（决定进程堆叠哪些 Bundle）、Patch（替换或插入配置行）。

## 九、应用场景总结

| **场景维度** | **Pi Agent**                                                     | **DSH**                                         |
| -------- | ---------------------------------------------------------------- | ----------------------------------------------- |
| **适用人群** | 追求确定性的极客、独立开发者、需要深度定制工作流的团队                                      | 需要频繁替换执行策略的开发者、希望从底层重组 Agent 的团队                |
| **核心优势** | 上下文纪律极佳，每 turn 发送 context 约为别人的三分之一；接国产模型收益最大，稳定前缀 + 极简默认 prompt | 开放程度最高，可拆解可重组，适合企业将 Codex/Claude Code 类产品从零搭起   |
| **典型用法** | 终端交互 TUI、`-p` 打印/JSON、RPC、SDK 嵌入                                 | Web、Headless、Python SDK、ACP、JSON-RPC            |
| **成本表现** | 配 DeepSeek-V4-Flash 时，每成功任务成本 \$0.028，是所有 harness 中最低的           | 社区反馈速度慢、Token 消耗高，但执行日志和沙箱设计获肯定                 |
| **生态扩展** | 扩展生态丰富，pi-agent-extensions、pi-agents-team、跨会话记忆插件等               | 约 300 名测试者在两周内完成 200 多个插件，正式发布两天后精选列表收录 270 个插件 |
| **成熟度**  | 已跑进 Terminal Bench 2.0 前五，被 OpenClaw 作为核心框架使用                    | 仍处于 Developer Preview，会有破坏兼容性的修改                |

Pi 的核心价值在于**确定性**：确定的工具、确定的提示词、确定的行为，改了什么自己知道。它适合需要可预测性、愿意自己动手扩展的开发者。

DSH 的核心价值在于**可重组性**：它把模型、工具、会话、存储、沙箱和 Agent Loop 都定义为独立插件，适合需要频繁替换执行策略、希望从底层重新组合运行时的开发者。但正如一名大模型开发者所提醒的，"除了交互流程优化，其他方向碰都不要碰 Harness"，因为模型仍在快速变化，不同模型需要的执行策略也不相同。

两者的关系并非替代，而是互补：Pi 证明了极简内核路线的工程可行性，DSH 则把可插拔架构推向了更极致的开放深度。正如 Pi 主要开发者 Armin Ronacher 所说，DSH 并不完美，但这是他第一次看到这个领域的新项目后，产生了重新审视 Pi 部分设计选择的想法。
