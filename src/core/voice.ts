/**
 * =============================================================================
 * 策略化幼教中文语音播报引擎（src/core/voice.ts）
 * 针对安卓浏览器（Chrome / 微信 X5 / 小米 / 华为 / OPPO / vivo）及 iOS Safari 的
 * 企业级深度兼容性方案：
 *   1. 修复【cancel() 后立即 speak() 导致安卓完全静音】的 Chromium 底层竞态 Bug：
 *      仅在引擎确实正在播报或排队时才调用 cancel()，并在取消后错峰 65ms 再送入新语音；
 *      若当前为空闲态则直接在用户手势同步栈内 speak()，兼顾 iOS 同步手势校验。
 *   2. 修复【国内安卓手机选择云端 Google 语音导致无声】的问题：
 *      优先筛选 `localService === true` 的本地中文语音；若系统未返回可用本地中文音色
 *      （或安卓 WebView 返回空 voices 列表），绝不强绑云端音色，而是保持 `utter.voice = null`
 *      并设置 `utter.lang = 'zh-CN'`，交由安卓系统原生 TTS 引擎发声。
 *   3. 强引用生命周期托管与回调解绑（修复 TS6133 并杜绝 V8 提前 GC 截断语音）：
 *      通过 `currentUtterance` 持有正在朗读的实例引用，并在停止/结束/异常时通过
 *      `releaseCurrentUtterance()` 显式解绑 onstart/onend/onerror 回调、验证看门狗
 *      实例一致性，彻底防止内存泄漏与过期回调串扰。
 *   4. 首次用户交互自动解锁（bindFirstGestureUnlock）：
 *      在首次点按手势中静默唤醒浏览器 TTS 管道；若页面刚打开时有被拦截的待播报语句，
 *      解锁瞬间自动补播。
 *   5. 保留真人录制音频包扩展通道（registerAudioClips）及播报状态订阅机制。
 * =============================================================================
 */

import type { SpeechProvider } from './types';

export type VoiceSpeakingListener = (isSpeaking: boolean) => void;

class VoiceEngineImpl implements SpeechProvider {
  private enabled = true;
  private zhLocalVoice: SpeechSynthesisVoice | null = null;
  private activeAudioEl: HTMLAudioElement | null = null;
  /** 强引用当前朗读实例，既防 Chromium/Android V8 提前 GC 截断语音，又便于停止时显式解绑回调 */
  private currentUtterance: SpeechSynthesisUtterance | null = null;
  private pendingSpeakTimer: number | null = null;
  private resumeWatchdogTimer: number | null = null;
  private clipManifest: Record<string, string> = {};
  private stateListeners = new Set<VoiceSpeakingListener>();
  private initialized = false;
  private gestureUnlocked = false;
  /** 记录首次手势前因浏览器策略暂存的最近一条播报任务 */
  private deferredBeforeGesture: { text: string; clipKey?: string } | null = null;
  /** 递增序号用于丢弃过期异步回调 */
  private speakToken = 0;

  /**
   * 初始化语音引擎、探测最佳本地中文声线并绑定首次手势自动解锁
   */
  public init(): void {
    if (this.initialized || typeof window === 'undefined') {
      return;
    }
    this.initialized = true;

    this.bindFirstGestureUnlock();

    if (!this.isTtsSupported()) {
      return;
    }

    const pickBestLocalChineseVoice = (): void => {
      try {
        const voices = window.speechSynthesis.getVoices() || [];
        if (voices.length === 0) {
          this.zhLocalVoice = null;
          return;
        }

        // 仅优先选择本地离线可用（localService === true）的大陆普通话语音，
        // 避免国内安卓设备误选无法连通的 Google 云端语音而导致全程静音
        const chineseVoices = voices.filter((v) =>
          /^(zh([-_]CN|[-_]Hans)?|cmn([-_]Hans)?)/i.test(v.lang)
        );
        const localChinese = chineseVoices.filter((v) => v.localService);

        this.zhLocalVoice =
          localChinese.find((v) =>
            /Xiaoxiao|Ting-?Ting|Meijia|Huihui|Yaoyao|Yating|Yunxi|Chinese/i.test(v.name)
          ) ??
          localChinese[0] ??
          null;
      } catch {
        this.zhLocalVoice = null;
      }
    };

    pickBestLocalChineseVoice();
    if (typeof window.speechSynthesis.onvoiceschanged !== 'undefined') {
      window.speechSynthesis.onvoiceschanged = pickBestLocalChineseVoice;
    }
  }

  /**
   * 检测当前浏览器内核是否提供 Web SpeechSynthesis 接口
   */
  public isTtsSupported(): boolean {
    return (
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof window.SpeechSynthesisUtterance === 'function'
    );
  }

