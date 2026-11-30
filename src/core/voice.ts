/**
 * =============================================================================
 * 全端零静音 · 三层策略幼教中文语音播报引擎（src/core/voice.ts）
 * 核心架构与高健壮性设计：
 *   【全通道统一语速调节能力（0.60x ~ 1.50x）】
 *     - 实现 SpeechProvider 契约的 `setRate(rate)` 与 `getRate()` 方法，通过
 *       `normalizeVoiceRate()` 强制钳位在安全物理区间内，防止非法数值导致浏览器异常；
 *     - 第 1 层（预置真人音频）与第 3 层（安卓兼容在线中文语音流）：通过独立结构化
 *       兼容接口 `VendorPitchAudioCompat` 安全启用 `preservesPitch`（及 webkit/moz
 *       厂商前缀），实现“变速不变调”，调慢不低沉、调快不变尖锐，保护低龄儿童听觉体验；
 *     - 第 2 层（浏览器原生 Web Speech API）：同步设置 `utter.rate = this.rate`。
 *   【三层高可用发声保障】
 *     - 第 1 层：预置真人音频包（registerAudioClips）最高优先级播放；
 *     - 第 2 层：浏览器原生本地中文 TTS + 1150ms 真实发声健康探测；
 *     - 第 3 层：多源在线中文语音流兜底引擎（共享经首次手势预热解锁的 HTMLAudioElement
 *       单例，彻底解决国产安卓系统默认浏览器阉割 SpeechSynthesis 导致的无声问题）。
 *   【本次 TypeScript 严格模式编译修复】
 *     1. 修复 TS2430：移除直接继承 HTMLAudioElement 并覆写可选 `preservesPitch?` 的
 *        接口定义，改用独立结构化兼容接口 `VendorPitchAudioCompat`，彻底消除与
 *        TypeScript 5.7+ 内置必选属性 `HTMLMediaElement.preservesPitch: boolean` 的冲突。
 *     2. 修复 TS2322：为实例字段 `rate` 显式标注 `number` 类型，避免从 `Object.freeze`
 *        常量 `VOICE_RATE_CONFIG.defaultRate` 被过度收窄推断为字面量类型 `0.95`。
 * =============================================================================
 */

import { normalizeVoiceRate, VOICE_RATE_CONFIG } from './storage';
import type { SpeechProvider } from './types';

export type VoiceSpeakingListener = (isSpeaking: boolean) => void;

/**
 * 跨浏览器“变速不变调”属性结构化兼容接口
 * 说明：
 *   不直接继承 lib.dom.d.ts 中的 HTMLAudioElement，避免因不同 TypeScript 版本内置
 *   `HTMLMediaElement.preservesPitch` 可选性差异触发 TS2430 继承冲突，同时兼容
 *   旧版 WebKit（Safari / 国产定制 WebView）与 Gecko（Firefox）前缀属性。
 */
interface VendorPitchAudioCompat {
  preservesPitch?: boolean;
  webkitPreservesPitch?: boolean;
  mozPreservesPitch?: boolean;
}

/** 极短 44 字节合法静音 WAV，用于在首次触摸手势中静默解锁移动端共享 Audio 媒体管道 */
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

/** 原生 TTS 启动健康探测超时（毫秒）：超时无声自动判定为安卓空实现并切换在线语音引擎 */
const NATIVE_TTS_HEALTH_TIMEOUT_MS = 1150;

/** 在线中文语音多线路 URL 构造器（无 CORS 限制，HTML5 Audio 直接流式播放） */
const ONLINE_TTS_PROVIDERS: ReadonlyArray<(segment: string) => string> = [
  (segment: string) => `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(segment)}&le=zh`,
  (segment: string) =>
    `https://fanyi.baidu.com/gettts?lan=zh&text=${encodeURIComponent(segment)}&spd=4&source=web`
];

/** 语音引擎运行模式（供家长中心诊断展示） */
export type ActiveVoiceMode = 'native-tts' | 'online-audio' | 'offline-fallback';

