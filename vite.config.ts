/**
 * =============================================================================
 * 统一企业级 Vite 双模式构建配置（vite.config.ts）
 * 本次深度修复与架构加固要点：
 *   1. 强制显式绑定唯一配置文件 + 三重离线模式判定：
 *      配合 `package.json` 中的 `--config vite.config.ts` 参数，彻底阻断仓库中可能
 *      残留的 `vite.config.js` / `vite.config.mjs` 静默抢占优先级的问题；
 *      同时综合判定 Vite `mode === 'offline'`、环境变量 `BUILD_TARGET === 'offline'`
 *      与 CLI 参数，确保无论本地还是 CI 环境都能 100% 精准命中离线单文件构建分支。
 *   2. 修复 Vite 6 插件执行顺序导致的 CSS 漏内联隐患（关键补丁）：
 *      在 Vite 6 构建管线中，内置 CSS 提取与压缩插件 `vite:css-post` 位于后置阶段，
 *      普通无 `enforce` 的用户插件会在 `vite:css-post` 之前执行 `generateBundle`。
 *      本文件为自研离线内联插件显式声明 `enforce: 'post'`，确保其在 JS 压缩与 CSS
 *      提取压缩全部完成后再执行组装，并强制校验 JS 与 CSS 均非空，杜绝产出无样式白板页。
 *   3. 严格物理隔离两套构建产物：
 *      - 默认服务端构建（`npm run build`）：输出至 `dist/`，保持原 `index.html`、
 *        `assets/` 分包与 `public/` 拷贝 100% 不变，对现有服务端部署包零影响；
 *      - 离线单文件构建（`npm run build:offline`）：输出至独立目录
 *        `dist-offline/bunny-candy-math-town-offline.html`，采用 IIFE 经典单块脚本、
 *        Base64 Data URI 内联图标、移除 manifest 清单并转义闭合脚本/样式标签，
 *        彻底兼容电脑 `file://` 双击打开与安卓浏览器本地打开。
 * =============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin, type UserConfig } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** 离线单文件固定输出文件名（供 GitHub Actions 按 SemVer 版本号自动重命名归档） */
const OFFLINE_HTML_FILENAME = 'bunny-candy-math-town-offline.html';

/**
 * 安全转义内联 <script> 中的闭合脚本标签，防止浏览器 HTML 解析器提前截断脚本
 */
function escapeInlineScript(jsCode: string): string {
  return jsCode.replace(/<\/(script)/gi, '<\\/$1');
}

/**
 * 安全转义内联 <style> 中的闭合样式标签，防止样式表意外提前终止
 */
function escapeInlineStyle(cssCode: string): string {
  return cssCode.replace(/<\/(style)/gi, '<\\/$1');
}

/**
 * 将 Rollup Asset 的 source（string 或 Uint8Array）统一安全解码为 UTF-8 字符串
 */
function decodeAssetSourceToUtf8(source: string | Uint8Array): string {
  if (typeof source === 'string') {
    return source;
  }
  return new TextDecoder('utf-8').decode(source);
}

/**
 * 读取 public/icon.svg 并转换为可直接内联的 Base64 Data URI
 * 若图标文件缺失则安全返回 null，不中断主构建流程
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
 * 检测当前是否应启用离线单文件构建模式（三重冗余判定，确保本地与 CI 均 100% 命中）
 */
function resolveIsOfflineMode(mode: string): boolean {
  if (mode === 'offline') {
    return true;
  }
  if (process.env.BUILD_TARGET === 'offline') {
    return true;
  }
  const modeArgIdx = process.argv.indexOf('--mode');
  if (modeArgIdx !== -1 && process.argv[modeArgIdx + 1] === 'offline') {
    return true;
  }
  return false;
}

/**
 * 自研零依赖离线单文件 HTML 组装插件（enforce: 'post'）
 * 执行时机保障：
 *   显式声明 `enforce: 'post'` 使本插件的 `generateBundle` 在 Vite 6 内置的
 *   `vite:css-post`（CSS 提取与压缩）及 `vite:esbuild-transpile`（JS 压缩）之后运行，
 *   确保能够完整收集压缩后的唯一 IIFE 脚本与全量 CSS，组装为自包含单文件并清理中间产物。
 */
