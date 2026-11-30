/**
 * =============================================================================
 * 第 4 关控制器：摘掉魔法镜（src/modules/place-value/stage4-exam.ts）
 * 本次修复与体验优化：
 *   1. 彻底修复错误提示条一直停留不消失的 Bug：
 *      引入受托管的 feedbackTimerId，答错提示在 3.6 秒后自动消失，且支持点击提示条
 *      立即关闭，并在输入任意数字、点击退格、切换填空槽或打开魔法透视镜时即时收起。
 *   2. 配合全新 6×2（横屏）/ 4×3（竖屏）满格对称儿童软键盘与增大后的试卷字号，
 *      彻底消灭截图中数字键错位留白与字偏小的问题。
 *   3. 保持连对 5 题自动褪色黑白试卷、悬浮水晶魔法透视镜与全局单例键盘调度完整无损。
 * =============================================================================
 */

import { AudioEngine } from '../../core/audio';
import { KeyboardDispatcher } from '../../core/kid-guard';
import { StorageEngine } from '../../core/storage';
import type { StageController, StageRuntimeContext } from '../../core/types';
import { ConfettiEngine, ScopedTimerManager } from '../../core/utils';
import { VoiceEngine } from '../../core/voice';
import { hudIconSvg, singleCandySvg, tenBoxSvg } from '../../ui/svg-factory';
import { PlaceValueQuestionFactory, type Stage4Question } from './questions';

/** 黑白试卷手动锁定状态在本地存档中的键名 */
const BW_FORCED_FLAG_KEY = 'place-value:stage4-bw-forced';

/** 连对自动褪色进入黑白试卷模式所需的连胜题数 */
const AUTO_BW_STREAK_THRESHOLD = 5;

/** 纠错提示条自动消失时长（毫秒） */
const HINT_AUTO_HIDE_MS = 3600;

export class Stage4ExamController implements StageController {
  private ctx: StageRuntimeContext | null = null;
  private readonly timers = new ScopedTimerManager();
  private readonly questionFactory = new PlaceValueQuestionFactory();

  private currentQuestion: Stage4Question | null = null;
  private userInputs: string[] = [];
  private activeBlank = 0;
  private streak = 0;
  private mirrorVisible = false;
  private solved = false;
  private feedbackTimerId: number | null = null;

  public mount(ctx: StageRuntimeContext): void {
    this.unmount();
    this.ctx = ctx;
    this.streak = 0;
    this.nextQuestion();
  }

  public unmount(): void {
    this.clearFeedbackTimer();
    this.timers.clearAll();
    KeyboardDispatcher.clearStageHandler();
    this.solved = false;
    this.mirrorVisible = false;
    this.currentQuestion = null;
    this.ctx = null;
  }

  private isBwModeActive(): boolean {
    const manualForced = StorageEngine.getModuleFlag(BW_FORCED_FLAG_KEY, false);
    return manualForced || this.streak >= AUTO_BW_STREAK_THRESHOLD;
  }

  private nextQuestion(): void {
    if (!this.ctx) return;
    this.clearFeedbackTimer();
    this.timers.clearAll();

    this.solved = false;
    this.mirrorVisible = false;
    this.currentQuestion = this.questionFactory.createStage4Question(this.ctx.difficultyId);
    this.userInputs = new Array<string>(this.currentQuestion.answers.length).fill('');
    this.activeBlank = 0;

    this.render();
    this.ctx.setReplaySpeech(this.currentQuestion.speech);
    VoiceEngine.speak(this.currentQuestion.speech);
  }

