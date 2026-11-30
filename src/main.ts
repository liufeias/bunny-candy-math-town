/**
 * =============================================================================
 * 应用程序总启动入口（src/main.ts）
 * 职责：
 *   1. 导入全局设计系统样式表（src/styles/main.css）。
 *   2. 注册生产级全局未捕获异常兜底守卫，确保偶发边缘异常绝不造成整页白屏死锁。
 *   3. 安全挂载 GameApp，并在首帧渲染完毕后平滑淡出并移除 #bootSplash 启动屏。
 * =============================================================================
 */

import './styles/main.css';
import { GameApp } from './shell/app';

/**
 * 注册生产环境全局容错异常日志捕获（仅静默记录诊断信息，不阻断儿童交互体验）
 */
function installGlobalErrorGuard(): void {
  window.addEventListener('error', (event) => {
    console.error('[BunnyCandyMathTown Runtime Error]', event.error || event.message);
  });

  window.addEventListener('unhandledrejection', (event) => {
    console.error('[BunnyCandyMathTown Unhandled Rejection]', event.reason);
  });
}

/**
 * 平滑淡出并彻底销毁首屏启动画面，释放 DOM 节点
 */
function dismissBootSplash(): void {
  const splash = document.getElementById('bootSplash');
  if (!splash) return;

  window.requestAnimationFrame(() => {
    splash.classList.add('is-hidden');
    window.setTimeout(() => {
      if (splash.parentNode) {
        splash.parentNode.removeChild(splash);
      }
    }, 360);
  });
}

/**
 * 主引导函数
 */
function bootstrap(): void {
  installGlobalErrorGuard();
  GameApp.init();
  dismissBootSplash();
}

// 兼容 defer / module 脚本在不同加载时机下的安全启动
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
} else {
  bootstrap();
}