function createOfflineSingleFilePlugin(rootDir: string): Plugin {
  return {
    name: 'bunny-candy-offline-singlefile',
    apply: 'build',
    enforce: 'post',

    generateBundle(_outputOptions, bundle) {
      let entryJsCode = '';
      const cssParts: string[] = [];
      const filesToRemove: string[] = [];

      // 1. 收集唯一入口 IIFE 脚本与合并后的 CSS 资源，并记录全部待清理的中间产物
      for (const [fileName, outputItem] of Object.entries(bundle)) {
        if (outputItem.type === 'chunk' && outputItem.isEntry) {
          entryJsCode = outputItem.code;
          filesToRemove.push(fileName);
        } else if (outputItem.type === 'asset' && fileName.endsWith('.css')) {
          cssParts.push(decodeAssetSourceToUtf8(outputItem.source));
          filesToRemove.push(fileName);
        }
      }

      if (!entryJsCode.trim()) {
        this.error('离线单文件构建失败：未在 Rollup 产物中找到有效的入口 IIFE 脚本。');
      }

      const mergedCssRaw = cssParts.join('\n').trim();
      if (!mergedCssRaw) {
        this.error(
          '离线单文件构建失败：未收集到任何 CSS 样式资源，请确认 src/main.ts 正常引入了样式表且插件处于 enforce: "post" 阶段。'
        );
      }

      // 2. 读取项目根目录 index.html 作为结构骨架，保证首屏过渡动画与舞台 DOM 100% 一致
      const indexHtmlPath = path.resolve(rootDir, 'index.html');
      if (!fs.existsSync(indexHtmlPath)) {
        this.error(`离线单文件构建失败：找不到入口模板文件 ${indexHtmlPath}`);
      }

      let html = fs.readFileSync(indexHtmlPath, 'utf8');

      // 3. 移除 PWA manifest 外部引用（file:// 协议下加载 manifest 会触发浏览器跨域报错）
      html = html.replace(/<link\b[^>]*\brel=["']manifest["'][^>]*>\s*/gi, '');

      // 4. 将本地相对路径图标 ./icon.svg 替换为内联 Base64 Data URI，确保脱机双击打开仍有清晰图标
      const iconDataUri = loadInlineIconDataUri(rootDir);
      if (iconDataUri) {
        html = html.replace(/href=["'](?:\.\/)?icon\.svg["']/gi, () => `href="${iconDataUri}"`);
      }

      // 5. 将压缩后的主样式表注入 </head> 之前（使用回调函数替换，彻底免疫 `$&` / `$1` 特殊符号破坏）
      if (!/<\/head>/i.test(html)) {
        this.error('离线单文件构建失败：index.html 缺少 </head> 闭合标签。');
      }
      const safeCss = escapeInlineStyle(mergedCssRaw);
      const styleBlock = `  <style id="offlineMainStyles">\n${safeCss}\n  </style>\n</head>`;
      html = html.replace(/<\/head>/i, () => styleBlock);

      // 6. 将 ES Module 入口标签替换为经典内联 IIFE <script>（彻底兼容 file:// 与国产安卓内核）
      const entryScriptPattern =
        /<script\b[^>]*\bsrc=["'](?:\.?\/)?src\/main\.ts["'][^>]*><\/script>/i;
      if (!entryScriptPattern.test(html)) {
        this.error('离线单文件构建失败：未在 index.html 中匹配到 src/main.ts 入口脚本标签。');
      }

      const safeJs = escapeInlineScript(entryJsCode);
      const inlineScriptTag = `<script id="offlineAppBundle">\n${safeJs}\n</script>`;
      html = html.replace(entryScriptPattern, () => inlineScriptTag);

      // 7. 删除已内联的中间 JS/CSS 文件，确保 dist-offline/ 仅产出单一自包含 HTML 文件
      for (const fileName of filesToRemove) {
        delete bundle[fileName];
      }

      this.emitFile({
        type: 'asset',
        fileName: OFFLINE_HTML_FILENAME,
        source: html
      });

      const finalSizeKb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(2);
      console.log(
        `[离线单文件构建成功] 已生成自包含单文件：dist-offline/${OFFLINE_HTML_FILENAME}（总大小 ${finalSizeKb} KB）`
      );
    }
  };
}

/**
 * 构建配置工厂：根据运行模式返回【离线单文件配置】或【标准服务端部署配置】
 */
export default defineConfig(({ mode }): UserConfig => {
  const isOfflineMode = resolveIsOfflineMode(mode);

  if (isOfflineMode) {
    return {
      base: './',
      // 离线单文件模式关闭 public/ 散文件拷贝，确保 dist-offline/ 目录仅保留单一离线 HTML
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
    };
  }

  // 标准开发与服务端生产构建配置（完全保持原有 dist/ 目录结构与产物格式零变动）
  return {
    base: './',
    publicDir: 'public',
    define: {
      __OFFLINE_BUILD__: JSON.stringify(false)
    },
    server: {
      host: true,
      port: 5173,
      strictPort: false
    },
    preview: {
      host: true,
      port: 4173,
      strictPort: false
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      target: 'es2020',
      minify: 'esbuild',
      sourcemap: false,
      assetsDir: 'assets',
      cssCodeSplit: true
    }
  };
});

