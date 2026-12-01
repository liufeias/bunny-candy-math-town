/**
 * =============================================================================
 * 全端零静音 · 在线/离线智能自适应三层中文语音播报引擎（src/core/voice.ts）
 * 核心架构与高健壮性设计（v2.3.0 离线单文件智能兼容版）：
 *   【断网纯本地 + 联网自动在线兜底策略】
 *     - 无论运行在服务端部署版还是独立离线单文件版（__OFFLINE_BUILD__），引擎都会
 *       实时感知网络连通态（navigator.onLine）：
 *       1. 断网状态下（offline）：严格屏蔽一切外网语音请求，零 DNS 挂起、零 1150ms
 *          无意义等待，100% 纯本地运行（预置音频 -> 系统原生本地中文 TTS）；
 *       2. 联网状态下（online）：即使打开的是本地离线单文件 .html，若遇到国产安卓
 *          默认浏览器阉割原生 TTS 或静默吞音，依然自动无感降级至多线路在线中文语音，
 *          兼顾“纯离线可用”与“联网全终端有声”。
 *   【全通道统一语速调节能力（0.60x ~ 1.50x）】
 *     - 原生 TTS 通过 `utter.rate` 精准控速；
 *     - HTML5 Audio 通道通过 `VendorPitchAudioCompat` 开启跨浏览器“变速不变调”
 *       （preservesPitch），调慢不低沉、调快不尖锐，保护低龄儿童听觉舒适度。
 *   【全内核兼容加固与本次 TS2304 修复】
 *     - 在当前模块内显式声明模块级编译期常量 `declare const __OFFLINE_BUILD__: boolean | undefined;`，
 *       使其彻底摆脱对外部 `src/vite-env.d.ts` 及 `tsconfig.json` `include/types` 配置的强依赖，
 *       无论外部声明文件是否存在，TypeScript 严格类型检查（`tsc --noEmit`）均 100% 通过且零冲突；
 *       同时辅以 DOM 离线脚本标识 `#offlineAppBundle` 二重探测，确保离线模式识别万无一失。
 *     - 废弃 ES2018 零宽后行断言正则，改用全浏览器原生兼容的分句匹配算法，彻底杜绝
 *       旧版 iOS Safari 与老旧安卓 WebView 在解析离线单文件脚本时出现语法报错。
 * =============================================================================
 */

import { normalizeVoiceRate, VOICE_RATE_CONFIG } from './storage';
import type { SpeechProvider } from './types';

/**
 * 编译期离线构建标志的模块级自包含类型声明
 * 说明：
 *   1. 由 `vite.config.offline.ts` 通过 Vite `define` 在离线打包阶段静态替换为 `true`；
 *   2. 在常规开发与服务端构建中未定义该标识符，运行时通过 `typeof __OFFLINE_BUILD__ === 'boolean'`
 *      安全短路求值，绝不触发 ReferenceError；
 *   3. 声明位于 ES 模块作用域内，既可独立通过 `tsc --noEmit`，亦不会与外部全局 `vite-env.d.ts` 冲突。
 */
declare const __OFFLINE_BUILD__: boolean | undefined;

export type VoiceSpeakingListener = (isSpeaking: boolean) => void;

/**
 * 跨浏览器“变速不变调”属性结构化兼容接口
 * 独立声明不继承 HTMLAudioElement，彻底免疫不同 TypeScript 版本 DOM 库属性冲突
 */
interface VendorPitchAudioCompat {
  preservesPitch?: boolean;
  webkitPreservesPitch?: boolean;
  mozPreservesPitch?: boolean;
}

/** 极短 44 字节合法静音 WAV，用于在首次触摸手势中静默解锁移动端共享 Audio 媒体管道 */
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

/** 原生 TTS 启动健康探测超时（毫秒）：超时无声自动判定为安卓空实现并在联网时切换在线语音 */
const NATIVE_TTS_HEALTH_TIMEOUT_MS = 1150;

/** 在线中文语音多线路 URL 构造器（无 CORS 限制，HTML5 Audio 直接流式播放） */
const ONLINE_TTS_PROVIDERS: ReadonlyArray<(segment: string) => string> = [
  (segment: string) => `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(segment)}&le=zh`,
  (segment: string) =>
    `https://fanyi.baidu.com/gettts?lan=zh&text=${encodeURIComponent(segment)}&spd=4&source=web`
];

/** 语音引擎运行模式（供家长中心状态诊断展示） */
export type ActiveVoiceMode = 'native-tts' | 'online-audio' | 'offline-no-tts' | 'offline-fallback';

/** 实时发声能力检查结果 */
export interface SpeechAvailabilityCheck {
  ok: boolean;
  reason?: string;
}

class VoiceEngineImpl implements SpeechProvider {
  private enabled = true;
  /** 当前全局生效的朗读语速倍速（合法区间 0.60 ~ 1.50，默认 0.95x） */
  private rate: number = VOICE_RATE_CONFIG.defaultRate;
  private zhLocalVoice: SpeechSynthesisVoice | null = null;
  /** 共享且经用户手势预热解锁的 Audio 单例（解决安卓异步自动切题无法播放音频） */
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

        // 严格优先筛选本地离线中文语音，避免国内安卓设备误选无法连通的 Google 云端语音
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
   * 判断当前运行产物是否为独立离线单文件构建版本
   * 双重检测保障：优先读取编译期静态注入的 `__OFFLINE_BUILD__`，并辅以离线内联脚本 DOM 标识兜底
   */
  public isOfflineBuild(): boolean {
    if (typeof __OFFLINE_BUILD__ === 'boolean' && __OFFLINE_BUILD__) {
      return true;
    }
    if (typeof document !== 'undefined' && document.getElementById('offlineAppBundle') !== null) {
      return true;
    }
    return false;
  }

