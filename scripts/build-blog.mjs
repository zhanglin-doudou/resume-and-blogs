#!/usr/bin/env node
/**
 * 博客构建脚本
 * Markdown → 静态 HTML（文章页 / 列表页 / sitemap / robots / RSS）
 * 用法：
 *   npm run build   # 构建到 dist/
 *   npm run dev     # 监听源文件并本地预览 http://localhost:4173/blog/
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';
import MarkdownIt from 'markdown-it';
import anchor from 'markdown-it-anchor';
import { createHighlighter } from 'shiki';
import config from '../blog.config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const contentDir = path.join(root, config.contentDir);
const outDir = path.join(root, config.outputDir);
const SITE = config.siteUrl.replace(/\/$/, '');
const BLOG_BASE = `${SITE}${config.blog.path}`;
const args = new Set(process.argv.slice(2));
const warnings = [];

const LANGS = [
  'bash', 'shell', 'json', 'yaml', 'python', 'javascript', 'typescript',
  'tsx', 'jsx', 'sql', 'html', 'css', 'diff', 'ini', 'dockerfile', 'toml', 'markdown',
];

/* ---------------- 通用工具 ---------------- */
const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));

const escapeXml = (value) =>
  String(value).replace(/[<>&'"]/g, (ch) => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;',
  }[ch]));

const jsonLd = (data) =>
  `<script type="application/ld+json">\n${JSON.stringify(data, null, 2).replace(/</g, '\\u003c')}\n</script>`;

const absoluteUrl = (url) => {
  if (/^https?:\/\//i.test(url)) return url;
  return `${SITE}${url.startsWith('/') ? '' : '/'}${url}`;
};

/**
 * $repo/ 表示当前文章在仓库中的目录地址（front matter repo）。
 * 例如 repo = .../blob/main/docs/blog，则 $repo/../../AGENTS.md
 * 先替换为 .../blob/main/docs/blog/../../AGENTS.md，再由 URL 解析归一化为 .../blob/main/AGENTS.md。
 * 普通相对路径不参与改写，保持站点内相对解析。
 */
function resolveRepoUrl(value, post) {
  if (!value.includes('$repo/')) return null;
  if (!post?.repo) {
    warnings.push(`${post?.file || 'unknown'}：使用了 $repo/ 但未配置 repo`);
    return null;
  }
  const replaced = value.replace(/\$repo\//g, `${post.repo.replace(/\/+$/, '')}/`);
  try {
    return new URL(replaced).toString();
  } catch {
    warnings.push(`${post?.file || 'unknown'}：$repo/ 路径无法解析：${value}`);
    return null;
  }
}

const slugify = (value) =>
  String(value)
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/&[a-z]+;/gi, '')
    .replace(/[^\p{Letter}\p{Number}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '') || 'section';

const toDate = (value) => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const isoDay = (date) => date.toISOString().slice(0, 10);
const displayDay = (date) => isoDay(date).replace(/-/g, '.');
const rfcDate = (date) => date.toUTCString();

const plainText = (markdown) =>
  markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^#{1,6}\s+/gm, ' ')
    .replace(/[*_>#|~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const makeExcerpt = (markdown) => {
  const text = plainText(markdown);
  return text.length > 150 ? `${text.slice(0, 150).trim()}…` : text;
};

const readingMinutes = (markdown) => {
  const text = plainText(markdown);
  const cjk = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  const words = (text.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[A-Za-z0-9_]+/g) || []).length;
  return Math.max(1, Math.round(cjk / 400 + words / 220));
};

const extractToc = (html) => {
  const toc = [];
  const re = /<h([23])\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/h\1>/g;
  let match;
  while ((match = re.exec(html))) {
    toc.push({
      level: Number(match[1]),
      id: match[2],
      // 标题 HTML 已由 markdown-it 转义，去掉内联标签后直接复用，避免二次转义出现 &amp;quot;
      text: match[3].replace(/<[^>]+>/g, '').trim(),
    });
  }
  return toc;
};

const copyDir = (from, to) => {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dest);
    else fs.copyFileSync(src, dest);
  }
};

