/**
 * =========================================================================
 * Vite 生产级构建配置文件
 * 核心特性：
 *   1. 采用相对资源基准路径（base: './'），确保构建产物既可部署在域名根目录，
 *      也可直接部署在任意子路径（如 https://example.com/candy-math/）下无痛运行。
 *   2. 开启内容哈希命名策略，配合服务端 Nginx 永久强缓存实现毫秒级二次加载。
 *   3. 精细化分包策略：将核心引擎、公共 UI 与学科插件拆分为独立异步/缓存块，
 *      未来扩展多门学科时不会拖慢首屏加载速度。
 * =========================================================================
 */
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig(({ mode }) => {
  const isProd = mode === 'production';

  return {
    // 相对路径打包：兼容任意静态服务器目录、子路径与对象存储托管
    base: './',

    // 模块路径别名：与 tsconfig.json 保持 100% 同步
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src')
      }
    },

    // 本地开发服务器配置（局域网手机扫码真机调试横竖屏时直接可用）
    server: {
      host: true,
      port: 5173,
      strictPort: false
    },

    // 预览服务器配置
    preview: {
      host: true,
      port: 4173
    },

    // 生产构建深度优化
    build: {
      outDir: 'dist',
      assetsDir: 'assets',
      // 兼容近 5 年全部主流桌面与移动浏览器（含 iOS Safari 14+ / Chrome 87+）
      target: 'es2020',
      // 生产环境关闭源码映射以缩减发布包体积并保护源码
      sourcemap: !isProd,
      // 生产环境启用 esbuild 极速压缩
      minify: isProd ? 'esbuild' : false,
      // 开启 CSS 压缩与拆分
      cssMinify: isProd,
      // 小于 4KB 的资源自动内联减少 HTTP 往返
      assetsInlineLimit: 4096,
      // 构建前彻底清空旧产物，防止历史脏文件混入部署包
      emptyOutDir: true,

      rollupOptions: {
        output: {
          // 强缓存友好命名规范：文件名携带 8 位内容指纹哈希
          entryFileNames: 'assets/js/[name]-[hash:8].js',
          chunkFileNames: 'assets/js/[name]-[hash:8].js',
          assetFileNames: (assetInfo) => {
            const name = assetInfo.name || '';
            if (/\.css$/i.test(name)) {
              return 'assets/css/[name]-[hash:8][extname]';
            }
            if (/\.(png|jpe?g|svg|gif|webp|ico)$/i.test(name)) {
              return 'assets/img/[name]-[hash:8][extname]';
            }
            return 'assets/misc/[name]-[hash:8][extname]';
          },

          /**
           * 手动分包策略：
           * - core-engine：底层通用引擎（视口、音效、防误触、拖拽、存储）
           * - ui-kit：绘本级矢量图形与通用儿童交互组件
           * - mod-place-value：当前“十位与个位”学科插件（未来新学科自动独立成包）
           */
          manualChunks(id) {
            const normalized = id.replace(/\\/g, '/');
            if (normalized.includes('/src/core/')) {
              return 'core-engine';
            }
            if (normalized.includes('/src/ui/')) {
              return 'ui-kit';
            }
            const modMatch = normalized.match(/\/src\/modules\/([^/]+)\//);
            if (modMatch && modMatch[1]) {
              return `mod-${modMatch[1]}`;
            }
            return undefined;
          }
        }
      }
    },

    // 生产环境自动剔除调试断点语句，保留关键错误日志便于线上排障
    esbuild: isProd
      ? {
          drop: ['debugger'],
          legalComments: 'none'
        }
      : undefined
  };
});

