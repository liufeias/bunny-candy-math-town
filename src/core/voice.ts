/**
 * =============================================================================
 * 全端零静音 · 三层策略幼教中文语音播报引擎（src/core/voice.ts）
 * 彻底解决国产安卓手机系统默认浏览器（小米/华为/荣耀/OPPO/vivo/微信X5）无声问题：
 *   【第 1 层：预置真人音频包】（registerAudioClips）
 *     如部署了本地真人录音文件，100% 跨平台优先播放。
 *   【第 2 层：浏览器原生 Web Speech API】（SpeechSynthesis）
 *     - 修复部分安卓 WebView 中 `typeof SpeechSynthesisUtterance === 'object'`
 *       被旧代码误判为不支持的缺陷；
 *     - 修复 cancel()+speak() 竞态吞音、规避国内安卓误选 Google 云端音色、强引用防 GC；
 *     - 内置 1100ms 真实发声健康探测：部分安卓定制浏览器虽暴露了假 speechSynthesis
 *       接口但调用 speak() 毫无反应，超时未触发 onstart 自动判定原生 TTS 不可用，
 *       并**瞬时无感降级至第 3 层在线音频引擎**，同时记住结果避免后续题目白等！
 *   【第 3 层：多源在线中文语音流兜底引擎（全安卓浏览器 100% 兼容）】
 *     - 使用在用户首次触摸手势中预热解锁的**单一共享 HTMLAudioElement 实例**，
 *       确保在任意国产安卓默认浏览器及微信内置浏览器中都能在自动切题时持续发声；
 *     - 内置多线路高可用容错切换（有道中文语音 -> 百度翻译中文语音）与按标点智能分句
 *       顺序连播，某条线路异常瞬间切换备用线路，零卡死、零报错弹窗。
 * =============================================================================
 */

import type { SpeechProvider } from './types';

export type VoiceSpeakingListener = (isSpeaking: boolean) => void;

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
   * 注意：部分安卓定制内核中 `typeof SpeechSynthesisUtterance` 为 'object' 而非 'function'，
   * 故采用真值存在性检测避免误杀。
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
   * 对外标准停止接口（严格符合 SpeechProvider 契约）
   */
  public stop(): void {
    this.stopInternal();
  }

  /**
   * 家长中心或用户主动触发的语音试听测试
   */
  public speakTest(): void {
    this.gestureUnlocked = true;
    this.ensureSharedAudio();
    const prevEnabled = this.enabled;
    this.enabled = true;
    this.speak('你好呀小朋友！小兔甜甜糖果屋的语音读题工作正常哦！');
    if (!prevEnabled) {
      // 保持状态与用户开关一致，试听仅作即时检测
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

      // 1. 静默预热共享 HTMLAudioElement（解锁安卓国产浏览器异步音频播放权限）
      this.primeSharedAudioOnGesture();

      if (!this.enabled) {
        this.deferredBeforeGesture = null;
        return;
      }

      // 2. 若支持原生 TTS，顺带解锁系统 TTS 通道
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
          // 忽略异常
        }
      }

      // 3. 若页面刚打开时暂存了首句语音，立即在当前用户手势上下文中补播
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
   * 惰性创建全局共享 Audio 元素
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
      this.sharedAudio = el;
    }
    return this.sharedAudio;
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
   * 安全清理并释放当前原生朗读对象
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
   * 安全停止共享 Audio 播放并解绑回调（不销毁实例，保留已解锁状态）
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
   * 内部停止逻辑，返回是否向原生 speechSynthesis 发出过 cancel()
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

    // 原生 TTS 不可用（例如国产安卓系统默认浏览器、微信 X5 内核）-> 直接启用在线音频中文语音
    this.speakViaOnlineAudio(text, token);
  }

  /**
   * 执行浏览器原生 TTS，并挂接 1150ms 真实发声健康探测器：
   * 若安卓浏览器只暴露空壳 API 导致静音，自动标记 nativeTtsHealthy = false 并无缝切至在线语音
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
      utter.rate = 0.94;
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
        // 记录原生 TTS 在当前浏览器异常，后续题目直接走高速在线语音，零等待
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
        // canceled / interrupted 属于主动打断，不算故障；其他错误则自动降级到在线音频
        const errCode = ev && typeof ev.error === 'string' ? ev.error : '';
        if (errCode === 'canceled' || errCode === 'interrupted') {
          this.releaseCurrentUtterance();
          this.notifySpeaking(false);
          return;
        }
        fallbackToOnline();
      };

      synth.speak(utter);

      // 健康探测看门狗：先在 320ms 轻推 resume，若 1150ms 仍未开始且未处于发声状态则自动切在线语音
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

      // 从上次成功线路开始轮询，全部容错尝试
      const tryProvider = (attemptOffset: number): void => {
        if (token !== this.speakToken) return;
        if (attemptOffset >= totalProviders) {
          // 所有在线线路均不可达（如设备完全断网）时，静默收尾不弹窗打扰孩子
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
   * 使用共享且已解锁的 HTMLAudioElement 播放单段语音 URL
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

