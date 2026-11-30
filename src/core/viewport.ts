/**
 * =============================================================================
 * 跨端三态自适应视口与横竖屏引擎（src/core/viewport.ts）
 * 设计目标：
 *   1. 实现“电脑端 16:10 居中绘本画框 + 手机端默认横屏 + 手动切换竖屏”三态无缝切换。
 *   2. 攻克移动端浏览器平台限制：iOS Safari 与非全屏 Android 浏览器禁止强制锁定物理方向，
 *      因此当手机处于“默认/强制横屏”却被竖握打开时，引擎自动启动【90° 虚拟横屏视口投影】，
 *      将整个游戏舞台（含 HUD、弹窗、礼花画布、拖拽幽灵层）整体硬件旋转 90° 并满屏铺开。
 *   3. 严格保证全端一屏零滚动：自动计算最优逻辑分辨率与等比缩放倍率，任何屏幕下都不溢出。
 *   4. 提供数学级精确的 `clientToStagePoint(clientX, clientY)` 逆变换函数，确保在任意
 *      缩放与 90° 旋转下，指针拖拽与礼盒飞行动画坐标 100% 精准贴合。
 * 本次类型健壮性修复：
 *   - 废弃直接 extends ScreenOrientation 的 LockableScreenOrientation，改用独立结构化
 *     兼容接口 ScreenOrientationCompat，彻底消除 TypeScript 5.7+ 中与内置必选方法
 *     ScreenOrientation.unlock() 冲突导致的 TS2430 错误，并免疫未来 DOM 类型库升级差异。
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

/**
 * 屏幕方向锁定结构化兼容接口
 * 不直接继承 lib.dom.d.ts 中的 ScreenOrientation，避免与不同版本内置类型库中
 * lock / unlock 可选性或参数联合类型产生继承冲突，运行时通过 typeof 安全校验调用。
 */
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

/** 手机横屏/虚拟横屏的最小安全逻辑尺寸（确保左右双房与底部按钮永不拥挤） */
const MOBILE_LANDSCAPE_MIN_W = 840;
const MOBILE_LANDSCAPE_MIN_H = 500;

/** 手机竖屏的最小安全逻辑尺寸（保证 50%/50% 左十右个双房清晰可读） */
const MOBILE_PORTRAIT_MIN_W = 368;
const MOBILE_PORTRAIT_MIN_H = 640;

class ViewportEngineImpl {
  private stageEl: HTMLElement | null = null;
  private preference: OrientationPreference = 'auto';
  private listeners = new Set<ViewportChangeListener>();
  private resizeRafId: number | null = null;
  private initialized = false;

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