/* ---------------- 内容加载 ---------------- */
function normalizeBody(content) {
  const lines = content.trimStart().split('\n');
  let bodyTitle = null;

  let start = 0;
  while (start < lines.length && lines[start].trim() === '') start += 1;
  if (/^#\s+/.test(lines[start] || '')) {
    bodyTitle = lines[start].replace(/^#\s+/, '').trim();
    lines.splice(start, 1);
  }

  let fence = null;
  let extraH1 = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(```+|~~~+)/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0];
      else if (fenceMatch[1][0] === fence) fence = null;
      continue;
    }
    if (!fence && /^#\s+/.test(line)) {
      lines[i] = line.replace(/^#\s+/, '## ');
      extraH1 += 1;
    }
  }

  return { body: lines.join('\n').trimStart(), bodyTitle, extraH1 };
}

function loadPosts() {
  if (!fs.existsSync(contentDir)) {
    throw new Error(`内容目录不存在：${contentDir}`);
  }
  const errors = [];
  const posts = fs
    .readdirSync(contentDir)
    .filter((file) => file.endsWith('.md'))
    .map((file) => {
      const fullPath = path.join(contentDir, file);
      const source = fs.readFileSync(fullPath, 'utf8');
      const { data, content } = matter(source);
      const base = path.basename(file, '.md');

      const { body, bodyTitle, extraH1 } = normalizeBody(content);
      if (extraH1) {
        warnings.push(`${file}：正文含 ${extraH1} 个额外 H1，已自动降级为 H2`);
      }

      const slug = String(data.slug || base)
        .trim()
        .replace(/\s+/g, '-')
        .replace(/[^\w\u4e00-\u9fa5-]/g, '')
        .toLowerCase();
      const title = String(data.title || bodyTitle || base).trim();
      const date = toDate(data.date || fs.statSync(fullPath).mtime);
      const updated = data.updated ? toDate(data.updated) : date;
      const tags = Array.isArray(data.tags)
        ? data.tags.map(String)
        : data.tags
          ? [String(data.tags)]
          : [];
      const description = String(data.description || makeExcerpt(body)).trim();
      const repo = data.repo ? String(data.repo).replace(/\/+$/, '') : null;

      if (!slug) errors.push(`${file}：无法生成 slug，请补充 front matter 的 slug`);
      if (!title) errors.push(`${file}：缺少 title`);
      if (!date) errors.push(`${file}：date 无法解析`);
      if (!description) warnings.push(`${file}：缺少 description，且无法从正文生成摘要`);
      if (description.length > 160) warnings.push(`${file}：description 超过 160 字，可能被搜索摘要截断`);
      if (!data.date) warnings.push(`${file}：未设置 date，已使用文件修改时间`);

      return {
        file,
        slug,
        title,
        description,
        date: date || new Date(),
        updated: updated || date || new Date(),
        tags,
        draft: Boolean(data.draft),
        cover: data.cover ? absoluteUrl(String(data.cover)) : null,
        repo,
        body,
        url: `${BLOG_BASE}/${slug}.html`,
      };
    });

  const seen = new Set();
  for (const post of posts) {
    if (seen.has(post.slug)) errors.push(`slug 重复：${post.slug}（${post.file}）`);
    seen.add(post.slug);
  }

  if (errors.length) {
    throw new Error(`内容校验失败：\n- ${errors.join('\n- ')}`);
  }
  return posts;
}

/* ---------------- Mermaid：构建期 SVG ---------------- */
const execFileAsync = promisify(execFile);
const mermaidCacheRoot = path.join(root, 'node_modules', '.cache', 'blog-mermaid');
let mermaidRendered = 0;
let mermaidCacheHits = 0;

/**
 * 使用 mmdc 官方 Markdown 转换能力，把 Mermaid 代码块替换为本地 SVG 图片。
 * 缓存以文章、CLI 版本和渲染配置为键；dist 每次重建，缓存只保留中间产物。
 */
async function renderMermaidDiagrams(post) {
  if (!/^\s*(?:```|~~~)mermaid\s*$/m.test(post.body)) return post.body;

  const cliRoot = path.join(root, 'node_modules', '@mermaid-js', 'mermaid-cli');
  const cliPackage = JSON.parse(fs.readFileSync(path.join(cliRoot, 'package.json'), 'utf8'));
  const cacheKey = createHash('sha256')
    .update(JSON.stringify({
      slug: post.slug,
      body: post.body,
      cliVersion: cliPackage.version,
      config: config.mermaid,
    }))
    .digest('hex');
  const cacheDir = path.join(mermaidCacheRoot, cacheKey);
  const outputName = `${post.slug}.md`;
  const outputPath = path.join(cacheDir, outputName);
  const listSvgs = () => fs.existsSync(cacheDir)
    ? fs.readdirSync(cacheDir).filter((file) => file.startsWith(`${post.slug}-`) && file.endsWith('.svg'))
    : [];

  if (!fs.existsSync(outputPath) || listSvgs().length === 0) {
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    const inputPath = path.join(cacheDir, `${post.slug}.source.md`);
    const configPath = path.join(cacheDir, 'mermaid-config.json');
    fs.writeFileSync(inputPath, post.body, 'utf8');
    fs.writeFileSync(configPath, JSON.stringify(config.mermaid, null, 2), 'utf8');

    const executable = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'mmdc.cmd' : 'mmdc');
    try {
      await execFileAsync(executable, [
        '--input', inputPath,
        '--output', outputPath,
        '--artefacts', cacheDir,
        '--configFile', configPath,
        '--backgroundColor', 'transparent',
        '--quiet',
      ], { cwd: cacheDir, maxBuffer: 4 * 1024 * 1024 });
    } catch (error) {
      const detail = String(error.stderr || error.message)
        .replace(/\x1b\[[0-9;]*m/g, '')
        .split('\n').slice(0, 12).join('\n');
      fs.rmSync(cacheDir, { recursive: true, force: true });
      throw new Error(`${post.file}：Mermaid 渲染失败\n${detail}`);
    }
    mermaidRendered += 1;
  } else {
    mermaidCacheHits += 1;
  }

  let transformed = fs.readFileSync(outputPath, 'utf8');
  const svgFiles = listSvgs();
  if (svgFiles.length === 0) throw new Error(`${post.file}：Mermaid 未生成 SVG`);

  const diagramsDir = path.join(outDir, 'blog', 'assets', 'diagrams');
  fs.mkdirSync(diagramsDir, { recursive: true });
  for (const file of svgFiles) {
    const source = path.join(cacheDir, file);
    const svg = fs.readFileSync(source, 'utf8');
    if (/<script\b|\son[a-z]+\s*=/i.test(svg)) {
      throw new Error(`${post.file}：Mermaid SVG 包含可执行内容 ${file}`);
    }
    fs.copyFileSync(source, path.join(diagramsDir, file));
    transformed = transformed.split(`./${file}`).join(`assets/diagrams/${file}`);
  }
  return transformed;
}

