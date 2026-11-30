/**
 * =============================================================================
 * 跨端三态自适应视口、自动全屏与横竖屏引擎（src/core/viewport.ts）
 * 本次深度优化要点：
 *   1. 手机端高清大字比例调优：
 *      将手机横屏基准逻辑尺寸由 840×500 精细优化为 700×415，在 390×844 / 412×915 等
 *      主流全面屏手机上缩放倍率由 0.78 提升至 0.94~0.99，字体、糖果与果冻按键物理尺寸
 *      直观放大 20%+，彻底消除手机端字小、画面拉伸空旷的问题。
 *   2. 自动进入全屏双阶策略（initAutoFullscreen）：
 *      - 页面启动即刻静默尝试进入全屏（兼容 Kiosk / 允许自动全屏的 WebView）；
 *      - 若被主流浏览器“需要用户手势才能全屏”的安全策略拦截，自动挂载无侵入首次手势
 *        捕获器：用户第一次点击屏幕任意游戏区域时自动无缝进入全屏（并在横屏模式下尝试
 *        锁定原生横屏方向）；
 *      - 严格尊重用户显式退出意图：一旦手动点击 HUD 按钮退出全屏，本会话不再强制重进。
 *   3. 保持精确逆变换 `clientToStagePoint(clientX, clientY)`，90° 虚拟横屏拖拽与飞盒零偏差。
 * =============================================================================
 */

import type {
  DeviceCategory,
  EffectiveLayout,
  OrientationPreference,
  StagePoint,
  ViewportSnapshot
} from './types';

export type ViewportChangeListener = (snapshot: ViewportSnapshot) => void;

/** 屏幕方向锁定结构化兼容接口（避免与 lib.dom.d.ts 内置 ScreenOrientation 继承冲突） */
interface ScreenOrientationCompat {
  lock?: (orientation: 'any' | 'natural' | 'landscape' | 'portrait') => Promise<void>;
  unlock?: () => void;
}

/** 扩展文档与元素类型以安全兼容 WebKit 全屏前缀 */
interface WebkitDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface WebkitHTMLElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

/** 桌面横屏标准绘本逻辑尺寸（16:10 黄金教学舞台比例） */
const DESKTOP_LANDSCAPE_W = 960;
const DESKTOP_LANDSCAPE_H = 600;

/** 桌面端预览竖屏时的逻辑尺寸 */
const DESKTOP_PORTRAIT_W = 412;
const DESKTOP_PORTRAIT_H = 720;

/**
 * 手机横屏/虚拟横屏优化逻辑基线（700×415）
 * 使主流手机在满屏铺开的同时维持 0.87~1.00 的高缩放比，文字与触控按键饱满清晰不显小
 */
const MOBILE_LANDSCAPE_MIN_W = 700;
const MOBILE_LANDSCAPE_MIN_H = 415;

/** 手机竖屏优化逻辑基线（360×620） */
const MOBILE_PORTRAIT_MIN_W = 360;
const MOBILE_PORTRAIT_MIN_H = 620;

class ViewportEngineImpl {
  private stageEl: HTMLElement | null = null;
  private preference: OrientationPreference = 'auto';
  private listeners = new Set<ViewportChangeListener>();
  private resizeRafId: number | null = null;
  private initialized = false;
  private autoFullscreenArmed = false;
  private userOptedOutFullscreen = false;

  private snapshot: ViewportSnapshot = {
    logicalWidth: DESKTOP_LANDSCAPE_W,
    logicalHeight: DESKTOP_LANDSCAPE_H,
    scale: 1,
    rotationDeg: 0,
    layout: 'landscape',
    device: 'desktop',
    preference: 'auto'
  };