  /**
   * 实时探测设备当前是否处于联网状态（仅当浏览器明确报告 offline 时返回 false）
   */
  public isNetworkOnline(): boolean {
    if (typeof navigator === 'undefined') {
      return true;
    }
    return navigator.onLine !== false;
  }

  /**
   * 宽容检测浏览器是否暴露原生 Web SpeechSynthesis API
   * 说明：部分安卓定制内核中 `typeof SpeechSynthesisUtterance` 为 'object'，故采用存在性判断防误杀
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
   * 检测当前时刻是否可以正常发声（综合考量原生 TTS 健康度、联网态与 HTML5 Audio 能力）
   */
  public canSpeakRightNow(): SpeechAvailabilityCheck {
    if (this.nativeTtsHealthy && this.hasNativeTtsApi()) {
      return { ok: true };
    }
    if (typeof Audio !== 'undefined' && this.isNetworkOnline()) {
      return { ok: true };
    }
    if (!this.isNetworkOnline()) {
      return {
        ok: false,
        reason: '当前处于断网状态且浏览器未提供本地中文语音，连网或改用 Chrome / Edge 即可朗读'
      };
    }
    return {
      ok: false,
      reason: '当前设备暂不支持音频播放，请检查系统媒体音量或换用系统浏览器'
    };
  }

  /**
   * 返回当前实际生效的语音引擎类型与中文状态描述（供家长控制中心展示）
   */
  public getEngineDiagnostics(): { mode: ActiveVoiceMode; label: string } {
    if (this.nativeTtsHealthy && this.hasNativeTtsApi()) {
      const localLabel = this.zhLocalVoice
        ? `系统本地中文语音（${this.zhLocalVoice.name}）`
        : '系统默认本地中文语音引擎';
      return {
        mode: 'native-tts',
        label: this.isNetworkOnline() ? localLabel : `${localLabel} · 纯离线运行`
      };
    }
    if (typeof Audio !== 'undefined') {
      if (this.isNetworkOnline()) {
        return {
          mode: 'online-audio',
          label: '安卓兼容高清在线语音（联网自动兜底中）'
        };
      }
      return {
        mode: 'offline-no-tts',
        label: '已断网 · 当前浏览器未提供本地中文语音（连网后自动恢复）'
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
   * 安全释放当前原生朗读实例并解绑事件回调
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
   * 统一语音播报总入口（三层策略自动择优；断网纯本地零外联，联网自动兜底在线中文语音）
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

    // 策略 2 & 3：优先本地原生 TTS；断网严禁外联，联网时自动启用在线中文音频兜底
    this.dispatchTtsChain(cleanText, currentToken, didCancelNative);
  }

  /**
   * 调度策略 2（本地原生 TTS）与策略 3（仅联网时启用的在线中文语音兜底）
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

    // 原生 TTS 不可用：若设备当前联网则自动无缝启用在线中文语音；若彻底断网则静默跳过零外联
    if (this.isNetworkOnline()) {
      this.speakViaOnlineAudio(text, token);
    } else {
      this.notifySpeaking(false);
    }
  }

  /**
   * 执行浏览器原生 TTS，并挂接真实发声健康探测：
   * 仅当设备处于联网状态时才向第 3 层在线语音降级，断网环境下绝不发起无效外网请求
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

      const handleNativeUnavailable = (): void => {
        if (token !== this.speakToken) return;
        this.clearNativeHealthTimer();
        this.releaseCurrentUtterance();
        try {
          synth.cancel();
        } catch {
          // 忽略异常
        }
        this.nativeTtsHealthy = false;
        if (this.isNetworkOnline()) {
          this.speakViaOnlineAudio(text, token);
        } else {
          this.notifySpeaking(false);
        }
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
        handleNativeUnavailable();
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
            handleNativeUnavailable();
          }
        } catch {
          handleNativeUnavailable();
        }
      }, NATIVE_TTS_HEALTH_TIMEOUT_MS);
    } catch {
      this.nativeTtsHealthy = false;
      if (this.isNetworkOnline()) {
        this.speakViaOnlineAudio(text, token);
      } else {
        this.notifySpeaking(false);
      }
    }
  }

  /**
   * 按中文标点将较长语句切分为短句队列（每段 <= 45 字）
   * 采用无零宽后行断言的通用正则，100% 兼容所有桌面浏览器、旧版 iOS Safari 与国产安卓 WebView
   */
  private splitTextIntoChunks(text: string): string[] {
    const cleaned = text.replace(/\s+/g, ' ').trim();
    if (cleaned.length <= 45) {
      return [cleaned];
    }

    const matched = cleaned.match(/[^。！？!?，,；;]+[。！？!?，,；;]*/g);
    const rawParts = (matched ?? [cleaned]).map((s) => s.trim()).filter((s) => s.length > 0);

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
   * 策略 3：仅在设备联网时通过共享 HTMLAudioElement 顺序播放多线路在线中文语音流
   */
  private speakViaOnlineAudio(text: string, token: number): void {
    if (!this.isNetworkOnline()) {
      this.notifySpeaking(false);
      return;
    }

    const chunks = this.splitTextIntoChunks(text);
    const playChunkAt = (chunkIdx: number): void => {
      if (token !== this.speakToken) return;
      if (chunkIdx >= chunks.length || !this.isNetworkOnline()) {
        this.notifySpeaking(false);
        return;
      }

      const segment = chunks[chunkIdx];
      const totalProviders = ONLINE_TTS_PROVIDERS.length;

      const tryProvider = (attemptOffset: number): void => {
        if (token !== this.speakToken) return;
        if (attemptOffset >= totalProviders || !this.isNetworkOnline()) {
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