/* ---------------- Markdown ---------------- */
function createRenderer(highlighter) {
  const loaded = new Set(highlighter.getLoadedLanguages());
  const md = new MarkdownIt({ html: true, linkify: true, typographer: false });
  md.use(anchor, { slugify, level: [2, 3], permalink: false });

  md.options.highlight = (code, lang) => {
    if (!lang || !loaded.has(lang)) {
      return `<pre class="code-block"><code>${escapeHtml(code)}</code></pre>`;
    }
    try {
      return highlighter.codeToHtml(code, { lang, theme: 'github-dark' });
    } catch {
      return `<pre class="code-block"><code>${escapeHtml(code)}</code></pre>`;
    }
  };

  const defaultLinkOpen =
    md.renderer.rules.link_open ||
    ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));

  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const href = token.attrGet('href') || '';

    const rewritten = resolveRepoUrl(href, env.post);
    if (rewritten) token.attrSet('href', rewritten);

    const resolved = token.attrGet('href') || '';
    if (/^https?:\/\//i.test(resolved) && !resolved.startsWith(SITE)) {
      token.attrSet('target', '_blank');
      token.attrSet('rel', 'noopener noreferrer');
    }
    return defaultLinkOpen(tokens, idx, options, env, self);
  };

  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const src = tokens[idx].attrGet('src') || '';
    tokens[idx].attrSet('alt', self.renderInlineAsText(tokens[idx].children, options, env));
    const rewritten = resolveRepoUrl(src, env.post);
    if (rewritten) {
      tokens[idx].attrSet('src', rewritten);
    } else if (src.startsWith('../')) {
      warnings.push(`${env.post?.file || 'unknown'}：图片路径 ${src} 会解析到 /blog/ 之外，建议改为 assets/...`);
    }
    if (src.startsWith('assets/diagrams/')) {
      tokens[idx].attrSet('class', 'mermaid-diagram');
      tokens[idx].attrSet('loading', 'lazy');
      tokens[idx].attrSet('decoding', 'async');
      const image = self.renderToken(tokens, idx, options);
      return `<a class="mermaid-diagram-link" href="${escapeHtml(src)}" target="_blank" rel="noopener noreferrer" title="查看原始 SVG">${image}</a>`;
    }
    return self.renderToken(tokens, idx, options);
  };

  // 表格外包一层容器，移动端可横向滚动，避免撑破页面
  md.renderer.rules.table_open = () => '<div class="table-wrap"><table>\n';
  md.renderer.rules.table_close = () => '</table></div>\n';

  return md;
}