class VoiceEngineImpl implements SpeechProvider {
  private enabled = true;
  /**
   * 当前全局生效的朗读语速倍速（合法区间 0.60 ~ 1.50，默认 0.95x）
   * 显式声明为 number 类型，防止因 VOICE_RATE_CONFIG 经 Object.freeze 冻结导致推断为字面量 0.95
   */
  private rate: number = VOICE_RATE_CONFIG.defaultRate;
  private zhLocalVoice: SpeechSynthesisVoice | null = null;
  /** 共享且经用户手势预热解锁的 Audio 单例（解决安卓异步自动切题无法播放音频的核心利器） */
  private sharedAudio: HTMLAudioElement | null = null;
  /** 强引用当前原生朗读实例，防止 V8 提前 GC 截断语音并便于中断时解绑回调 */
  private currentUtterance: SpeechSynthesisUtterance | null = null;

  private pendingSpeakTimer: number | null = null;
  private nativeHealthTimer: number | null = null;
  private clipManifest: Record<string, string> = {};
  private stateListeners = new Set<VoiceSpeakingListener>();

  private initialized = false;
  private gestureUnlocked = false;
  /** 标记浏览器原生 TTS 是否健康可用；一旦实测不支持或安卓静默吞音即自动降级为 false */
  private nativeTtsHealthy = true;
  /** 记录最近一次成功工作的在线 TTS 线路下标，后续优先直连以实现极速响应 */
  private preferredOnlineIndex = 0;
  /** 记录首次手势前因移动端自动播放限制暂存的待补播语句 */
  private deferredBeforeGesture: { text: string; clipKey?: string } | null = null;
  /** 递增序号用于严格隔离异步回调，彻底杜绝新旧语音串扰 */
  private speakToken = 0;