  private render(): void {
    if (!this.ctx || !this.currentQuestion) return;

    const q = this.currentQuestion;
    const bwActive = this.isBwModeActive();

    const sentenceHtml = q.segments
      .map((seg) => {
        if (seg.kind === 'blank') {
          const activeCls = seg.blankIndex === this.activeBlank ? 'is-active' : '';
          const val = this.userInputs[seg.blankIndex] ?? '';
          return `<button type="button" class="blank-slot ${activeCls}" data-bidx="${seg.blankIndex}" id="s4Blank${seg.blankIndex}" aria-label="第${seg.blankIndex + 1}空">${val}</button>`;
        }
        if (seg.anchorClass) {
          return `<span class="${seg.anchorClass}">${seg.text}</span>`;
        }
        return seg.text;
      })
      .join('');

    this.ctx.mountEl.innerHTML = `
      <div class="stage-workspace">
        <div class="stage4-topbar">
          <div class="streak-pill">
            <span>连对 <strong>${this.streak}</strong> 题</span>
            <span style="opacity:0.85;">
              ${bwActive ? '· 黑白试卷高手模式' : `· 连对 ${AUTO_BW_STREAK_THRESHOLD} 题摘掉颜色`}
            </span>
          </div>

          <div style="display:flex; align-items:center; gap:8px;">
            <button type="button" id="s4MirrorBtn" class="jelly-btn jelly-sm jelly-amber" title="想不出来时点我打开糖果房透视提示">
              ${hudIconSvg('wand')}
              <span>魔法透视镜</span>
            </button>
            <button type="button" id="s4ToggleBwBtn" class="jelly-btn jelly-sm jelly-soft">
              ${bwActive ? '恢复双色' : '黑白试卷'}
            </button>
          </div>
        </div>

        <div id="s4QuestionCard" class="paper-card ${bwActive ? 'mode-bw' : ''}">
          <div>${sentenceHtml}</div>
        </div>

        <div class="kid-numpad" id="s4Numpad" aria-label="数字输入软键盘">
          ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 0]
            .map((d) => `<button type="button" class="numpad-key" data-digit="${d}">${d}</button>`)
            .join('')}
          <button type="button" class="numpad-key key-back" data-act="back">退格</button>
          <button type="button" class="numpad-key key-submit" data-act="submit">交卷检查</button>
        </div>

        <div id="s4MirrorBackdrop" class="mirror-backdrop ${this.mirrorVisible ? 'show' : ''}" role="dialog" aria-label="魔法透视镜提示">
          <div class="mirror-crystal-card">
            <div class="mirror-head">
              <span class="mirror-title">魔法透视镜 · 看看糖果房找答案</span>
              <button type="button" id="s4MirrorCloseBtn" class="hud-icon-btn">收起去答题</button>
            </div>
            ${this.buildMirrorContentHtml(q)}
          </div>
        </div>

        <div id="s4Feedback" class="stage-feedback-float" role="status" title="点击可立即关闭提示"></div>
      </div>
    `;

    this.bindEvents();
  }