/* ---------------- 页面模板 ---------------- */
function renderHead({
  title, description, canonical, keywords, ogType = 'website',
  image = absoluteUrl(config.defaultOgImage), published, modified, tags = [], json,
}) {
  const articleMeta = ogType === 'article'
    ? [
        published ? `<meta property="article:published_time" content="${published}" />` : '',
        modified ? `<meta property="article:modified_time" content="${modified}" />` : '',
        `<meta property="article:author" content="${escapeHtml(config.author.name)}" />`,
        ...tags.map((tag) => `<meta property="article:tag" content="${escapeHtml(tag)}" />`),
      ].filter(Boolean).join('\n')
    : '';

  return `<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}" />
<meta name="keywords" content="${escapeHtml(keywords.join(','))}" />
<meta name="author" content="${escapeHtml(config.author.name)}" />
<meta name="robots" content="index,follow,max-image-preview:large" />
<meta name="theme-color" content="#F2EEE3" />
<link rel="canonical" href="${canonical}" />

<meta property="og:type" content="${ogType}" />
<meta property="og:site_name" content="${escapeHtml(config.siteName)}" />
<meta property="og:title" content="${escapeHtml(title)}" />
<meta property="og:description" content="${escapeHtml(description)}" />
<meta property="og:url" content="${canonical}" />
<meta property="og:image" content="${image}" />
<meta property="og:image:alt" content="${escapeHtml(title)}" />
<meta property="og:locale" content="zh_CN" />
${articleMeta}

<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${escapeHtml(title)}" />
<meta name="twitter:description" content="${escapeHtml(description)}" />
<meta name="twitter:image" content="${image}" />

<!-- 微信 / QQ 分享兼容 -->
<meta itemprop="name" content="${escapeHtml(title)}" />
<meta itemprop="description" content="${escapeHtml(description)}" />
<meta itemprop="image" content="${image}" />
<meta name="thumbnail" content="${image}" />

<link rel="alternate" type="application/rss+xml" title="${escapeHtml(config.blog.title)}" href="${SITE}/feed.xml" />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' fill='%23F2EEE3'/%3E%3Ccircle cx='50' cy='50' r='32' fill='%23E8402A'/%3E%3Crect x='50' y='50' width='32' height='32' fill='%231B3BFF'/%3E%3C/svg%3E" />
${json ? jsonLd(json) : ''}
<link rel="stylesheet" href="../assets/blog.css" />`;
}

const renderHeader = (active) => `<header class="topbar">
  <div class="wrap topbar__inner">
    <a class="brand" href="../index.html" aria-label="返回张林在线简历">
      <span class="brand__mark">ZL</span>
      <span class="brand__name">张林<em>ZHANG LIN</em></span>
    </a>
    <nav class="nav" aria-label="站点导航">
      <a class="nav__link" href="../index.html"><span>01</span>简历</a>
      <a class="nav__link${active === 'blog' ? ' is-active' : ''}" href="./index.html"><span>02</span>博客</a>
    </nav>
  </div>
</header>`;

