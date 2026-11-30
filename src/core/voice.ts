/**
 * =============================================================================
 * 策略化幼教中文语音播报引擎（src/core/voice.ts）
 * 设计目标：
 *   1. 实现标准 SpeechProvider 接口：默认调用浏览器原生中文女声 TTS 自动读题，
 *      解放一年级小女孩识字压力，专注思考数学概念。
 *   2. 预留“真人录制音频包”无缝扩展通道（registerAudioClips）：未来只需配置
 *      clipKey -> mp3/ogg 地址映射，引擎将优先播放真人配音，加载失败自动无缝
 *      降级至浏览器中文语音合成，业务关卡零改造。
 *   3. 内置播放队列防堆积机制与朗读状态通知（setStateListener），实时驱动舞台上
 *      小兔主角的“说话动耳朵”同步微动画。
 * =============================================================================
 */

import type { SpeechProvider } from './types';

export type VoiceSpeakingListener = (isSpeaking: boolean) => void;

class VoiceEngineImpl implements SpeechProvider {
  private enabled = true;
  private zhVoice: SpeechSynthesisVoice | null = null;
  private activeAudioEl: HTMLAudioElement | null = null;
  private clipManifest: Record<string, string> = {};
  private stateListeners = new Set<VoiceSpeakingListener>();
  private initialized = false;
  /** 递增序号用于丢弃过期回调，防止连续打断读题时误将正在说话的状态置为 false */
  private speakToken = 0;

  /**
   * 初始化语音引擎并探测最佳中文幼教声线
   */
  public init(): void {
    if (this.initialized || typeof window === 'undefined') {
      return;
    }
    this.initialized = true;

    if (!('speechSynthesis' in window)) {
      return;
    }

    const pickBestChineseVoice = (): void => {
      try {
        const voices = window.speechSynthesis.getVoices() || [];
        if (voices.length === 0) {
          return;
        }
        // 优先挑选亲切自然、咬字清晰的大陆普通话女声（覆盖 Windows / macOS / iOS / Android）
        this.zhVoice =
          voices.find(
            (v) =>
              /zh[-_]CN/i.test(v.lang) &&
              /Xiaoxiao|Ting-?Ting|Meijia|Huihui|Yaoyao|Yating|Google/i.test(v.name)
          ) ??
          voices.find((v) => /zh[-_]CN/i.test(v.lang)) ??
          voices.find((v) => /^zh/i.test(v.lang)) ??
          null;
      } catch {
        this.zhVoice = null;
      }
    };

    pickBestChineseVoice();
    if (typeof window.speechSynthesis.onvoiceschanged !== 'undefined') {
      window.speechSynthesis.onvoiceschanged = pickBestChineseVoice;
    }
  }

  /**
   * 预留扩展接口：注册真人录制音频包映射表（例如 { 's1_pack_ten': './audio/pack_ten.mp3' }）
   */
  public registerAudioClips(manifest: Record<string, string>): void {
    this.clipManifest = { ...this.clipManifest, ...manifest };
  }

  /**
   * 订阅语音朗读开始/结束状态（用于同步驱动小兔主角的说话表情动画）
   * @returns 取消订阅函数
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
   * 立即中断当前所有正在播放或排队的语音
   */
  public stop(): void {
    this.speakToken += 1;

    if (this.activeAudioEl) {
      try {
        this.activeAudioEl.pause();
        this.activeAudioEl.currentTime = 0;
        this.activeAudioEl.onended = null;
        this.activeAudioEl.onerror = null;
      } catch {
        // 忽略音频元素状态异常
      }
      this.activeAudioEl = null;
    }

    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    } catch {
      // 忽略取消异常
    }

    this.notifySpeaking(false);
  }

  /**
   * 朗读幼教引导语或题目内容
   * @param text 待朗读的中文文本
   * @param audioClipKey 可选真人配音键值；若已注册对应音频则优先播放真人音频
   */
  public speak(text: string, audioClipKey?: string): void {
    const cleanText = String(text || '').trim();
    if (!this.enabled || cleanText.length === 0) {
      return;
    }

    // 每次新播报前先打断旧队列，防止儿童连点按钮导致语音排长队延迟
    this.stop();
    const currentToken = this.speakToken;

    // 策略 1：优先尝试真人录制音频包（若已注册）
    if (audioClipKey && this.clipManifest[audioClipKey]) {
      const clipUrl = this.clipManifest[audioClipKey];
      const played = this.tryPlayAudioClip(clipUrl, currentToken, () => {
        // 真人音频播放失败时无缝回退到浏览器 TTS
        if (currentToken === this.speakToken) {
          this.speakWithBrowserTts(cleanText, currentToken);
        }
      });
      if (played) {
        return;
      }
    }

    // 策略 2：默认使用浏览器原生中文语音合成
    this.speakWithBrowserTts(cleanText, currentToken);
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

  /**
   * 使用 Web Speech API 合成中文幼教语音
   */
  private speakWithBrowserTts(text: string, token: number): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return;
    }

    try {
      const synth = window.speechSynthesis;
      // 规避部分 Chromium 内核偶发暂停锁死问题
      if (synth.paused) {
        synth.resume();
      }

      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'zh-CN';
      utter.rate = 0.92; // 略慢于成人语速，确保一年级孩子听清每个关键词
      utter.pitch = 1.12; // 亲切温柔音色
      if (this.zhVoice) {
        utter.voice = this.zhVoice;
      }

      utter.onstart = () => {
        if (token === this.speakToken) {
          this.notifySpeaking(true);
        }
      };

      utter.onend = () => {
        if (token === this.speakToken) {
          this.notifySpeaking(false);
        }
      };

      utter.onerror = () => {
        if (token === this.speakToken) {
          this.notifySpeaking(false);
        }
      };

      synth.speak(utter);
    } catch {
      this.notifySpeaking(false);
    }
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

