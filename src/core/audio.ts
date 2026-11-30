/**
 * =============================================================================
 * 零依赖 Web Audio API 幼教柔和音效合成引擎（src/core/audio.ts）
 * 设计目标：
 *   1. 完全基于浏览器原生 Web Audio API 实时波形合成，零 MP3/WAV 网络请求，
 *      离线与弱网环境下 0 毫秒延迟触发，彻底杜绝首屏音频加载卡顿。
 *   2. 全套音色专为低龄儿童听觉安全调校：采用温润的木琴正弦波与柔和三角波包络，
 *      限制峰值增益并消除爆音（Click/Pop），杜绝刺耳高频噪音。
 *   3. 完整兼容 iOS Safari / Android Chrome 的“首次用户手势解锁音频”策略，
 *      任何异常环境下自动静默降级，绝不影响核心游戏流程。
 * 本次类型健壮性修复：
 *   - 在 WindowWithWebkitAudio 中显式声明标准 AudioContext 与 webkitAudioContext
 *     可选构造器属性，修复 TypeScript 严格模式下 TS2339 错误。
 *   - 在 ensureContext() 中引入局部变量 audioCtx 执行精准控制流类型收窄，
 *     彻底消除 TS2531（对象可能为 null）编译报错。
 * =============================================================================
 */

type SafeWaveType = 'sine' | 'triangle';

/** 兼容标准浏览器与旧版 Safari（webkit 前缀）的全局音频构造器扩展接口 */
interface WindowWithWebkitAudio extends Window {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
}

class AudioEngineImpl {
  private ctx: AudioContext | null = null;
  private enabled = true;
  private unlockBound = false;

  /**
   * 绑定首次交互音频自动解锁监听
   * iOS Safari 与现代 Chrome 要求必须在用户点击/触摸手势回调中 resume AudioContext
   */
  public init(): void {
    if (this.unlockBound || typeof window === 'undefined') {
      return;
    }
    this.unlockBound = true;

    const unlockHandler = (): void => {
      if (!this.enabled) {
        return;
      }
      const audioCtx = this.ensureContext();
      if (audioCtx && audioCtx.state === 'running') {
        window.removeEventListener('pointerdown', unlockHandler, true);
        window.removeEventListener('keydown', unlockHandler, true);
      }
    };

    window.addEventListener('pointerdown', unlockHandler, true);
    window.addEventListener('keydown', unlockHandler, true);
  }

