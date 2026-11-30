/**
 * =============================================================================
 * 儿童防误触安全护盾与全局唯一键盘调度器（src/core/kid-guard.ts）
 * 模块包含两个紧密协同的底层输入安全系统：
 *   1. KidGuardEngine（儿童防误触护盾）：
 *      - 禁用右键菜单、长按系统菜单、双指手势缩放、Ctrl+滚轮缩放与误选文本。
 *      - 拦截 F1~F12、Ctrl/Cmd 全系快捷键、Alt 浏览器导航键、ContextMenu 键，
 *        防止一年级孩子乱拍键盘误刷页面、误关标签、误缩放或弹出开发者工具。
 *      - 禁止 Backspace 触发页面后退、禁止 Space 触发页面滚动或误触已聚焦按钮。
 *      - 按钮点击后自动释放焦点，杜绝回车/空格产生“幽灵二次点击”。
 *   2. KeyboardDispatcher（全局唯一单例键盘调度器）：
 *      - 全应用仅在 window 上绑定 1 次 keydown 监听器，通过 stageHandler 与
 *        modalHandler 分层独占路由，从根源上杜绝监听叠加导致的“按一次输入两位数”Bug。
 *      - 优先通过物理键位 e.code（主键盘 Digit0~9 / 小键盘 Numpad0~9）提取数字，
 *        彻底免疫中文输入法干扰；结合 e.repeat 拦截与 35ms 硬件防抖窗口，确保精准单次响应。
 * =============================================================================
 */

import type { KeyboardActionHandler } from './types';

class KidGuardEngineImpl {
  private initialized = false;
  private onEscapeCallback: (() => void) | null = null;

  /**
   * 启动全局儿童防误触安全护盾
   * @param onEscape 按下 Esc 键时的温和回调（如关闭当前已打开的弹窗）
   */
  public init(onEscape?: () => void): void {
    this.onEscapeCallback = onEscape ?? null;
    if (this.initialized || typeof window === 'undefined') {
      return;
    }
    this.initialized = true;

    // 1. 捕获阶段彻底禁止右键弹出浏览器菜单
    document.addEventListener(
      'contextmenu',
      (e) => {
        e.preventDefault();
      },
      true
    );

    // 2. 禁止鼠标拖动误选页面文本，仅放行标准输入框
    document.addEventListener(
      'selectstart',
      (e) => {
        const tag = this.getUpperTagName(e.target);
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
          e.preventDefault();
        }
      },
      true
    );

    // 3. 禁止原生浏览器拖拽图片与图标（本游戏采用自研 PointerDragEngine，不依赖原生拖放）
    document.addEventListener(
      'dragstart',
      (e) => {
        e.preventDefault();
      },
      true
    );

    // 4. 禁止 Ctrl/Cmd + 鼠标滚轮导致网页缩放失真
    window.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
        }
      },
      { passive: false }
    );

    // 5. 禁止 iOS Safari 双指捏合缩放手势（gesturestart / gesturechange）
    const blockGesture = (e: Event): void => {
      e.preventDefault();
    };
    document.addEventListener('gesturestart', blockGesture, { passive: false });
    document.addEventListener('gesturechange', blockGesture, { passive: false });

    // 6. 捕获阶段拦截全部高危浏览器快捷键（保留正常数字/退格/回车向 KeyboardDispatcher 派发）
    window.addEventListener(
      'keydown',
      (e) => {
        const key = e.key || '';
        const code = e.code || '';

        // 6.1 拦截 F1 ~ F12 功能键（帮助、查找、刷新、全屏、控制台等）
        if (/^F([1-9]|1[0-2])$/.test(key) || /^F([1-9]|1[0-2])$/.test(code)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }

        // 6.2 拦截系统菜单键与浏览器物理导航键
        if (
          key === 'ContextMenu' ||
          code === 'ContextMenu' ||
          key === 'Help' ||
          key === 'BrowserBack' ||
          key === 'BrowserForward' ||
          key === 'BrowserRefresh' ||
          key === 'BrowserHome'
        ) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }

        // 6.3 拦截所有 Ctrl / Meta(Command) 组合快捷键
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }

        // 6.4 拦截所有 Alt 浏览器快捷键（Alt+方向键后退前进等）
        if (e.altKey) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }

        // 6.5 Esc 键仅用于安全关闭已打开的弹窗，不触发浏览器停止加载等副作用
        if (key === 'Escape') {
          e.preventDefault();
          if (this.onEscapeCallback) {
            this.onEscapeCallback();
          }
          return;
        }

        // 6.6 阻止 Backspace 触发旧浏览器页面后退（仍允许事件传播给游戏退格逻辑）
        if (key === 'Backspace') {
          const tag = this.getUpperTagName(e.target);
          if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
            e.preventDefault();
          }
          return;
        }

        // 6.7 阻止空格键引发页面意外滚动或重击已聚焦按钮
        if (key === ' ' || code === 'Space') {
          const tag = this.getUpperTagName(e.target);
          if (tag !== 'SELECT' && tag !== 'INPUT' && tag !== 'TEXTAREA') {
            e.preventDefault();
          }
        }
      },
      true
    );

    // 7. 按钮点击后自动释放焦点，防止后续按回车键触发“已点过的按钮再次执行”
    document.addEventListener(
      'click',
      (e) => {
        const target = e.target;
        const btn = target instanceof Element ? target.closest('button') : null;
        if (btn && typeof btn.blur === 'function') {
          btn.blur();
        }
      },
      true
    );
  }

  private getUpperTagName(target: EventTarget | null): string {
    if (target instanceof Element && target.tagName) {
      return target.tagName.toUpperCase();
    }
    return '';
  }
}

