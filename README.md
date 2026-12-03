# 张林 · 在线简历与博客

面向 HR / BOSS 的个人在线简历站点，采用包豪斯视觉风格；附带一个由 Markdown 构建的静态技术博客，构建后仅部署 HTML。

## 线上地址

- 简历首页：https://37n2y81684niivg8xio.traesite.cn/
- 技术博客：https://37n2y81684niivg8xio.traesite.cn/blog/ （执行 `npm run build` 并部署 `dist/` 后可用）
- RSS：https://37n2y81684niivg8xio.traesite.cn/feed.xml

站点通过 Trae 部署插件（StaticWeb）发布。

## 技术栈

- 简历：单文件 `index.html`，内联 CSS / JS / Canvas，无运行时依赖
- 博客：Node.js 构建脚本，Markdown → 纯静态 HTML
- 构建期依赖：`markdown-it`、`markdown-it-anchor`、`gray-matter`、`shiki`
- 产出：纯静态文件，零运行时 JS

## 目录结构

```
index.html              # 简历首页
blogs/                  # 博客 Markdown 内容源
blog.config.mjs         # 站点域名、博客元信息
assets/blog.css         # 博客样式（复用包豪斯色板）
scripts/build-blog.mjs  # 博客构建脚本
docs/init.md            # 项目决策与实现记录
dist/                   # 构建产物（部署此目录）
```

## 本地开发

```bash
npm install
npm run dev    # http://localhost:4173/blog/ ，修改 Markdown 后自动重建
```

## 构建与部署

```bash
npm run build  # 生成 dist/：首页 + /blog/ + sitemap.xml + robots.txt + feed.xml
```

将 `dist/` 通过 Trae 部署插件上传即可；无需服务端与数据库。

## 写一篇博客

在 `blogs/` 下新建 `.md` 文件，并补充 front matter：

```yaml
---
title: 文章标题
description: 用于 SEO 摘要，建议 160 字以内
date: 2026-12-03
updated: 2026-12-05        # 可选
tags: [前端, 工程化]
slug: my-post              # 可选，默认取文件名
draft: false               # 可选，true 时不参与构建
repo: https://github.com/<owner>/<repo>/blob/master/docs/blog  # 可选，仓库内文章目录
---
```

约定：

- 仓库内链接写 `$repo../../path/to/file`，构建时替换 `repo` 值并解析 `..`
- 本地图片放 `blogs/assets/`，正文用 `assets/xxx.png` 引用
- 构建自动生成每页 canonical、OG / Twitter Card、JSON-LD（`BlogPosting` / `BreadcrumbList`）、目录锚点、阅读时长与代码高亮

## SEO

- `sitemap.xml`、`robots.txt`、`feed.xml` 均由构建生成
- 站点域名统一在 `blog.config.mjs` 的 `siteUrl` 配置，换域名只改这一处
- 修改文案或文章后重新执行 `npm run build` 并部署