      // 监听移动端虚拟键盘/浏览器地址栏收起引发的 visualViewport 变化
      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', scheduleRecalc, { passive: true });
      }
    }

    this.recalculate();
  }

  /**
   * 设置方向偏好并立即重新计算舞台投影
   */
  public setPreference(pref: OrientationPreference): void {
    this.preference = pref;
    this.recalculate();
  }

  /**
   * 一键在“横屏”与“竖屏”之间手动切换（供顶部 HUD 按钮调用）
   * @returns 切换后的新方向偏好
   */
  public toggleOrientation(): OrientationPreference {
    const nextPref: OrientationPreference = this.snapshot.layout === 'landscape' ? 'portrait' : 'landscape';
    this.setPreference(nextPref);
    return nextPref;
  }

  /**
   * 获取当前视口快照（浅拷贝保护内部状态不被外部意外篡改）
   */
  public getSnapshot(): ViewportSnapshot {
    return { ...this.snapshot };
  }

  /**
   * 订阅视口布局变化通知（例如横竖屏切换后刷新 HUD 图标文本）
   */
  public subscribe(listener: ViewportChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * 检测当前物理视口尺寸（优先读取 visualViewport 以避开手机浏览器底部浮动地址栏遮挡）
   */
  private getViewportSize(): { vw: number; vh: number } {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const vw = Math.max(240, Math.round(vv ? vv.width : window.innerWidth));
    const vh = Math.max(240, Math.round(vv ? vv.height : window.innerHeight));
    return { vw, vh };
  }

  /**
   * 判定设备形态：桌面/大平板 vs 手机
   * 结合短边尺寸与指针精度双重判断，避免高分辨率旗舰手机被误判为桌面端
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

    // 1. 决定逻辑版面：手机默认横屏（auto -> landscape），用户显式选择竖屏时才切竖屏
    const layout: EffectiveLayout = this.preference === 'portrait' ? 'portrait' : 'landscape';

    let logicalWidth = DESKTOP_LANDSCAPE_W;
    let logicalHeight = DESKTOP_LANDSCAPE_H;
    let scale = 1;
    let rotationDeg: 0 | 90 = 0;
    let isFramed = false;

    if (layout === 'landscape') {
      if (device === 'desktop' && isPhysicallyLandscape) {
        // 场景 A：电脑端或大平板横屏 -> 居中 16:10 精致绘本画框，最大放大不超过 1.38 倍防大屏过散
        isFramed = true;
        rotationDeg = 0;
        const padX = vw >= 1100 ? 44 : 20;
        const padY = vh >= 700 ? 36 : 18;
        const availW = Math.max(300, vw - padX);
        const availH = Math.max(240, vh - padY);
        logicalWidth = DESKTOP_LANDSCAPE_W;
        logicalHeight = DESKTOP_LANDSCAPE_H;
        scale = Math.min(availW / logicalWidth, availH / logicalHeight, 1.38);
      } else if (isPhysicallyLandscape) {
        // 场景 B：手机物理横握 -> 满屏铺开，同时保障不低于最小逻辑安全尺寸
        isFramed = false;
        rotationDeg = 0;
        scale = Math.min(vw / MOBILE_LANDSCAPE_MIN_W, vh / MOBILE_LANDSCAPE_MIN_H);
        logicalWidth = vw / scale;
        logicalHeight = vh / scale;
      } else {
        // 场景 C：手机竖握打开默认横屏（或桌面窄窗强制横屏）-> 90° 顺时针虚拟横屏投影！
        // 旋转后舞台逻辑宽沿物理纵轴 vh 铺开，舞台逻辑高沿物理横轴 vw 铺开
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
        // 宽屏设备下选择竖屏：居中呈现精美竖屏画框
        isFramed = true;
        const availW = Math.max(280, vw - 28);
        const availH = Math.max(360, vh - 28);
        logicalWidth = DESKTOP_PORTRAIT_W;
        logicalHeight = DESKTOP_PORTRAIT_H;
        scale = Math.min(availW / logicalWidth, availH / logicalHeight, 1.25);
      } else {
        // 手机物理竖握 + 竖屏模式：100% 铺满整个屏幕零黑边
        isFramed = false;
        scale = Math.min(vw / MOBILE_PORTRAIT_MIN_W, vh / MOBILE_PORTRAIT_MIN_H);
        logicalWidth = vw / scale;
        logicalHeight = vh / scale;
      }
    }

    // 防止异常小数精度引发 1px 边缘闪烁
    const safeLogicalW = Math.round(logicalWidth * 100) / 100;
    const safeLogicalH = Math.round(logicalHeight * 100) / 100;
    const safeScale = Math.max(0.25, Math.round(scale * 10000) / 10000);

    // 2. 应用硬件加速样式至 #gameStageFrame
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

    // 3. 更新内部快照并通知全部订阅者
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
   * 数学级精确逆变换：将浏览器物理视口坐标 (clientX, clientY) 映射为
   * 舞台本地坐标系 (x, y)（原点位于 #gameStageFrame 左上角）。
   * 推导校验：
   *   CSS 变换为 translate(-50%, -50%) rotate(R) scale(s)，舞台中心对应其包围盒中心 (cx, cy)。
   *   - 当 R = 0° ： dx =  s * lx, dy =  s * ly  ==>  lx =  dx / s, ly =  dy / s
   *   - 当 R = 90°： dx = -s * ly, dy =  s * lx  ==>  lx =  dy / s, ly = -dx / s
   *   最终 localX = lx + logicalWidth / 2, localY = ly + logicalHeight / 2。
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
   * 切换全屏模式；在 Android 手机进入全屏时自动尝试调用原生横屏锁定以获得最佳游戏体验
   */
  public async toggleFullscreen(): Promise<boolean> {
    if (!this.isFullscreenSupported()) {
      return false;
    }
    const doc = document as WebkitDocument;
    const docEl = document.documentElement as WebkitHTMLElement;

    try {
      if (this.isFullscreenActive()) {
        if (doc.exitFullscreen) {
          await doc.exitFullscreen();
        } else if (doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen();
        }
        this.tryUnlockOrientation();
        return false;
      }

      if (docEl.requestFullscreen) {
        await docEl.requestFullscreen();
      } else if (docEl.webkitRequestFullscreen) {
        await docEl.webkitRequestFullscreen();
      }

      // 全屏成功后，若当前为横屏布局，顺带尝试锁定原生屏幕方向（不支持的设备静默忽略）
      if (this.snapshot.layout === 'landscape') {
        await this.tryLockLandscapeOrientation();
      }
      return true;
    } catch {
      return false;
    }
  }

  private async tryLockLandscapeOrientation(): Promise<void> {
    try {
      const orientation = window.screen?.orientation as unknown as ScreenOrientationCompat | undefined;
      if (orientation && typeof orientation.lock === 'function') {
        await orientation.lock('landscape');
      }
    } catch {
      // iOS Safari 及部分桌面浏览器不支持方向锁定，依赖虚拟横屏引擎兜底即可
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