class KeyboardDispatcherImpl {
  private initialized = false;
  /** 关卡专属键盘处理器 */
  private stageHandler: KeyboardActionHandler | null = null;
  /** 弹窗专属键盘处理器（例如家长安全门乘法口算验证弹窗，优先级高于关卡） */
  private modalHandler: KeyboardActionHandler | null = null;
  private lastKeySignature = '';
  private lastKeyTimestamp = 0;

  /**
   * 启动全局唯一键盘监听（全生命周期仅注册 1 次）
   */
  public init(): void {
    if (this.initialized || typeof window === 'undefined') {
      return;
    }
    this.initialized = true;
    window.addEventListener('keydown', (e) => this.onKeyDown(e), false);
  }

  /**
   * 原子注册当前关卡的键盘响应回调（自动覆盖旧值，绝无叠加泄漏）
   */
  public setStageHandler(handler: KeyboardActionHandler | null): void {
    this.stageHandler = handler;
  }

  /**
   * 卸载当前关卡的键盘响应回调
   */
  public clearStageHandler(): void {
    this.stageHandler = null;
  }

  /**
   * 注册模态弹窗独占键盘响应回调（打开家长验证弹窗时接管键盘，避免透传给底层关卡）
   */
  public setModalHandler(handler: KeyboardActionHandler | null): void {
    this.modalHandler = handler;
  }

  /**
   * 释放模态弹窗键盘独占权，自动恢复底层关卡键盘输入
   */
  public clearModalHandler(): void {
    this.modalHandler = null;
  }

  /**
   * 规范化提取单个阿拉伯数字字符 '0'~'9'
   * 优先采用与输入法无关的物理键码 e.code，完整兼容主键盘、小键盘与全角输入
   */
  private extractDigit(e: KeyboardEvent): string | null {
    const code = e.code || '';
    if (/^Digit([0-9])$/.test(code)) {
      return code.charAt(5);
    }
    if (/^Numpad([0-9])$/.test(code)) {
      return code.charAt(6);
    }

    const key = e.key || '';
    if (/^[0-9]$/.test(key)) {
      return key;
    }
    if (/^[０-９]$/.test(key)) {
      return String.fromCharCode(key.charCodeAt(0) - 0xfee0);
    }
    return null;
  }

  /**
   * 单例键盘派发核心逻辑
   */
  private onKeyDown(e: KeyboardEvent): void {
    // 组合键由 KidGuardEngine 拦截，此处双重守卫直接返回
    if (e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }

    // 确定当前合法接收者：若有模态弹窗处理器则独占；若存在普通弹窗打开则阻断底层关卡
    let receiver: KeyboardActionHandler | null = null;
    if (this.modalHandler) {
      receiver = this.modalHandler;
    } else {
      const hasOpenModal = Boolean(document.querySelector('#modalLayer .modal-backdrop'));
      if (hasOpenModal) {
        return;
      }
      receiver = this.stageHandler;
    }

    if (!receiver) {
      return;
    }

    // 若焦点位于下拉选择框，不抢夺其原生键盘行为
    if (e.target instanceof Element && e.target.tagName.toUpperCase() === 'SELECT') {
      return;
    }

    // 屏蔽长按自动连发（防止低龄儿童按键稍久输入一连串重复数字）
    if (e.repeat) {
      e.preventDefault();
      return;
    }

    // 屏蔽输入法合成中间态事件，防止 IME 引发二次触发
    if (e.isComposing) {
      return;
    }

    // 35ms 硬件抖动与重复派发过滤窗（正常连按两位相同数字如 11 间隔远大于 90ms）
    const now = typeof e.timeStamp === 'number' && e.timeStamp > 0 ? e.timeStamp : performance.now();
    const signature = e.code || e.key || '';
    if (signature && signature === this.lastKeySignature && Math.abs(now - this.lastKeyTimestamp) < 35) {
      e.preventDefault();
      return;
    }

    const digit = this.extractDigit(e);
    if (digit !== null) {
      e.preventDefault();
      e.stopPropagation();
      this.lastKeySignature = signature;
      this.lastKeyTimestamp = now;
      receiver({ type: 'digit', digit });
      return;
    }

    if (e.key === 'Backspace') {
      e.preventDefault();
      e.stopPropagation();
      this.lastKeySignature = signature;
      this.lastKeyTimestamp = now;
      receiver({ type: 'backspace' });
      return;
    }

    if (e.key === 'Enter' || e.code === 'NumpadEnter') {
      e.preventDefault();
      e.stopPropagation();
      this.lastKeySignature = signature;
      this.lastKeyTimestamp = now;
      receiver({ type: 'enter' });
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      this.lastKeySignature = signature;
      this.lastKeyTimestamp = now;
      receiver({ type: 'tab' });
    }
  }
}

export const KidGuardEngine = new KidGuardEngineImpl();
export const KeyboardDispatcher = new KeyboardDispatcherImpl();