const renderFooter = () => `<footer class="site-footer">
  <div class="wrap site-footer__inner">
    <div>
      <p>张林 · AI FULL-STACK ENGINEER</p>
      <p style="margin-top:8px;color:rgba(242,238,227,.8);font-family:var(--sans);font-size:13px;letter-spacing:normal;text-transform:none;">把复杂的事做简单。</p>
    </div>
    <div class="footer-links">
      <a href="../index.html">在线简历</a>
      <a href="./index.html">全部文章</a>
      <a href="../feed.xml">RSS</a>
      <a href="https://github.com/zhanglin-doudou" target="_blank" rel="noopener">GitHub ↗</a>
    </div>
  </div>
</footer>`;

function articleJson(post) {
  const image = post.cover || absoluteUrl(config.defaultOgImage);
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BlogPosting',
        '@id': `${post.url}#article`,
        headline: post.title,
        name: post.title,
        description: post.description,
        url: post.url,
        mainEntityOfPage: { '@type': 'WebPage', '@id': post.url },
        datePublished: post.date.toISOString(),
        dateModified: post.updated.toISOString(),
        inLanguage: 'zh-CN',
        image,
        keywords: post.tags.join(','),
        articleSection: '技术',
        author: {
          '@type': 'Person',
          name: config.author.name,
          jobTitle: config.author.jobTitle,
          url: config.author.url,
        },
        publisher: {
          '@type': 'Person',
          name: config.author.name,
          url: config.author.url,
        },
        isPartOf: { '@type': 'Blog', '@id': `${BLOG_BASE}/#blog` },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: '首页', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: config.blog.title, item: `${BLOG_BASE}/` },
          { '@type': 'ListItem', position: 3, name: post.title, item: post.url },
        ],
      },
    ],
  };
}

function renderArticlePage(post, html) {
  const toc = extractToc(html);
  const keywords = [...new Set([...post.tags, ...config.blog.keywords])];
  const head = renderHead({
    title: `${post.title}｜${config.blog.title}`,
    description: post.description,
    canonical: post.url,
    keywords,
    ogType: 'article',
    image: post.cover || absoluteUrl(config.defaultOgImage),
    published: post.date.toISOString(),
    modified: post.updated.toISOString(),
    tags: post.tags,
    json: articleJson(post),
  });

  const tagHtml = post.tags
    .map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`)
    .join('');

  const tocHtml = toc.length
    ? `<aside class="toc" aria-label="文章目录">
        <p class="toc__title">目录 / CONTENTS</p>
        <ol>${toc.map((item) => `<li class="lvl-${item.level}"><a href="#${item.id}">${item.text}</a></li>`).join('')}</ol>
      </aside>`
    : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
${head}
</head>
<body>
${renderHeader('blog')}
<main>
  <article class="article">
    <header class="article__head wrap-narrow">
      <p class="kicker">BLOG / ${escapeHtml(post.tags[0] || 'NOTE')}</p>
      <h1 class="article__title">${escapeHtml(post.title)}</h1>
      ${post.description ? `<p class="article__lead">${escapeHtml(post.description)}</p>` : ''}
      <div class="meta">
        <time datetime="${isoDay(post.date)}">${displayDay(post.date)}</time>
        <span class="dot" aria-hidden="true"></span>
        <span>约 ${readingMinutes(post.body)} 分钟</span>
        ${tagHtml ? `<span class="dot" aria-hidden="true"></span>${tagHtml}` : ''}
      </div>
    </header>
    <div class="article__body wrap${toc.length ? '' : ' no-toc'}">
      ${tocHtml}
      <div class="prose">
${html}
        <div class="article__foot">
          <a class="back-link" href="./index.html">← 全部文章</a>
          <a class="back-link" href="../index.html">返回在线简历 ↗</a>
        </div>
      </div>
    </div>
  </article>
</main>
${renderFooter()}
</body>
</html>
`;
}

