# 张林 · 在线简历网站（init）

## 1. 项目目标

为张林（9 年前端 / AI 全栈方向）创建一份面向 HR 与 BOSS 的在线个人简历网站，并通过 Trae 部署插件发布为公开可访问的链接。

- 访问地址：https://37n2y81684niivg8xio.traesite.cn
- 访问权限：所有人可见
- 源码入口：[index.html](../index.html)
- 站点形态：纯静态单文件 HTML（内联 CSS / JS / Canvas），无构建步骤、无外部资源依赖

## 2. 需求拆解

### 2.1 整体风格与形式

| 项 | 决策 |
| --- | --- |
| 视觉风格 | 包豪斯（Bauhaus）：红 / 黄 / 蓝三原色、厚黑边框、硬阴影、几何构成、网格纸底 |
| 基调 | 有活力、带科技感，信息密度高但不拥挤 |
| 页面结构 | 单页滚动 + 顶部固定导航（4 个模块高亮切换），非 Tab / 多页面方案 |
| 响应式 | 桌面完整展示；≤760px 时时间轴切换为纵向，能力图支持横向滑动，卡片改单列 |
| 动效 | 滚动进度条、跑马灯、模块进场、卡片悬停、几何浮动；遵循 `prefers-reduced-motion` |

### 2.2 四个内容模块

1. **个人资料与职业生涯**
   - 横向曲线时间轴，覆盖出生、大学、各段公司经历
   - 时间轴节点上插入卡片，介绍公司、岗位、主要工作内容与成绩
   - 桌面端支持拖拽 / 按钮横向浏览，移动端自动纵向排列

2. **个人优势与能力**
   - 使用 Canvas 手绘风格绘制经典 B/S 前后端分离 + 微服务架构图
   - 每层标注对应能力，下方补充能力卡片

3. **项目作品集**
   - GitHub 优先展示，再按时间由近及远展示项目卡片
   - 卡片包含时间、角色、简介、亮点、技术栈

4. **职业规划**
   - 分阶段的多组「目标 — 行动 — 结果」
   - 以 3 列展示最近三个目标；真实内容后续补充，当前为明确标记的占位草案

## 3. 内容实现

### 3.1 个人信息（来自上传简历 PDF）

- 姓名：张林（ZHANG LIN），1995.07，四川自贡
- 学历：西南大学 · 软件工程 · 本科（2013.09—2017.06）
- 经历：天睿信科（实习）→ 上海艾融软件 → 职优你 → 群核科技（上海）→ 青云科技 → 群核科技（成都）
- 联系方式：18883340690 / 714080803@qq.com
- GitHub：https://github.com/zhanglin-doudou
- 核心数据：9 年前端经验、2 年全栈项目经验、核心场景性能提升 70%+、2025 年前端线上故障 -40%、10+ 主导/核心项目

### 3.2 时间轴节点（8 个）

| 时间 | 节点 | 角色 | 关键内容 |
| --- | --- | --- | --- |
| 1995.07 | 四川 · 自贡 | 起点 | 出生 |
| 2013.09—2017.06 | 西南大学 | 软件工程本科（红底「本科 · 全日制」高亮徽章） | 国家励志奖学金 / 校级三等奖学金 / 优秀毕业生 |
| 2016.08—2017.01 | 天睿信科 · 上海 | 大数据前端（实习） | 可视化页面开发、完善可视化框架 |
| 2017.02—2018.02 | 上海艾融软件 | 前端工程师 | Java 管培、Ionic Hybrid 组长、公司级模板 |
| 2018.03—2019.04 | 职优你 · 上海 | 前端工程师 | 小程序模板、Next.js 规范、前端 Leader |
| 2019.04—2021.04 | 群核科技 · 上海 | 资深前端 | 施工图 3.0 从 0 搭建、项目一等奖、绩效两次 A |
| 2021.07—2023.02 | 青云科技 | 资深前端 | 云原生数据库平台 DMP 前端、KubeSphere Console 集成 |
| 2023.02—2026.01 | 群核科技 · 成都 | 资深前端 / 前端 TO | 施工图前端 TO、SRE Agent、稳定性盘点、故障 -40% |

### 3.3 Canvas 架构图的 8 层

1. 接入层：浏览器 / H5 / 微信小程序 / Electron
2. 网关层：CDN / Nginx / API Gateway / 鉴权
3. 前端应用层：Next.js SSR / 微前端 / 状态管理 / 设计系统
4. BFF 层：Node.js / Koa / SSR / 接口聚合
5. 微服务层：用户 / 内容 / 订单 / 通知（SpringBoot、FastAPI）
6. 数据层：PostgreSQL / MySQL / Redis / MongoDB / MQ
7. 云原生 + 可观测：Docker / K8s / APM / 全链路监控
8. AI 横切能力：LLM / RAG / MCP / Dify / Agent

