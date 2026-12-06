/**
 * 博客构建配置：域名、站点元信息、目录约定。
 * 更换域名时只需修改 siteUrl，canonical / OG / sitemap / RSS 会自动同步。
 */
export default {
  siteUrl: 'https://37n2y81684niivg8xio.traesite.cn',
  siteName: '张林 · 在线简历',
  author: {
    name: '张林',
    url: 'https://37n2y81684niivg8xio.traesite.cn/',
    jobTitle: 'AI 全栈工程师',
  },
  blog: {
    path: '/blog',
    title: '技术博客',
    description: '张林的技术博客：前端工程化、AI Native 全栈、后端架构与项目复盘。',
    keywords: ['张林', '技术博客', '前端工程化', 'AI 全栈', '后端架构', 'AI Agent'],
  },
  defaultOgImage: '/assets/images/share_icon.png',
  contentDir: 'blogs',
  outputDir: 'dist',
  mermaid: {
    securityLevel: 'strict',
    startOnLoad: false,
    theme: 'base',
    themeVariables: {
      fontFamily: '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", Arial, sans-serif',
      fontSize: '16px',
      primaryColor: '#F2EEE3',
      primaryTextColor: '#12110F',
      primaryBorderColor: '#12110F',
      lineColor: '#12110F',
      secondaryColor: '#DCE4FF',
      tertiaryColor: '#FFF3D6',
      clusterBkg: '#F2EEE3',
      clusterBorder: '#12110F',
      edgeLabelBackground: '#F2EEE3',
    },
    flowchart: {
      htmlLabels: false,
      useMaxWidth: true,
    },
  },
  homepage: 'index.html',
  copyFiles: ['index.html', 'og.png'],
};