  /**
   * 切换音效全局开关
   */
  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /**
   * 查询音效是否处于开启状态
   */
  public isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * 惰性创建并唤醒 AudioContext 实例
   * 采用局部变量收窄非空类型，确保在 strictNullChecks 模式下零空指针风险
   */
  private ensureContext(): AudioContext | null {
    if (!this.enabled || typeof window === 'undefined') {
      return null;
    }

    try {
      const win = window as WindowWithWebkitAudio;
      const AudioCtxCtor = win.AudioContext ?? win.webkitAudioContext;
      if (!AudioCtxCtor) {
        return null;
      }

      let audioCtx = this.ctx;
      if (!audioCtx) {
        audioCtx = new AudioCtxCtor();
        this.ctx = audioCtx;
      }

      if (audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => {
          // 自动播放策略未解锁前忽略拒绝，等待下一次手势自动唤醒
        });
      }

      return audioCtx;
    } catch {
      return null;
    }
  }

  /**
   * 底层单音符柔和包络合成器（Attack-Decay 平滑指数包络，消除波形截断杂音）
   * @param freqHz 音符基频（Hz）
   * @param delaySec 相对当前时间的延迟起音秒数
   * @param durationSec 音符总持续秒数
   * @param peakGain 峰值音量（0.0 ~ 0.24，严格控制幼教护耳安全范围）
   * @param waveType 振荡器波形
   */
  private scheduleTone(
    freqHz: number,
    delaySec = 0,
    durationSec = 0.16,
    peakGain = 0.14,
    waveType: SafeWaveType = 'sine'
  ): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }

    try {
      const startAt = ctx.currentTime + Math.max(0, delaySec);
      const stopAt = startAt + Math.max(0.03, durationSec);

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = waveType;
      osc.frequency.setValueAtTime(freqHz, startAt);

      // 采用极短柔和起音 + 指数衰减，模拟真实儿童木琴敲击手感
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(Math.min(0.24, Math.max(0.01, peakGain)), startAt + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, stopAt);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(startAt);
      osc.stop(stopAt + 0.02);

      // 播放完毕后显式断开音频节点，辅助浏览器 GC 回收，杜绝长时间游玩内存堆积
      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch {
          // 忽略重复断开异常
        }
      };
    } catch {
      // 忽略偶发音频调度错误，确保零崩溃
    }
  }

  /** 轻快糖果气泡点击音（加糖、点卡、果冻按钮按下） */
  public pop(): void {
    this.scheduleTone(587.33, 0, 0.085, 0.12, 'sine'); // D5
    this.scheduleTone(880.0, 0.028, 0.095, 0.09, 'sine'); // A5
  }

  /** 柔和减糖/退格音（下行小三度，温和不突兀） */
  public softDown(): void {
    this.scheduleTone(523.25, 0, 0.085, 0.11, 'sine'); // C5
    this.scheduleTone(415.3, 0.045, 0.11, 0.09, 'sine'); // G#4
  }

  /** 满十进一魔法打包上升琶音（C5 -> E5 -> G5 -> C6，强化“变大成盒”听觉仪式感） */
  public magicPack(): void {
    const arpeggio = [523.25, 659.25, 783.99, 1046.5];
    arpeggio.forEach((freq, idx) => {
      this.scheduleTone(freq, idx * 0.072, 0.24, 0.15, 'triangle');
    });
  }

  /** 借一拆十清脆滑落音（A5 -> F5 -> D5 -> C5，强化“拆盒散开”听觉联想） */
  public magicUnpack(): void {
    const cascade = [880.0, 698.46, 587.33, 523.25];
    cascade.forEach((freq, idx) => {
      this.scheduleTone(freq, idx * 0.058, 0.18, 0.13, 'sine');
    });
  }

  /** 单题答对庆祝和弦旋律 */
  public success(): void {
    this.scheduleTone(523.25, 0, 0.13, 0.14, 'triangle'); // C5
    this.scheduleTone(659.25, 0.095, 0.13, 0.14, 'triangle'); // E5
    this.scheduleTone(783.99, 0.19, 0.15, 0.15, 'triangle'); // G5
    this.scheduleTone(1046.5, 0.295, 0.34, 0.17, 'triangle'); // C6
  }

  /** 每 5 题一小轮通关盛大撒花礼盒旋律 */
  public roundClear(): void {
    const melody: Array<[number, number, number]> = [
      [523.25, 0.0, 0.13],
      [659.25, 0.1, 0.13],
      [783.99, 0.2, 0.13],
      [1046.5, 0.3, 0.18],
      [880.0, 0.44, 0.14],
      [1046.5, 0.56, 0.42]
    ];
    melody.forEach(([freq, delay, dur]) => {
      this.scheduleTone(freq, delay, dur, 0.16, 'triangle');
    });
  }

  /** 解锁新贴纸星光闪烁音效 */
  public stickerUnlock(): void {
    const sparkles = [783.99, 987.77, 1174.66, 1567.98];
    sparkles.forEach((freq, idx) => {
      this.scheduleTone(freq, idx * 0.065, 0.22, 0.12, 'sine');
    });
  }

  /** 温和纠错提醒音（绝不使用刺耳警报蜂鸣，类似可爱软弹簧轻震） */
  public gentleHint(): void {
    this.scheduleTone(369.99, 0, 0.13, 0.11, 'sine');
    this.scheduleTone(329.63, 0.11, 0.19, 0.1, 'sine');
  }

  /** 家长安全门长按过程极轻确认滴答音 */
  public subtleTick(): void {
    this.scheduleTone(740.0, 0, 0.045, 0.06, 'sine');
  }
}

export const AudioEngine = new AudioEngineImpl();

