/**
 * =============================================================================
 * 独立离线单文件 HTML 生产构建配置（vite.config.offline.ts）
 * 设计目标与架构规范：
 *   1. 与现有服务端构建配置（vite.config.ts）及 dist/ 产物完全物理隔离：
 *      本配置独立输出至 dist-offline/bunny-candy-math-town-offline.html，对现有
 *      服务端 .zip / .tar.gz 构建产物、目录结构及 Nginx 配置零影响。
 *   2. 零新增第三方 npm 依赖：
 *      基于 Vite / Rollup 原生钩子实现自研单文件内联插件，规避外部插件版本冲突与
 *      供应链风险，构建速度极快（秒级产出约 150KB 完整独立网页）。
 *   3. 最大化 file:// 与安卓 content:// 本地打开兼容性：
 *      - 强制以 IIFE 经典单块脚本打包（关闭代码分割与 CSS 分割），避免本地打开时
 *        因 ES Module 触发浏览器 CORS 拦截或国产 WebView 白屏；
 *      - 自动移除 <link rel="manifest"> 外部清单引用，避免本地文件协议报错；
 *      - 将 public/icon.svg 编码为 Base64 Data URI 内联写入页面图标标签；
 *      - 对内联脚本与样式执行严格标签闭合转义，并全程使用回调函数式字符串替换，
 *        彻底免疫压缩代码中含 `$&` / `$1` / `</script>` 引发的替换错位与截断故障。
 * =============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** 离线单文件固定产物文件名（CI 流水线可按版本号自动重命名归档） */
const OFFLINE_HTML_FILENAME = 'bunny-candy-math-town-offline.html';

/**
 * 安全转义内联 <script> 中的闭合标签片段，防止 HTML 解析器提前截断脚本
 */
function escapeInlineScript(jsCode: string): string {
  return jsCode.replace(/<\/(script)/gi, '<\\/$1');
}

/**
 * 安全转义内联 <style> 中的闭合标签片段，防止样式中出现意外闭合标记
 */
function escapeInlineStyle(cssCode: string): string {
  return cssCode.replace(/<\/(style)/gi, '<\\/$1');
}

/**
 * 读取 public/icon.svg 并转换为可直接内联的 Base64 Data URI
 */
function loadInlineIconDataUri(rootDir: string): string | null {
  const iconPath = path.resolve(rootDir, 'public/icon.svg');
  if (!fs.existsSync(iconPath)) {
    return null;
  }
  const svgBuffer = fs.readFileSync(iconPath);
  return `data:image/svg+xml;base64,${svgBuffer.toString('base64')}`;
}

/**
 * 自研零依赖单文件 HTML 组装插件
 * 在 Rollup generateBundle 阶段将全部 JS 与 CSS 直接内联进 index.html 模板，
 * 并清理独立产出的中间 .js / .css 文件，确保 dist-offline/ 目录仅保留单一 HTML 文件。
 */
function createOfflineSingleFilePlugin(rootDir: string): Plugin {
  return {
    name: 'bunny-candy-offline-singlefile',
    apply: 'build',

    generateBundle(_outputOptions, bundle) {
      let entryJsCode = '';
      const cssParts: string[] = [];
      const filesToRemove: string[] = [];

      // 1. 收集入口 IIFE 脚本与合并后的 CSS 样式，并标记中间产物待删除
      for (const [fileName, outputItem] of Object.entries(bundle)) {
        if (outputItem.type === 'chunk' && outputItem.isEntry) {
          entryJsCode = outputItem.code;
          filesToRemove.push(fileName);
        } else if (outputItem.type === 'asset' && fileName.endsWith('.css')) {
          const cssText =
            typeof outputItem.source === 'string'
              ? outputItem.source
              : Buffer.from(outputItem.source).toString('utf8');
          cssParts.push(cssText);
          filesToRemove.push(fileName);
        }
      }

      if (!entryJsCode) {
        this.error('离线单文件构建失败：未在构建产物中找到入口 JS 脚本。');
      }

      // 2. 读取项目根目录 index.html 作为结构骨架，保证首屏过渡动画与 DOM 节点 100% 一致
      const indexHtmlPath = path.resolve(rootDir, 'index.html');
      if (!fs.existsSync(indexHtmlPath)) {
        this.error(`离线单文件构建失败：找不到入口模板文件 ${indexHtmlPath}`);
      }

      let html = fs.readFileSync(indexHtmlPath, 'utf8');

      // 3. 移除 PWA manifest 外部引用（file:// 协议下加载 manifest 必然触发跨域报错）
      html = html.replace(/<link\b[^>]*\brel=["']manifest["'][^>]*>\s*/gi, '');

      // 4. 将本地 icon.svg 替换为内联 Base64 Data URI，确保脱机双击打开依然拥有精美图标
      const iconDataUri = loadInlineIconDataUri(rootDir);
      if (iconDataUri) {
        html = html.replace(/href=["']\.\/icon\.svg["']/gi, () => `href="${iconDataUri}"`);
      }

      // 5. 将合并后的主样式表注入 </head> 之前（使用回调替换杜绝 `$` 符号被误解析）
      const mergedCss = escapeInlineStyle(cssParts.join('\n'));
      if (mergedCss.length > 0) {
        const styleBlock = `  <style id="offlineMainStyles">\n${mergedCss}\n  </style>\n</head>`;
        if (!/<\/head>/i.test(html)) {
          this.error('离线单文件构建失败：index.html 缺少 </head> 闭合标签。');
        }
        html = html.replace(/<\/head>/i, () => styleBlock);
      }

      // 6. 将 ES Module 入口标签替换为经典内联 IIFE <script>（兼容 file:// 与国产安卓内核）
      const entryScriptPattern =
        /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']\/src\/main\.ts["'][^>]*><\/script>/i;
      if (!entryScriptPattern.test(html)) {
        this.error('离线单文件构建失败：未在 index.html 中匹配到 /src/main.ts 入口脚本标签。');
      }

      const safeJs = escapeInlineScript(entryJsCode);
      const inlineScriptTag = `<script id="offlineAppBundle">\n${safeJs}\n</script>`;
      html = html.replace(entryScriptPattern, () => inlineScriptTag);

      // 7. 删除已内联的中间 JS/CSS 文件，仅发射最终单文件 HTML
      for (const fileName of filesToRemove) {
        delete bundle[fileName];
      }

      this.emitFile({
        type: 'asset',
        fileName: OFFLINE_HTML_FILENAME,
        source: html
      });
    }
  };
}

export default defineConfig({
  base: './',
  // 不复制 public/ 散文件，确保 dist-offline/ 目录干净且只产出单一离线 HTML
  publicDir: false,
  define: {
    __OFFLINE_BUILD__: JSON.stringify(true)
  },
  plugins: [createOfflineSingleFilePlugin(__dirname)],
  build: {
    outDir: 'dist-offline',
    emptyOutDir: true,
    target: 'es2020',
    minify: 'esbuild',
    sourcemap: false,
    cssCodeSplit: false,
    assetsInlineLimit: 100 * 1024 * 1024,
    rollupOptions: {
      input: path.resolve(__dirname, 'src/main.ts'),
      output: {
        format: 'iife',
        name: 'BunnyCandyMathTownOffline',
        inlineDynamicImports: true,
        entryFileNames: 'offline-bundle.js',
        assetFileNames: 'offline-assets.[ext]'
      }
    }
  }
});