function blogIndexJson(posts) {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Blog',
        '@id': `${BLOG_BASE}/#blog`,
        url: `${BLOG_BASE}/`,
        name: config.blog.title,
        description: config.blog.description,
        inLanguage: 'zh-CN',
        author: {
          '@type': 'Person',
          name: config.author.name,
          jobTitle: config.author.jobTitle,
          url: config.author.url,
        },
        blogPost: posts.map((post) => ({
          '@type': 'BlogPosting',
          headline: post.title,
          url: post.url,
          datePublished: post.date.toISOString(),
        })),
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: '首页', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: config.blog.title, item: `${BLOG_BASE}/` },
        ],
      },
    ],
  };
}

function renderIndexPage(posts) {
  const head = renderHead({
    title: `${config.blog.title}｜${config.author.name} · ${config.author.jobTitle}`,
    description: config.blog.description,
    canonical: `${BLOG_BASE}/`,
    keywords: config.blog.keywords,
    image: absoluteUrl(config.defaultOgImage),
    json: blogIndexJson(posts),
  });

  const cards = posts.length
    ? posts.map((post, index) => `<a class="post-card" href="./${post.slug}.html">
      <div class="post-card__index">${String(index + 1).padStart(2, '0')}
        <span class="post-card__date">${displayDay(post.date)}</span>
      </div>
      <div>
        <h2 class="post-card__title">${escapeHtml(post.title)}</h2>
        <p class="post-card__desc">${escapeHtml(post.description)}</p>
        <div class="tags">${post.tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>
      </div>
      <div class="post-card__arrow" aria-hidden="true">↗</div>
    </a>`).join('\n')
    : `<p class="empty">还没有文章，先在 ${config.contentDir}/ 下新建 Markdown 吧。</p>`;

  const latest = posts[0]?.date;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
${head}
</head>
<body>
${renderHeader('blog')}
<main>
  <section class="blog-hero">
    <div class="wrap">
      <p class="kicker">NOTES / ARCHIVE</p>
      <h1 class="blog-title">技术<em>博客</em></h1>
      <p class="blog-desc">${escapeHtml(config.blog.description)}</p>
      <div class="blog-stats">
        <span>${posts.length} 篇文章</span>
        <span>${latest ? `更新至 ${displayDay(latest)}` : '持续更新'}</span>
        <span>RSS 可订阅</span>
      </div>
    </div>
  </section>
  <section class="wrap" aria-label="文章列表">
    <div class="post-list">
${cards}
    </div>
  </section>
</main>
${renderFooter()}
</body>
</html>
`;
}

function renderSitemap(posts) {
  const homeMtime = toDate(fs.statSync(path.join(root, config.homepage)).mtime);
  const latestPost = posts.reduce((latest, post) => (post.updated > latest ? post.updated : latest), posts[0]?.updated || new Date());
  const entries = [
    { loc: `${SITE}/`, lastmod: isoDay(homeMtime || new Date()), priority: '1.0', changefreq: 'monthly' },
    { loc: `${BLOG_BASE}/`, lastmod: isoDay(latestPost), priority: '0.9', changefreq: 'weekly' },
    ...posts.map((post) => ({
      loc: post.url,
      lastmod: isoDay(post.updated),
      priority: '0.8',
      changefreq: 'monthly',
    })),
  ];

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map((entry) => `  <url>
    <loc>${escapeXml(entry.loc)}</loc>
    <lastmod>${entry.lastmod}</lastmod>
    <changefreq>${entry.changefreq}</changefreq>
    <priority>${entry.priority}</priority>
  </url>`).join('\n')}
</urlset>
`;
}

function renderRobots() {
  return `User-agent: *
Allow: /

Sitemap: ${SITE}/sitemap.xml
`;
}

function renderFeed(posts) {
  const latest = posts[0]?.updated || new Date();
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(config.blog.title)}</title>
    <link>${BLOG_BASE}/</link>
    <description>${escapeXml(config.blog.description)}</description>
    <language>zh-CN</language>
    <lastBuildDate>${rfcDate(latest)}</lastBuildDate>
    <atom:link href="${SITE}/feed.xml" rel="self" type="application/rss+xml" />