每层右侧标注对应能力，如“性能优化 70%+”“故障 -40%”“智能体工程 / VibeCoding / AIOps”。

### 3.4 项目作品集（由近及远，共 9 个）

1. 股票交易复盘 Agent（2026.11.23—至今，个人项目 · 全栈）
2. SRE Agent（2025.07—2025.12，前端负责人）
3. 酷家乐 2D 设计 · 图纸模块（2024.08—2025.01，模块负责人）
4. 云原生数据库管理平台 DMP（2022.10—2023.02，前端负责人）
5. 酷家乐施工图 3.0（2019.04—2021.04，前端负责人）
6. Uni 微职场 H5（2018.11—2019.02，前端 Leader）
7. Uni 校招管家小程序（2018.07—2018.09，前端 Leader）
8. 约课 2.0（2018.04—2018.06，核心开发）
9. Ionic 考勤 App（2017.09—2017.11，小组组长）

GitHub 卡片置于最前，链接 https://github.com/zhanglin-doudou。

可访问外链：

- 股票交易复盘 Agent：https://www.xingst.site
- 酷家乐 2D 设计 · 图纸模块：https://www.kujiale.com/activities/ModelDrawingView
- Uni 微职场 H5：https://www.unicareer.com/academy/

其余项目在卡片底部标注「暂无链接」。

股票交易复盘 Agent 为旗舰项目（作品集首张宽幅卡片），展示 6 大核心功能（对账单导入、FIFO 回合洞察、净值/资产/18 指标、五因子归因、板块与看板、智能助手）与技术栈（整体形态 / 后端 / 前端 / 工程质量），标注上线时间 2026.11.23、持续迭代中。

### 3.5 职业规划（3 列）

| 阶段 | 定位 | 目标 |
| --- | --- | --- |
| 0—1 年 | AI Native 全栈开发工程师 | 端到端全栈交付，打磨股票交易复盘 Agent，形成可复用全栈模板 |
| 1—3 年 | AI 应用架构师 | 独立负责 AI 应用端到端架构，主导跨团队 AI 平台 |
| 3—5 年 | AI 工程化专家 / 技术负责人 | 形成 AI + 云原生 + 前端方法论，带约 10 人团队 |

每列均按「目标 / 行动 / 结果」三块组织，并标注“进行中 / 规划中 / 长期”；页面底部声明内容为占位草案，待补真实数据。

## 4. 技术实现

### 4.1 文件与依赖

- 主页面：[index.html](../index.html)，约 1500 行，内联全部样式与脚本
- SEO 资产：[robots.txt](../robots.txt)、[sitemap.xml](../sitemap.xml)、[og.png](../og.png)（1200×630 分享图）
- 无框架、无打包、无外部字体/图片/接口
- 图标使用内联 SVG Data URI，视觉元素全部由 CSS 几何图形和 Canvas 绘制
- 仅依赖浏览器原生能力：CSS Grid/Flex、IntersectionObserver、Canvas 2D、Pointer Events
- 博客页面由 [scripts/build-blog.mjs](../scripts/build-blog.mjs) 在构建期生成，线上仍为纯静态 HTML，详见第 8 节

### 4.2 时间轴

- 数据驱动：`timelineData` 数组统一维护节点与卡片内容
- 桌面：按节点数计算轨道宽度，用 SVG `path` 生成平滑波浪曲线；卡片按奇偶上下交错，连接线 + 节点定位到曲线上
- 移动：同一数据渲染为纵向列表，隐藏横向曲线
- 交互：拖拽滚动、左右按钮翻页、按钮禁用态、键盘可聚焦
- 曲线使用 `stroke-dasharray` 实现一次性绘制动画

### 4.3 Canvas 手绘架构图

- 固定内部坐标系 1160×880，按 `devicePixelRatio` 缩放，CSS 自适应宽度
- 手绘质感：自实现抖动线段、粗糙矩形、粗糙圆形与双层描边，使用固定种子随机数保证画面稳定
- 绘制顺序：点阵纸底 → 标题 → 8 层卡片 → 层间箭头 → 注释 → 图号
- 为保证任何截图 / 无动画环境下都能完整显示，架构图在脚本执行时一次性绘制（不再依赖滚动触发逐层动画）
- 移动端容器 `min-width: 880px`，支持横向滑动查看

### 4.4 视觉与交互

- 色彩变量：`--paper #F2EEE3`、`--ink #12110F`、`--red #E8402A`、`--blue #1B3BFF`、`--yellow #FFC400`
- 硬阴影统一为 `8px 8px 0`，卡片/按钮悬停位移
- 首屏：超大姓名、几何构成、艺术名片、4 项关键数据、技术栈跑马灯
- 导航：滚动监听高亮当前模块，顶部红色滚动进度条
- 动效降级：`prefers-reduced-motion` 下关闭动画与过渡

### 4.5 SEO