  /**
   * 绑定舞台根节点并启动窗口尺寸与方向监听
   * @param initialPref 从本地存档读取的用户方向偏好
   */
  public init(initialPref: OrientationPreference = 'auto'): void {
    this.preference = initialPref;
    this.stageEl = document.getElementById('gameStageFrame');

    if (!this.initialized && typeof window !== 'undefined') {
      this.initialized = true;

      const scheduleRecalc = (): void => {
        if (this.resizeRafId !== null) {
          window.cancelAnimationFrame(this.resizeRafId);
        }
        this.resizeRafId = window.requestAnimationFrame(() => {
          this.resizeRafId = null;
          this.recalculate();
        });
      };

      window.addEventListener('resize', scheduleRecalc, { passive: true });
      window.addEventListener('orientationchange', scheduleRecalc, { passive: true });

      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', scheduleRecalc, { passive: true });
      }
    }

    this.recalculate();
  }

  /**
   * 启动“打开即全屏”双阶引擎：
   *   阶段 1：立即尝试调用全屏 API（WebView / Kiosk / 已授权浏览器可直接生效）；
   *   阶段 2：若受现代浏览器用户手势限制未立即生效，自动在首次交互手势时无缝切入全屏。
   */
  public initAutoFullscreen(): void {
    if (this.autoFullscreenArmed || typeof window === 'undefined') {
      return;
    }
    this.autoFullscreenArmed = true;

    if (!this.isFullscreenSupported() || this.isFullscreenActive()) {
      return;
    }

    // 阶段 1：尝试直接静默进入全屏
    void this.enterFullscreen().then((entered) => {
      if (entered || this.userOptedOutFullscreen) {
        return;
      }

      // 阶段 2：浏览器要求用户手势 -> 监听首次有效点击/触摸，自动无缝进入全屏
      const onFirstGesture = (e: Event): void => {
        if (this.userOptedOutFullscreen || this.isFullscreenActive()) {
          cleanup();
          return;
        }
        // 若首次点击恰好是全屏切换按钮本身，交由按钮自身逻辑处理避免冲突
        const target = e.target;
        if (target instanceof Element && target.closest('#hudFullscreenBtn')) {
          cleanup();
          return;
        }

        void this.enterFullscreen().then((ok) => {
          if (ok) {
            cleanup();
          }
        });
      };

      const cleanup = (): void => {
        window.removeEventListener('pointerup', onFirstGesture, true);
        window.removeEventListener('click', onFirstGesture, true);
        window.removeEventListener('keydown', onFirstGesture, true);
      };

      window.addEventListener('pointerup', onFirstGesture, true);
      window.addEventListener('click', onFirstGesture, true);
      window.addEventListener('keydown', onFirstGesture, true);
    });
  }

  /**
   * 设置方向偏好并立即重新计算舞台投影
   */
  public setPreference(pref: OrientationPreference): void {
    this.preference = pref;
    this.recalculate();

    // 若当前已在全屏状态，同步更新原生屏幕方向锁以匹配用户新偏好
    if (this.isFullscreenActive()) {
      if (this.snapshot.layout === 'landscape') {
        void this.tryLockOrientation('landscape');
      } else {
        void this.tryLockOrientation('portrait');
      }
    }
  }

  /**
   * 一键在“横屏”与“竖屏”之间手动切换（供顶部 HUD 按钮调用）
   */
  public toggleOrientation(): OrientationPreference {
    const nextPref: OrientationPreference = this.snapshot.layout === 'landscape' ? 'portrait' : 'landscape';
    this.setPreference(nextPref);
    return nextPref;
  }

  /**
   * 获取当前视口快照
   */
  public getSnapshot(): ViewportSnapshot {
    return { ...this.snapshot };
  }

  /**
   * 订阅视口布局变化通知
   */
  public subscribe(listener: ViewportChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * 检测当前物理视口尺寸（优先读取 visualViewport 避开手机浏览器底部地址栏遮挡）
   */
  private getViewportSize(): { vw: number; vh: number } {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const vw = Math.max(240, Math.round(vv ? vv.width : window.innerWidth));
    const vh = Math.max(240, Math.round(vv ? vv.height : window.innerHeight));
    return { vw, vh };
  }

  /**
   * 判定设备形态：桌面/大平板 vs 手机
   */
  private detectDevice(vw: number, vh: number): DeviceCategory {
    const minSide = Math.min(vw, vh);
    const hasCoarsePointer =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;

    if (minSide < 600) {
      return 'mobile';
    }
    if (hasCoarsePointer && minSide < 760) {
      return 'mobile';
    }
    return 'desktop';
  }

  /**
   * 核心三态自适应布局与矩阵计算引擎
   */
  public recalculate(): void {
    if (!this.stageEl) {
      this.stageEl = document.getElementById('gameStageFrame');
    }
    if (!this.stageEl) {
      return;
    }

    const { vw, vh } = this.getViewportSize();
    const device = this.detectDevice(vw, vh);
    const isPhysicallyLandscape = vw >= vh;
    const layout: EffectiveLayout = this.preference === 'portrait' ? 'portrait' : 'landscape';

    let logicalWidth = DESKTOP_LANDSCAPE_W;
    let logicalHeight = DESKTOP_LANDSCAPE_H;
    let scale = 1;
    let rotationDeg: 0 | 90 = 0;
    let isFramed = false;

    if (layout === 'landscape') {
      if (device === 'desktop' && isPhysicallyLandscape) {
        // 场景 A：电脑端或大平板横屏 -> 居中 16:10 精致绘本画框
        isFramed = true;
        rotationDeg = 0;
        const padX = vw >= 1100 ? 40 : 18;
        const padY = vh >= 700 ? 32 : 16;
        const availW = Math.max(300, vw - padX);
        const availH = Math.max(240, vh - padY);
        logicalWidth = DESKTOP_LANDSCAPE_W;
        logicalHeight = DESKTOP_LANDSCAPE_H;
        scale = Math.min(availW / logicalWidth, availH / logicalHeight, 1.38);
      } else if (isPhysicallyLandscape) {
        // 场景 B：手机物理横握 -> 满屏铺开，以 700×415 为基线保持饱满大字体
        isFramed = false;
        rotationDeg = 0;
        scale = Math.min(vw / MOBILE_LANDSCAPE_MIN_W, vh / MOBILE_LANDSCAPE_MIN_H);
        logicalWidth = vw / scale;
        logicalHeight = vh / scale;
      } else {
        // 场景 C：手机竖握打开默认横屏 -> 90° 顺时针虚拟横屏投影，700×415 基线大幅放大视觉比例
        isFramed = false;
        rotationDeg = 90;
        scale = Math.min(vh / MOBILE_LANDSCAPE_MIN_W, vw / MOBILE_LANDSCAPE_MIN_H);
        logicalWidth = vh / scale;
        logicalHeight = vw / scale;
      }
    } else {
      // 场景 D：用户手动切换为竖屏模式
      rotationDeg = 0;
      if (device === 'desktop' || isPhysicallyLandscape) {
        isFramed = true;
        const availW = Math.max(280, vw - 24);
        const availH = Math.max(360, vh - 24);
        logicalWidth = DESKTOP_PORTRAIT_W;
        logicalHeight = DESKTOP_PORTRAIT_H;
        scale = Math.min(availW / logicalWidth, availH / logicalHeight, 1.25);
      } else {
        isFramed = false;
        scale = Math.min(vw / MOBILE_PORTRAIT_MIN_W, vh / MOBILE_PORTRAIT_MIN_H);
        logicalWidth = vw / scale;
        logicalHeight = vh / scale;
      }
    }

    const safeLogicalW = Math.round(logicalWidth * 100) / 100;
    const safeLogicalH = Math.round(logicalHeight * 100) / 100;
    const safeScale = Math.max(0.25, Math.round(scale * 10000) / 10000);

    this.stageEl.style.width = `${safeLogicalW}px`;
    this.stageEl.style.height = `${safeLogicalH}px`;
    this.stageEl.style.transform =
      rotationDeg === 90
        ? `translate(-50%, -50%) rotate(90deg) scale(${safeScale})`
        : `translate(-50%, -50%) scale(${safeScale})`;

    this.stageEl.dataset.layout = layout;
    this.stageEl.dataset.device = device;
    this.stageEl.dataset.rotated = rotationDeg === 90 ? 'true' : 'false';
    this.stageEl.classList.toggle('is-framed', isFramed);
    this.stageEl.classList.toggle('is-fullscreen', !isFramed);

    this.snapshot = {
      logicalWidth: safeLogicalW,
      logicalHeight: safeLogicalH,
      scale: safeScale,
      rotationDeg,
      layout,
      device,
      preference: this.preference
    };

    this.listeners.forEach((fn) => {
      try {
        fn(this.getSnapshot());
      } catch {
        // 单个订阅回调异常不阻塞其他模块
      }
    });
  }

  /**
   * 数学级精确逆变换：将浏览器物理视口坐标 (clientX, clientY) 映射为舞台本地坐标系 (x, y)
   */
  public clientToStagePoint(clientX: number, clientY: number): StagePoint {
    if (!this.stageEl) {
      return { x: clientX, y: clientY };
    }

    const rect = this.stageEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = clientX - cx;
    const dy = clientY - cy;
    const s = this.snapshot.scale || 1;

    let lx: number;
    let ly: number;

    if (this.snapshot.rotationDeg === 90) {
      lx = dy / s;
      ly = -dx / s;
    } else {
      lx = dx / s;
      ly = dy / s;
    }

    return {
      x: lx + this.snapshot.logicalWidth / 2,
      y: ly + this.snapshot.logicalHeight / 2
    };
  }

  /**
   * 查询浏览器是否支持全屏 API
   */
  public isFullscreenSupported(): boolean {
    if (typeof document === 'undefined') return false;
    const docEl = document.documentElement as WebkitHTMLElement;
    return Boolean(docEl.requestFullscreen || docEl.webkitRequestFullscreen);
  }

  /**
   * 查询当前是否正处于全屏状态
   */
  public isFullscreenActive(): boolean {
    if (typeof document === 'undefined') return false;
    const doc = document as WebkitDocument;
    return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
  }

  /**
   * 主动请求进入全屏，并在横屏模式下同步尝试锁定原生横屏方向
   */
  public async enterFullscreen(): Promise<boolean> {
    if (!this.isFullscreenSupported()) {
      return false;
    }
    if (this.isFullscreenActive()) {
      return true;
    }

    const docEl = document.documentElement as WebkitHTMLElement;
    try {
      if (docEl.requestFullscreen) {
        await docEl.requestFullscreen();
      } else if (docEl.webkitRequestFullscreen) {
        await docEl.webkitRequestFullscreen();
      }

      if (this.snapshot.layout === 'landscape') {
        await this.tryLockOrientation('landscape');
      }
      return this.isFullscreenActive();
    } catch {
      return false;
    }
  }

  /**
   * 切换全屏模式（用户主动点击退出时记录偏好，不再自动强制重进）
   */
  public async toggleFullscreen(): Promise<boolean> {
    if (!this.isFullscreenSupported()) {
      return false;
    }
    const doc = document as WebkitDocument;

    try {
      if (this.isFullscreenActive()) {
        this.userOptedOutFullscreen = true;
        if (doc.exitFullscreen) {
          await doc.exitFullscreen();
        } else if (doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen();
        }
        this.tryUnlockOrientation();
        return false;
      }

      this.userOptedOutFullscreen = false;
      return await this.enterFullscreen();
    } catch {
      return false;
    }
  }

  private async tryLockOrientation(mode: 'landscape' | 'portrait'): Promise<void> {
    try {
      const orientation = window.screen?.orientation as unknown as ScreenOrientationCompat | undefined;
      if (orientation && typeof orientation.lock === 'function') {
        await orientation.lock(mode);
      }
    } catch {
      // iOS Safari 及部分桌面浏览器不支持原生方向锁定，由虚拟横屏投影无缝兜底
    }
  }

  private tryUnlockOrientation(): void {
    try {
      const orientation = window.screen?.orientation as unknown as ScreenOrientationCompat | undefined;
      if (orientation && typeof orientation.unlock === 'function') {
        orientation.unlock();
      }
    } catch {
      // 忽略异常
    }
  }
}

export const ViewportEngine = new ViewportEngineImpl();