${posts.map((post) => `    <item>
      <title>${escapeXml(post.title)}</title>
      <link>${escapeXml(post.url)}</link>
      <guid isPermaLink="true">${escapeXml(post.url)}</guid>
      <pubDate>${rfcDate(post.date)}</pubDate>
      <description>${escapeXml(post.description)}</description>
${post.tags.map((tag) => `      <category>${escapeXml(tag)}</category>`).join('\n')}
    </item>`).join('\n')}
  </channel>
</rss>
`;
}

/* ---------------- 构建 ---------------- */
async function build() {
  warnings.length = 0;
  mermaidRendered = 0;
  mermaidCacheHits = 0;
  const highlighter = await createHighlighter({ themes: ['github-dark'], langs: LANGS });
  const md = createRenderer(highlighter);

  const posts = loadPosts()
    .filter((post) => !post.draft)
    .sort((a, b) => b.date - a.date);

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'blog'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'assets'), { recursive: true });

  fs.copyFileSync(path.join(root, 'assets', 'blog.css'), path.join(outDir, 'assets', 'blog.css'));
  for (const file of config.copyFiles) {
    const src = path.join(root, file);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(outDir, file));
  }
  const contentAssets = path.join(contentDir, 'assets');
  if (fs.existsSync(contentAssets)) {
    copyDir(contentAssets, path.join(outDir, 'blog', 'assets'));
  }
  const imageAssets = path.join(root, 'assets', 'images');
  if (fs.existsSync(imageAssets)) {
    copyDir(imageAssets, path.join(outDir, 'assets', 'images'));
  }

  for (const post of posts) {
    const body = await renderMermaidDiagrams(post);
    const html = md.render(body, { post });
    fs.writeFileSync(
      path.join(outDir, 'blog', `${post.slug}.html`),
      renderArticlePage(post, html),
      'utf8',
    );
  }

  fs.writeFileSync(path.join(outDir, 'blog', 'index.html'), renderIndexPage(posts), 'utf8');
  fs.writeFileSync(path.join(outDir, 'sitemap.xml'), renderSitemap(posts), 'utf8');
  fs.writeFileSync(path.join(outDir, 'robots.txt'), renderRobots(), 'utf8');
  fs.writeFileSync(path.join(outDir, 'feed.xml'), renderFeed(posts), 'utf8');

  highlighter.dispose();

  console.log(`构建完成：${posts.length} 篇文章 → ${path.relative(root, outDir)}/`);
  if (mermaidRendered || mermaidCacheHits) {
    console.log(`Mermaid：新渲染 ${mermaidRendered} 篇，缓存命中 ${mermaidCacheHits} 篇`);
  }
  for (const warning of warnings) console.warn(`警告：${warning}`);
}

/* ---------------- 本地预览 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function startServer(port) {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url, `http://${req.headers.host}`).pathname);
    let filePath = path.join(outDir, urlPath);
    if (!filePath.startsWith(outDir)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }
    if (!fs.existsSync(filePath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404 Not Found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
  server.listen(port, () => {
    console.log(`预览地址：http://localhost:${port}/blog/`);
  });
}

async function watch() {
  let building = false;
  let queued = false;
  const rebuild = async () => {
    if (building) {
      queued = true;
      return;
    }
    building = true;
    do {
      queued = false;
      try {
        await build();
      } catch (error) {
        console.error(error.message);
      }
    } while (queued);
    building = false;
  };

  let timer;
  const onChange = () => {
    clearTimeout(timer);
    timer = setTimeout(rebuild, 120);
  };

  for (const target of [contentDir, path.join(root, 'assets')]) {
    if (fs.existsSync(target)) fs.watch(target, { recursive: true }, onChange);
  }
  fs.watch(path.join(root, 'blog.config.mjs'), onChange);

  await rebuild();
  startServer(Number(process.env.PORT) || 4173);
}

const isWatch = args.has('--watch');
if (isWatch) {
  watch();
} else {
  build().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