  /**
   * 绑定首次用户手势静默解锁监听（兼容 iOS Safari 与 Android Chrome 媒体自动播放限制）
   */
  private bindFirstGestureUnlock(): void {
    const unlock = (): void => {
      if (this.gestureUnlocked) {
        return;
      }
      this.gestureUnlocked = true;
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('touchstart', unlock, true);
      window.removeEventListener('keydown', unlock, true);

      if (!this.enabled || !this.isTtsSupported()) {
        this.deferredBeforeGesture = null;
        return;
      }

      try {
        const synth = window.speechSynthesis;
        if (synth.paused) {
          synth.resume();
        }
        // 若此前没有等待补播的语句，发送一条极短零音量静音帧激活系统 TTS 通道
        if (!this.deferredBeforeGesture && !synth.speaking && !synth.pending) {
          const primer = new SpeechSynthesisUtterance(' ');
          primer.lang = 'zh-CN';
          primer.volume = 0;
          primer.rate = 2;
          synth.speak(primer);
        }
      } catch {
        // 忽略解锁异常
      }

      // 若页面刚加载时有被延后的首句提示，立即在本次手势中补播
      if (this.deferredBeforeGesture) {
        const task = this.deferredBeforeGesture;
        this.deferredBeforeGesture = null;
        this.speak(task.text, task.clipKey);
      }
    };

    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('touchstart', unlock, true);
    window.addEventListener('keydown', unlock, true);
  }

  /**
   * 预留扩展接口：注册真人录制音频包映射表
   */
  public registerAudioClips(manifest: Record<string, string>): void {
    this.clipManifest = { ...this.clipManifest, ...manifest };
  }