  /**
   * 初始化语音引擎：探测原生 TTS、准备共享 Audio 并绑定首次用户手势解锁
   */
  public init(): void {
    if (this.initialized || typeof window === 'undefined') {
      return;
    }
    this.initialized = true;

    this.nativeTtsHealthy = this.hasNativeTtsApi();
    this.bindFirstGestureUnlock();

    if (!this.nativeTtsHealthy) {
      return;
    }

    const pickBestLocalChineseVoice = (): void => {
      try {
        const voices = window.speechSynthesis.getVoices() || [];
        if (voices.length === 0) {
          this.zhLocalVoice = null;
          return;
        }

        // 严格优先筛选本地离线中文语音，避免国内安卓设备选中无法连通的 Google 云端语音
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
   * 宽容检测浏览器是否暴露原生 Web SpeechSynthesis API
   * 说明：部分安卓定制内核中 `typeof SpeechSynthesisUtterance` 为 'object'，因此采用存在性判断避免误杀
   */
  public hasNativeTtsApi(): boolean {
    if (typeof window === 'undefined') {
      return false;
    }
    const synth = window.speechSynthesis;
    return Boolean(
      synth &&
        typeof synth.speak === 'function' &&
        typeof window.SpeechSynthesisUtterance !== 'undefined'
    );
  }

  /**
   * 查询当前环境是否具备任意可用语音播放能力（含原生 TTS 或 HTML5 Audio 在线中文语音）
   */
  public isAnySpeechAvailable(): boolean {
    return this.hasNativeTtsApi() || typeof Audio !== 'undefined';
  }

  /**
   * 返回当前实际生效的语音引擎类型与中文状态描述（供家长控制中心展示）
   */
  public getEngineDiagnostics(): { mode: ActiveVoiceMode; label: string } {
    if (this.nativeTtsHealthy && this.hasNativeTtsApi()) {
      return {
        mode: 'native-tts',
        label: this.zhLocalVoice
          ? `系统本地中文语音（${this.zhLocalVoice.name}）`
          : '系统默认中文语音引擎'
      };
    }
    if (typeof Audio !== 'undefined') {
      return {
        mode: 'online-audio',
        label: '安卓兼容高清在线语音（已自动启用）'
      };
    }
    return {
      mode: 'offline-fallback',
      label: '仅文字与木琴音效模式'
    };
  }

  /**
   * 注册真人录制音频包映射表（供未来扩展离线高保真配音）
   */
  public registerAudioClips(manifest: Record<string, string>): void {
    this.clipManifest = { ...this.clipManifest, ...manifest };
  }

  /**
   * 订阅语音朗读开始/结束状态（驱动小兔主角说话动画）
   */
  public subscribeSpeakingState(listener: VoiceSpeakingListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.deferredBeforeGesture = null;
      this.stop();
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * 设置全局语音朗读倍速（0.60x ~ 1.50x）
   * 若当前正在通过共享 Audio 播放语音，立即实时同步 playbackRate 使调节即时生效
   */
  public setRate(rate: number): void {
    this.rate = normalizeVoiceRate(rate);
    if (this.sharedAudio) {
      try {
        this.applyAudioRate(this.sharedAudio);
      } catch {
        // 忽略个别浏览器内核在音频尚未就绪前设置 playbackRate 抛出的异常
      }
    }
  }

  /**
   * 获取当前生效的语音朗读倍速
   */
  public getRate(): number {
    return this.rate;
  }

  /**
   * 对外标准停止接口（严格符合 SpeechProvider 契约）
   */
  public stop(): void {
    this.stopInternal();
  }

  /**
   * 家长中心或用户主动触发的语音试听测试（以当前调节后的语速即时播报）
   */
  public speakTest(): void {
    this.gestureUnlocked = true;
    this.ensureSharedAudio();
    const prevEnabled = this.enabled;
    this.enabled = true;
    this.speak('你好呀小朋友！现在听到的就是当前的朗读语速哦！');
    if (!prevEnabled) {
      this.enabled = prevEnabled;
    }
  }

  /**
   * 绑定首次用户手势静默解锁：
   *   同时预热【共享 HTMLAudioElement 管道】与【原生 SpeechSynthesis 管道】，
   *   使安卓与 iOS 在后续非手势自动切题时也能稳定自动朗读！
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

      this.primeSharedAudioOnGesture();

      if (!this.enabled) {
        this.deferredBeforeGesture = null;
        return;
      }

      if (this.nativeTtsHealthy && this.hasNativeTtsApi()) {
        try {
          const synth = window.speechSynthesis;
          if (synth.paused) {
            synth.resume();
          }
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
      }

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
   * 惰性创建全局共享 HTMLAudioElement，并启用“变速不变调”特性
   */
  private ensureSharedAudio(): HTMLAudioElement | null {
    if (typeof Audio === 'undefined') {
      return null;
    }
    if (!this.sharedAudio) {
      const el = new Audio();
      el.preload = 'auto';
      el.setAttribute('playsinline', 'true');
      el.setAttribute('webkit-playsinline', 'true');
      this.applyAudioRate(el);
      this.sharedAudio = el;
    }
    return this.sharedAudio;
  }

  /**
   * 为 HTMLAudioElement 应用当前语速并开启跨浏览器音调保持（preservesPitch）
   * 通过结构化兼容接口安全写入标准属性及厂商前缀，兼容全部主流移动端与桌面端内核
   */
  private applyAudioRate(audio: HTMLAudioElement): void {
    const pitchAudio = audio as unknown as VendorPitchAudioCompat;
    pitchAudio.preservesPitch = true;
    pitchAudio.webkitPreservesPitch = true;
    pitchAudio.mozPreservesPitch = true;
    audio.defaultPlaybackRate = this.rate;
    audio.playbackRate = this.rate;
  }

  /**
   * 在用户首次点击/触摸时播放一帧 44 字节无声 WAV，解锁共享 Audio 实例的自动播放白名单
   */
  private primeSharedAudioOnGesture(): void {
    const audio = this.ensureSharedAudio();
    if (!audio) return;
    try {
      audio.muted = true;
      audio.src = SILENT_WAV_DATA_URI;
      const p = audio.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          audio.pause();
          audio.muted = false;
        }).catch(() => {
          audio.muted = false;
        });
      } else {
        audio.muted = false;
      }
    } catch {
      audio.muted = false;
    }
  }

  /**
   * 安全释放当前原生朗读实例并解绑事件回调，杜绝中断后过期回调误触发
   */
  private releaseCurrentUtterance(): void {
    const active = this.currentUtterance;
    if (!active) return;
    try {
      active.onstart = null;
      active.onend = null;
      active.onerror = null;
    } catch {
      // 忽略异常
    }
    this.currentUtterance = null;
  }

  /**
   * 复位共享 Audio 播放状态（保留已解锁的媒体实例，仅暂停并解绑本次事件回调）
   */
  private resetSharedAudioPlayback(): void {
    const audio = this.sharedAudio;
    if (!audio) return;
    try {
      audio.onplay = null;
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.currentTime = 0;
    } catch {
      // 忽略异常
    }
  }

  /**
   * 内部停止流程：返回本次是否向原生 speechSynthesis 发出了 cancel() 指令
   */
  private stopInternal(): boolean {
    this.speakToken += 1;
    this.clearInternalTimers();
    this.resetSharedAudioPlayback();
    this.releaseCurrentUtterance();

    let didCancelNative = false;
    try {
      if (this.hasNativeTtsApi()) {
        const synth = window.speechSynthesis;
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
   * 统一语音播报总入口（三层策略自动择优与无感容错降级）
   */
  public speak(text: string, audioClipKey?: string): void {
    const cleanText = String(text || '').trim();
    if (!this.enabled || cleanText.length === 0) {
      return;
    }

    if (!this.gestureUnlocked) {
      this.deferredBeforeGesture = { text: cleanText, clipKey: audioClipKey };
    } else {
      this.deferredBeforeGesture = null;
    }

    const didCancelNative = this.stopInternal();
    const currentToken = this.speakToken;

    // 策略 1：若注册了本地真人配音包，最高优先级播放
    if (audioClipKey && this.clipManifest[audioClipKey]) {
      this.playSingleAudioUrl(
        this.clipManifest[audioClipKey],
        currentToken,
        () => {
          if (currentToken === this.speakToken) {
            this.notifySpeaking(false);
          }
        },
        () => {
          if (currentToken === this.speakToken) {
            this.dispatchTtsChain(cleanText, currentToken, false);
          }
        }
      );
      return;
    }

    // 策略 2 & 3：原生 TTS 健康时优先原生，原生不可用或被安卓静默吞音时秒切在线中文音频流
    this.dispatchTtsChain(cleanText, currentToken, didCancelNative);
  }

  /**
   * 调度策略 2（原生 TTS）与策略 3（安卓兼容在线中文语音）
   */
  private dispatchTtsChain(text: string, token: number, afterNativeCancel: boolean): void {
    if (this.nativeTtsHealthy && this.hasNativeTtsApi()) {
      if (afterNativeCancel) {
        this.pendingSpeakTimer = window.setTimeout(() => {
          this.pendingSpeakTimer = null;
          if (token === this.speakToken) {
            this.executeNativeTtsWithFallback(text, token);
          }
        }, 65);
      } else {
        this.executeNativeTtsWithFallback(text, token);
      }
      return;
    }

    this.speakViaOnlineAudio(text, token);
  }

  /**
   * 执行浏览器原生 TTS，并应用当前用户设定的朗读语速（this.rate）
   */
  private executeNativeTtsWithFallback(text: string, token: number): void {
    if (!this.hasNativeTtsApi() || token !== this.speakToken) {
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
      utter.rate = this.rate;
      utter.pitch = 1.08;

      if (this.zhLocalVoice) {
        utter.voice = this.zhLocalVoice;
      }

      this.releaseCurrentUtterance();
      this.currentUtterance = utter;

      let started = false;

      const fallbackToOnline = (): void => {
        if (token !== this.speakToken) return;
        this.clearNativeHealthTimer();
        this.releaseCurrentUtterance();
        try {
          synth.cancel();
        } catch {
          // 忽略异常
        }
        this.nativeTtsHealthy = false;
        this.speakViaOnlineAudio(text, token);
      };

      utter.onstart = () => {
        started = true;
        this.clearNativeHealthTimer();
        if (token === this.speakToken && this.currentUtterance === utter) {
          this.deferredBeforeGesture = null;
          this.notifySpeaking(true);
        }
      };

      utter.onend = () => {
        this.clearNativeHealthTimer();
        if (token === this.speakToken && this.currentUtterance === utter) {
          this.releaseCurrentUtterance();
          this.notifySpeaking(false);
        }
      };

      utter.onerror = (ev) => {
        this.clearNativeHealthTimer();
        if (token !== this.speakToken || this.currentUtterance !== utter) {
          return;
        }
        const errCode = ev && typeof ev.error === 'string' ? ev.error : '';
        if (errCode === 'canceled' || errCode === 'interrupted') {
          this.releaseCurrentUtterance();
          this.notifySpeaking(false);
          return;
        }
        fallbackToOnline();
      };

      synth.speak(utter);

      this.clearNativeHealthTimer();
      this.nativeHealthTimer = window.setTimeout(() => {
        this.nativeHealthTimer = null;
        if (token !== this.speakToken || started || this.currentUtterance !== utter) {
          return;
        }
        try {
          if (synth.paused) {
            synth.resume();
          }
          if (!synth.speaking) {
            fallbackToOnline();
          }
        } catch {
          fallbackToOnline();
        }
      }, NATIVE_TTS_HEALTH_TIMEOUT_MS);
    } catch {
      this.nativeTtsHealthy = false;
      this.speakViaOnlineAudio(text, token);
    }
  }

  /**
   * 按中文标点将较长语句切分为短句队列（每段 <= 45 字），保证在线语音流秒级起播且不被截断
   */
  private splitTextIntoChunks(text: string): string[] {
    const cleaned = text.replace(/\s+/g, ' ').trim();
    if (cleaned.length <= 45) {
      return [cleaned];
    }

    const rawParts = cleaned
      .split(/(?<=[。！？!?，,；;])/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const chunks: string[] = [];
    let buffer = '';
    for (const part of rawParts) {
      if ((buffer + part).length <= 45) {
        buffer += part;
      } else {
        if (buffer) chunks.push(buffer);
        buffer = part;
      }
    }
    if (buffer) {
      chunks.push(buffer);
    }
    return chunks.length > 0 ? chunks : [cleaned];
  }

  /**
   * 策略 3：通过共享 HTMLAudioElement 顺序播放多线路在线中文语音流
   */
  private speakViaOnlineAudio(text: string, token: number): void {
    const chunks = this.splitTextIntoChunks(text);
    const playChunkAt = (chunkIdx: number): void => {
      if (token !== this.speakToken) return;
      if (chunkIdx >= chunks.length) {
        this.notifySpeaking(false);
        return;
      }

      const segment = chunks[chunkIdx];
      const totalProviders = ONLINE_TTS_PROVIDERS.length;

      const tryProvider = (attemptOffset: number): void => {
        if (token !== this.speakToken) return;
        if (attemptOffset >= totalProviders) {
          this.notifySpeaking(false);
          return;
        }

        const providerIdx = (this.preferredOnlineIndex + attemptOffset) % totalProviders;
        const url = ONLINE_TTS_PROVIDERS[providerIdx](segment);

        this.playSingleAudioUrl(
          url,
          token,
          () => {
            if (token === this.speakToken) {
              this.preferredOnlineIndex = providerIdx;
              playChunkAt(chunkIdx + 1);
            }
          },
          () => {
            if (token === this.speakToken) {
              tryProvider(attemptOffset + 1);
            }
          }
        );
      };

      tryProvider(0);
    };

    playChunkAt(0);
  }

  /**
   * 使用共享且已解锁的 HTMLAudioElement 播放单段语音 URL，并强制同步当前语速
   */
  private playSingleAudioUrl(
    url: string,
    token: number,
    onDone: () => void,
    onError: () => void
  ): void {
    const audio = this.ensureSharedAudio();
    if (!audio) {
      onError();
      return;
    }

    try {
      this.resetSharedAudioPlayback();
      audio.muted = false;
      audio.volume = 1.0;

      let settled = false;
      const finishError = (): void => {
        if (settled || token !== this.speakToken) return;
        settled = true;
        audio.onplay = null;
        audio.onended = null;
        audio.onerror = null;
        onError();
      };

      audio.onplay = () => {
        if (token === this.speakToken) {
          // 部分安卓内核在加载新 src 后会将 playbackRate 重置为 1.0，在 onplay 时再次强同步
          this.applyAudioRate(audio);
          this.deferredBeforeGesture = null;
          this.notifySpeaking(true);
        }
      };

      audio.onended = () => {
        if (settled || token !== this.speakToken) return;
        settled = true;
        audio.onplay = null;
        audio.onended = null;
        audio.onerror = null;
        onDone();
      };

      audio.onerror = () => {
        finishError();
      };

      audio.src = url;
      this.applyAudioRate(audio);
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          finishError();
        });
      }
    } catch {
      onError();
    }
  }

  private clearNativeHealthTimer(): void {
    if (this.nativeHealthTimer !== null) {
      window.clearTimeout(this.nativeHealthTimer);
      this.nativeHealthTimer = null;
    }
  }

  private clearInternalTimers(): void {
    if (this.pendingSpeakTimer !== null) {
      window.clearTimeout(this.pendingSpeakTimer);
      this.pendingSpeakTimer = null;
    }
    this.clearNativeHealthTimer();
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