- Title：`张林在线简历｜AI 全栈工程师 · AI Native`
- Description：突出「张林在线简历」「AI 全栈」「AI Native」与 9 年经验
- Keywords：张林、张林在线简历、张林AI全栈、张林AI Native、Harness Engineer、AI全栈工程师、前端架构师等
- Open Graph / Twitter Card：`og:type=profile`、1200×630 `og.png`、中文 locale
- 结构化数据：JSON-LD `WebSite` + `ProfilePage` + `Person`（含 GitHub、学历、技能等）
- 其他：canonical、`robots=index,follow,max-image-preview:large`、`robots.txt`、`sitemap.xml`
- 页面内 SEO：H1 补充完整姓名与定位文本、Hero 与页脚自然融入 AI Native 文案

## 5. 质量检查

- 桌面 1440px 与窄屏（500px）分别检查四个模块
- 确认：时间轴曲线/节点/卡片完整；Canvas 8 层与文字完整无溢出；项目网格 9 张卡片正常；规划三列可读；无 JS 控制台报错
- 修复项：Canvas 右侧能力文字改为右对齐并留 16px 内边距；移除与层号重叠的 CLIENT/SERVER 箭头；补充窄屏长链接换行

## 6. 部署

- 平台：Trae deployment 插件（StaticWeb）
- Site：张林 · 在线简历（`37n2y81684niivg8xio`）
- Site 描述：源码目录 `/Users/bean/Documents/AI/online-resume`，入口 `index.html`
- 部署记录：
  - `dep_6b0e9c3697f87ec13b1bb728`（V1，首发版本，成功）
  - `dep_6b0edd28601716d567a4d1f3`（V2，SEO 优化版本，成功）
  - `dep_6b0ee1be5ff5500fa8332bd4`（V3，项目外链版本，成功）
  - `dep_6b0ee2956d2ec2f56cdbe288`（V4，股票交易复盘 Agent 旗舰卡片，成功）
  - `dep_6b0ee57442c28d993da01c40`（V5，全栈经验 / 规划 / 链接按钮优化，成功）
  - `dep_6b0eeeece8babe3776891f97`（V6，本科高亮 / Harness Engineer / 进行中标签，成功）
  - `dep_6b0eefc1be95ec5577bb912f`（V7，规划标签样式区分修正，成功）
  - `dep_6b0fa9516eff700cfd882d73`（V8，旗舰项目 points 渲染，成功）
  - `dep_6b1169dce23ab925103aff87`（V9，dist 静态构建部署，含博客，成功）
  - `dep_6b13bad89e636c85f4d98284`（V10，表格横向滚动 + 微信分享 meta，成功）
  - `dep_6b13bbef7274959e8591f984`（V11，博客目录双引号二次转义修复，成功）
- 访问策略：公开（所有人可见）
- 产物：运行 `npm run build` 生成 `dist/`（首页 + `blog/` + `sitemap.xml` + `robots.txt` + `feed.xml`），再上传 `dist/`

## 7. 后续维护

- 修改文案 / 项目 / 时间轴：直接编辑 [index.html](../index.html) 中的 `timelineData`、`projects` 数组或对应静态区块
- 修改职业规划：编辑 `#plan` 下三张 `.plan-card`，并同步更新页面底部“占位草案”说明
- 更新后重新部署即可，Site 可复用，无需重新创建
- 若更换访问域名：需同步修改 `index.html` 的 canonical、`og:url`、`og:image`、`twitter:image`、JSON-LD URL，以及 `robots.txt` 与 `sitemap.xml` 中的绝对地址
- 待办：补充职业规划的真实目标、行动与结果数据

## 8. 技术博客

- 内容源：`blogs/*.md`，front matter 支持 `title` / `description` / `date` / `updated` / `tags` / `slug` / `draft` / `cover` / `repo`
- 构建命令：`npm install` → `npm run build`，产物输出到 `dist/`（首页 + `/blog/` + `sitemap.xml` + `robots.txt` + `feed.xml`）
- 本地预览：`npm run dev`，访问 `http://localhost:4173/blog/`，保存 Markdown 后自动重建
- 自动 SEO：每页 canonical、OG / Twitter Card、`BlogPosting` + `BreadcrumbList` 结构化数据；列表页 `Blog` 结构化数据；sitemap 与 RSS 自动生成；构建期代码高亮、标题锚点、目录与阅读时长
- 链接与图片：`repo` 填当前文章在仓库中的目录地址（如 `.../blob/main/docs/blog`）；正文里用 `$repo/../../path` 表示仓库路径，构建时把 `$repo/` 替换成该地址并解析 `..`；普通相对路径保持原样，本地图片放 `blogs/assets/`，正文用 `assets/...` 引用
- 部署：先 `npm run build`，再上传 `dist/`
- 域名切换：只需修改 [blog.config.mjs](../blog.config.mjs) 的 `siteUrl`，canonical / OG / sitemap / RSS 会同步更新