  /**
   * 订阅语音朗读开始/结束状态（用于同步驱动小兔主角说话微动画）
   */
  public subscribeSpeakingState(listener: VoiceSpeakingListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  /**
   * 开启或关闭语音自动读题
   */
  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.deferredBeforeGesture = null;
      this.stop();
    }
  }

  /**
   * 查询语音读题是否开启
   */
  public isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * 安全释放当前托管的 SpeechSynthesisUtterance 引用并解绑全部事件句柄，
   * 防止中断朗读后旧实例的异步事件回调误触发或滞留内存。
   */
  private releaseCurrentUtterance(): void {
    const active = this.currentUtterance;
    if (!active) {
      return;
    }
    try {
      active.onstart = null;
      active.onend = null;
      active.onerror = null;
    } catch {
      // 忽略只读宿主对象异常
    }
    this.currentUtterance = null;
  }

  /**
   * 立即中断当前所有正在播放或排队的语音与延迟任务
   * @returns 返回本次 stop 是否实际向原生 speechSynthesis 发出了 cancel() 指令
   */
  public stop(): boolean {
    this.speakToken += 1;
    this.clearInternalTimers();

    if (this.activeAudioEl) {
      try {
        this.activeAudioEl.pause();
        this.activeAudioEl.currentTime = 0;
        this.activeAudioEl.onplay = null;
        this.activeAudioEl.onended = null;
        this.activeAudioEl.onerror = null;
      } catch {
        // 忽略音频元素状态异常
      }
      this.activeAudioEl = null;
    }

    this.releaseCurrentUtterance();
    let didCancelNative = false;

    try {
      if (this.isTtsSupported()) {
        const synth = window.speechSynthesis;
        // 仅在真正有播报/排队/暂停任务时才调用 cancel()，规避安卓无故 cancel 引发的锁死
        if (synth.speaking || synth.pending || synth.paused) {
          synth.cancel();
          didCancelNative = true;
        }
      }
    } catch {
      // 忽略取消异常
    }

    this.notifySpeaking(false);
    return didCancelNative;
  }

  /**
   * 朗读幼教引导语或题目内容
   * @param text 待朗读的中文文本
   * @param audioClipKey 可选真人配音键值；若已注册则优先播放真人音频
   */
  public speak(text: string, audioClipKey?: string): void {
    const cleanText = String(text || '').trim();
    if (!this.enabled || cleanText.length === 0) {
      return;
    }

    // 若用户尚未进行过任何屏幕触摸/点击，暂存首句待首次手势后自动补播，
    // 同时仍然尝试一次直出播报（桌面端/部分允许自动播报的浏览器可立即出声）
    if (!this.gestureUnlocked) {
      this.deferredBeforeGesture = { text: cleanText, clipKey: audioClipKey };
    } else {
      this.deferredBeforeGesture = null;
    }

    const didCancelNative = this.stop();
    const currentToken = this.speakToken;

    // 策略 1：优先尝试真人录制音频包
    if (audioClipKey && this.clipManifest[audioClipKey]) {
      const clipUrl = this.clipManifest[audioClipKey];
      const played = this.tryPlayAudioClip(clipUrl, currentToken, () => {
        if (currentToken === this.speakToken) {
          this.scheduleBrowserTts(cleanText, currentToken, false);
        }
      });
      if (played) {
        return;
      }
    }

    // 策略 2：使用经过安卓/iOS 深度加固的浏览器原生中文语音合成
    this.scheduleBrowserTts(cleanText, currentToken, didCancelNative);
  }

  /**
   * 调度浏览器 TTS：若刚执行过 cancel() 则错峰 65ms 规避安卓竞态吞音；否则同步触发
   */
  private scheduleBrowserTts(text: string, token: number, afterCancel: boolean): void {
    if (!this.isTtsSupported()) {
      return;
    }

    if (afterCancel) {
      this.pendingSpeakTimer = window.setTimeout(() => {
        this.pendingSpeakTimer = null;
        if (token === this.speakToken) {
          this.executeBrowserTts(text, token);
        }
      }, 65);
    } else {
      this.executeBrowserTts(text, token);
    }
  }

  /**
   * 执行原生 SpeechSynthesis 播报并挂接强引用与防卡死看门狗
   */
  private executeBrowserTts(text: string, token: number): void {
    if (!this.isTtsSupported() || token !== this.speakToken) {
      return;
    }

    try {
      const synth = window.speechSynthesis;
      if (synth.paused) {
        synth.resume();
      }

      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'zh-CN';
      utter.volume = 1.0;
      utter.rate = 0.94; // 清晰柔和的一年级幼教语速
      utter.pitch = 1.08;

      // 仅在确认匹配到本地离线中文声线时才显式指定 voice；
      // 否则留空 voice 让安卓/鸿蒙/iOS 自动调度系统默认中文 TTS 引擎
      if (this.zhLocalVoice) {
        utter.voice = this.zhLocalVoice;
      }

      this.releaseCurrentUtterance();
      this.currentUtterance = utter;

      let started = false;
      utter.onstart = () => {
        started = true;
        if (token === this.speakToken && this.currentUtterance === utter) {
          this.deferredBeforeGesture = null;
          this.notifySpeaking(true);
        }
      };

      utter.onend = () => {
        if (token === this.speakToken && this.currentUtterance === utter) {
          this.releaseCurrentUtterance();
          this.clearResumeWatchdog();
          this.notifySpeaking(false);
        }
      };

      utter.onerror = () => {
        if (token === this.speakToken && this.currentUtterance === utter) {
          this.releaseCurrentUtterance();
          this.clearResumeWatchdog();
          this.notifySpeaking(false);
        }
      };

      synth.speak(utter);

      // 安卓 Chromium 防卡顿看门狗：部分机型在 speak() 后陷入挂起态，300ms 后轻推一次 resume()
      this.clearResumeWatchdog();
      this.resumeWatchdogTimer = window.setTimeout(() => {
        this.resumeWatchdogTimer = null;
        if (token !== this.speakToken || started || this.currentUtterance !== utter) {
          return;
        }
        try {
          if (synth.paused) {
            synth.resume();
          }
        } catch {
          // 忽略异常
        }
      }, 300);
    } catch {
      this.releaseCurrentUtterance();
      this.notifySpeaking(false);
    }
  }

  /**
   * 播放预录制真人音频文件
   */
  private tryPlayAudioClip(url: string, token: number, onFallback: () => void): boolean {
    try {
      const audio = new Audio(url);
      audio.preload = 'auto';
      this.activeAudioEl = audio;

      audio.onplay = () => {
        if (token === this.speakToken) {
          this.deferredBeforeGesture = null;
          this.notifySpeaking(true);
        }
      };

      audio.onended = () => {
        if (token === this.speakToken) {
          this.activeAudioEl = null;
          this.notifySpeaking(false);
        }
      };

      audio.onerror = () => {
        if (token === this.speakToken) {
          this.activeAudioEl = null;
          onFallback();
        }
      };

      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          if (token === this.speakToken) {
            this.activeAudioEl = null;
            onFallback();
          }
        });
      }
      return true;
    } catch {
      return false;
    }
  }

  private clearResumeWatchdog(): void {
    if (this.resumeWatchdogTimer !== null) {
      window.clearTimeout(this.resumeWatchdogTimer);
      this.resumeWatchdogTimer = null;
    }
  }

  private clearInternalTimers(): void {
    if (this.pendingSpeakTimer !== null) {
      window.clearTimeout(this.pendingSpeakTimer);
      this.pendingSpeakTimer = null;
    }
    this.clearResumeWatchdog();
  }

  private notifySpeaking(speaking: boolean): void {
    this.stateListeners.forEach((fn) => {
      try {
        fn(speaking);
      } catch {
        // 单个订阅者异常不影响其他监听者
      }
    });
  }
}

export const VoiceEngine = new VoiceEngineImpl();