  private bindEvents(): void {
    if (!this.currentQuestion) return;
    const q = this.currentQuestion;

    this.getEl('s4Feedback')?.addEventListener('click', () => {
      this.hideFeedback();
    });

    this.getEl('s4MirrorBtn')?.addEventListener('click', () => {
      AudioEngine.pop();
      this.hideFeedback();
      this.setMirrorVisible(true);
      VoiceEngine.speak('魔法透视镜打开啦！看一看糖果房和数字小火车，自己找出答案吧！');
    });

    this.getEl('s4MirrorCloseBtn')?.addEventListener('click', () => {
      AudioEngine.pop();
      this.setMirrorVisible(false);
    });

    this.getEl('s4MirrorBackdrop')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) {
        AudioEngine.pop();
        this.setMirrorVisible(false);
      }
    });

    this.getEl('s4ToggleBwBtn')?.addEventListener('click', () => {
      AudioEngine.pop();
      this.hideFeedback();
      if (this.isBwModeActive()) {
        StorageEngine.setModuleFlag(BW_FORCED_FLAG_KEY, false);
        this.streak = Math.min(this.streak, AUTO_BW_STREAK_THRESHOLD - 1);
      } else {
        StorageEngine.setModuleFlag(BW_FORCED_FLAG_KEY, true);
      }
      this.render();
    });

    for (let i = 0; i < q.answers.length; i += 1) {
      this.getEl(`s4Blank${i}`)?.addEventListener('click', () => {
        if (this.solved) return;
        AudioEngine.pop();
        this.hideFeedback();
        this.activeBlank = i;
        this.refreshBlanks();
      });
    }

    this.getEl('s4Numpad')?.addEventListener('click', (e) => {
      const btn = e.target instanceof Element ? e.target.closest('button') : null;
      if (!btn || this.solved) return;

      const digit = btn.getAttribute('data-digit');
      const act = btn.getAttribute('data-act');
      if (digit !== null) {
        this.handleDigitInput(digit);
      } else if (act === 'back') {
        this.handleBackspace();
      } else if (act === 'submit') {
        this.handleSubmit();
      }
    });

    KeyboardDispatcher.setStageHandler((action) => {
      if (this.solved || !this.currentQuestion) return;

      if (this.mirrorVisible && (action.type === 'digit' || action.type === 'backspace')) {
        this.setMirrorVisible(false);
      }

      if (action.type === 'digit') {
        this.handleDigitInput(action.digit);
      } else if (action.type === 'backspace') {
        this.handleBackspace();
      } else if (action.type === 'enter') {
        if (this.mirrorVisible) {
          this.setMirrorVisible(false);
        } else {
          this.handleSubmit();
        }
      } else if (action.type === 'tab') {
        this.activeBlank = (this.activeBlank + 1) % this.currentQuestion.answers.length;
        this.refreshBlanks();
      }
    });
  }

  private buildMirrorContentHtml(q: Stage4Question): string {
    const n = q.targetNumber;
    const tens = Math.floor(n / 10);
    const ones = n % 10;

    const boxesHtml = Array.from(
      { length: tens },
      () => `<span style="display:inline-block; width:56px; height:40px; margin:2px;">${tenBoxSvg()}</span>`
    ).join('');

    const candiesHtml =
      ones === 0
        ? '<span style="color:#94a3b8; font-size:13px; font-weight:800;">空空的（0 颗散糖）</span>'
        : Array.from(
            { length: ones },
            (_v, i) => `<span style="display:inline-block; width:34px; height:30px; margin:1px;">${singleCandySvg(i)}</span>`
          ).join('');

    let trainHtml = '';
    if (q.showTrainInMirror) {
      const cars = [n - 2, n - 1, n, n + 1, n + 2].filter((x) => x >= 0);
      trainHtml = `
        <div class="mirror-train">
          <span style="font-size:12.5px; font-weight:800; color:#64748b;">小数字在前 ←</span>
          ${cars
            .map((val) => `<span class="train-car ${val === n ? 'is-target' : ''}">${val}</span>`)
            .join('')}
          <span style="font-size:12.5px; font-weight:800; color:#64748b;">→ 大数字在后</span>
        </div>
      `;
    }

    const subtitle = q.showCombinedInMirror
      ? `数字 <strong style="color:#db2777;">${n}</strong> 住在糖果屋里的样子：`
      : `左边住着 <strong>${tens} 大盒</strong>，右边住着 <strong>${ones} 颗散糖</strong>，合起来读作什么呢？`;

    return `
      <div style="font-size:13.5px; font-weight:800; color:#475569; text-align:center; margin-bottom:10px;">
        ${subtitle}
      </div>
      <div class="mirror-rooms">
        <div class="mirror-room-box m-tens">
          <div style="font-size:13px; font-weight:900; color:var(--tens-700); margin-bottom:6px;">
            左房 · 十位（${tens} 盒）
          </div>
          <div style="display:flex; flex-wrap:wrap; justify-content:center; align-items:center;">
            ${boxesHtml}
          </div>
        </div>
        <div class="mirror-room-box m-ones">
          <div style="font-size:13px; font-weight:900; color:var(--ones-700); margin-bottom:6px;">
            右房 · 个位（${ones} 颗）
          </div>
          <div style="display:flex; flex-wrap:wrap; justify-content:center; align-items:center;">
            ${candiesHtml}
          </div>
        </div>
      </div>
      ${trainHtml}
    `;
  }

  private handleDigitInput(digit: string): void {
    if (!this.currentQuestion || this.solved) return;
    AudioEngine.pop();
    this.hideFeedback();

    const expectedLen = Math.max(1, this.currentQuestion.answers[this.activeBlank].length);
    const cur = this.userInputs[this.activeBlank] ?? '';
    const next = (cur + digit).slice(-expectedLen);
    this.userInputs[this.activeBlank] = next;

    if (next.length >= expectedLen && this.activeBlank < this.currentQuestion.answers.length - 1) {
      this.activeBlank += 1;
    }
    this.refreshBlanks();
  }

  private handleBackspace(): void {
    if (!this.currentQuestion || this.solved) return;
    AudioEngine.softDown();
    this.hideFeedback();

    const cur = this.userInputs[this.activeBlank] ?? '';
    if (cur.length > 0) {
      this.userInputs[this.activeBlank] = cur.slice(0, -1);
    } else if (this.activeBlank > 0) {
      this.activeBlank -= 1;
    }
    this.refreshBlanks();
  }

  private refreshBlanks(): void {
    if (!this.currentQuestion) return;
    for (let i = 0; i < this.currentQuestion.answers.length; i += 1) {
      const slot = this.getEl(`s4Blank${i}`);
      if (!slot) continue;
      slot.textContent = this.userInputs[i] ?? '';
      slot.classList.toggle('is-active', i === this.activeBlank);
      slot.classList.remove('is-ok', 'is-retry');
    }
  }

  private handleSubmit(): void {
    if (!this.ctx || !this.currentQuestion || this.solved) return;

    const q = this.currentQuestion;
    const { blankOk, allOk } = this.questionFactory.gradeStage4(q, this.userInputs);

    blankOk.forEach((ok, idx) => {
      const slot = this.getEl(`s4Blank${idx}`);
      if (slot) {
        slot.classList.add(ok ? 'is-ok' : 'is-retry');
      }
    });

    if (allOk) {
      this.solved = true;
      const wasBwBefore = this.isBwModeActive();
      this.streak += 1;
      const justUnlockedBw = !wasBwBefore && this.streak >= AUTO_BW_STREAK_THRESHOLD;

      this.ctx.recordSkill(q.skillKey, true);
      AudioEngine.success();
      ConfettiEngine.burst(40);
      this.ctx.rewardStar(1);

      if (justUnlockedBw) {
        this.showFeedback('ok', '哇！连对 5 题啦！下一题摘掉颜色提示，挑战真正黑白试卷！', 1850);
        VoiceEngine.speak('哇，连续答对5题啦！你真厉害，下一题我们挑战真正的黑白试卷吧！');
      } else {
        this.showFeedback('ok', '完全正确！你已经是数学小达人啦，奖励 1 颗小星星！', 1850);
        VoiceEngine.speak('完全正确！太棒啦，奖励一颗小星星！');
      }

      this.ctx.advanceRoundProgress();
      this.timers.setTimeout(() => this.nextQuestion(), 1950);
    } else {
      this.streak = 0;
      this.ctx.recordSkill(q.skillKey, false);
      AudioEngine.gentleHint();

      const firstWrongIdx = blankOk.indexOf(false);
      if (firstWrongIdx !== -1) {
        this.activeBlank = firstWrongIdx;
      }

      this.showFeedback(
        'hint',
        '黄色小框再想一想哦～ 魔法透视镜已为你打开，看一眼糖果房就能改对啦！',
        HINT_AUTO_HIDE_MS
      );
      VoiceEngine.speak('黄色的小框再想一想哦，我帮你打开了魔法透视镜，看一看糖果房，自己改对它吧！');

      this.timers.setTimeout(() => {
        if (!this.solved) {
          this.setMirrorVisible(true);
        }
      }, 650);
    }
  }

  private setMirrorVisible(visible: boolean): void {
    this.mirrorVisible = visible;
    const backdrop = this.getEl('s4MirrorBackdrop');
    if (backdrop) {
      backdrop.classList.toggle('show', visible);
    }
  }

  /**
   * 展示带自动超时消失与手动点击关闭能力的悬浮提示条
   */
  private showFeedback(kind: 'ok' | 'hint', text: string, autoHideMs = HINT_AUTO_HIDE_MS): void {
    this.clearFeedbackTimer();
    const el = this.getEl('s4Feedback');
    if (!el) return;

    el.className = `stage-feedback-float show is-${kind}`;
    el.innerHTML = '';

    const textSpan = document.createElement('span');
    textSpan.textContent = text;
    el.appendChild(textSpan);

    if (kind === 'hint') {
      const closeChip = document.createElement('span');
      closeChip.className = 'feedback-close-chip';
      closeChip.setAttribute('aria-hidden', 'true');
      closeChip.textContent = '×';
      el.appendChild(closeChip);
    }

    if (autoHideMs > 0) {
      this.feedbackTimerId = this.timers.setTimeout(() => {
        this.feedbackTimerId = null;
        this.hideFeedback();
      }, autoHideMs);
    }
  }

  private hideFeedback(): void {
    this.clearFeedbackTimer();
    const el = this.getEl('s4Feedback');
    if (el) {
      el.className = 'stage-feedback-float';
      el.textContent = '';
    }
  }

  private clearFeedbackTimer(): void {
    if (this.feedbackTimerId !== null) {
      this.timers.clearTimeout(this.feedbackTimerId);
      this.feedbackTimerId = null;
    }
  }

  private getEl<T extends HTMLElement = HTMLElement>(id: string): T | null {
    return this.ctx ? (this.ctx.mountEl.querySelector(`#${id}`) as T | null) : null;
  }
}

