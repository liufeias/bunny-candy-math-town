/**
 * =============================================================================
 * 第 2 关控制器：糖果店接单（src/modules/place-value/stage2-shop.ts）
 * 本次修复与体验优化：
 *   1. 彻底修复“错误提示出现后一直不消失”的 Bug：
 *      引入受托管的 feedbackTimerId，纠错提示在 3.8 秒后自动平滑淡出隐藏，
 *      同时支持孩子轻点提示条立即关闭，且操作任意加减/数字键时即时收起提示。
 *   2. 结合全新定位的上方安全区悬浮提示，彻底不再遮挡左房底部的“-1盒 / +1盒”按钮。
 *   3. 顶部小动物对话条支持直接点击重听语音，方便低龄儿童随时再听一遍题目。
 *   4. 保留完整的满十打包飞盒、借一拆十飞盒、双向建构与单例键盘输入能力。
 * =============================================================================
 */

import { AudioEngine } from '../../core/audio';
import { KeyboardDispatcher } from '../../core/kid-guard';
import { CUSTOMER_CATALOG } from '../../core/storage';
import type {
  CharacterMood,
  CustomerProfile,
  StageController,
  StageRuntimeContext
} from '../../core/types';
import {
  clearAllFlyers,
  ConfettiEngine,
  flyBoxBetween,
  ScopedTimerManager
} from '../../core/utils';
import { VoiceEngine } from '../../core/voice';
import {
  animalSvg,
  miniBoxIconSvg,
  miniCandyIconSvg,
  singleCandySvg,
  tenBoxSvg
} from '../../ui/svg-factory';
import { PlaceValueQuestionFactory } from './questions';

type ShopOrderMode = 'pack' | 'read';

/** 纠错提示条默认自动消失时长（毫秒） */
const HINT_AUTO_HIDE_MS = 3800;

export class Stage2ShopController implements StageController {
  private ctx: StageRuntimeContext | null = null;
  private readonly timers = new ScopedTimerManager();
  private readonly questionFactory = new PlaceValueQuestionFactory();

  private orderCounter = 0;
  private mode: ShopOrderMode = 'pack';
  private targetNumber = 14;
  private customer: CustomerProfile = CUSTOMER_CATALOG[0];

  // 模式 A（装货）状态
  private tens = 0;
  private ones = 0;
  private isAnimating = false;

  // 模式 B（写数）状态：[几个十, 几个一, 合起来是多少]
  private readInputs: [string, string, string] = ['', '', ''];
  private activeReadSlot = 0;

  private solved = false;
  private currentMood: CharacterMood = 'idle';
  private currentOrderSpeech = '';
  private feedbackTimerId: number | null = null;
  private unsubVoice: (() => void) | null = null;

  public mount(ctx: StageRuntimeContext): void {
    this.unmount();
    this.ctx = ctx;
    this.orderCounter = 0;

    this.unsubVoice = VoiceEngine.subscribeSpeakingState((speaking) => {
      if (this.currentMood === 'happy' || this.currentMood === 'think') {
        return;
      }
      this.setCharacterMood(speaking ? 'talk' : 'idle');
    });

    this.startNextOrder();
  }

  public unmount(): void {
    this.clearFeedbackTimer();
    this.timers.clearAll();
    clearAllFlyers();
    KeyboardDispatcher.clearStageHandler();
    if (this.unsubVoice) {
      this.unsubVoice();
      this.unsubVoice = null;
    }
    this.isAnimating = false;
    this.solved = false;
    this.ctx = null;
  }

  /**
   * 切换至下一位小动物顾客的新订单
   */
  private startNextOrder(): void {
    if (!this.ctx) return;
    this.clearFeedbackTimer();
    this.timers.clearAll();
    clearAllFlyers();
    KeyboardDispatcher.clearStageHandler();

    this.solved = false;
    this.isAnimating = false;
    this.currentMood = 'idle';
    this.customer = CUSTOMER_CATALOG[this.orderCounter % CUSTOMER_CATALOG.length];
    this.mode = this.orderCounter % 2 === 0 ? 'pack' : 'read';

    const diff = this.ctx.difficultyId;
    if (this.orderCounter % 5 === 3 && diff === '11-20') {
      this.targetNumber = 20;
    } else {
      this.targetNumber = this.questionFactory.pickSmartNumber(diff);
    }

    if (this.mode === 'pack') {
      this.tens = 0;
      this.ones = 0;
      this.renderPackMode();
    } else {
      this.tens = Math.floor(this.targetNumber / 10);
      this.ones = this.targetNumber % 10;
      this.readInputs = ['', '', ''];
      this.activeReadSlot = 0;
      this.renderReadMode();
    }
  }

  /* =========================================================================
     模式 A：看数装货（就近加减 + 满十打包飞盒 + 借一拆十飞盒）
     ========================================================================= */
  private renderPackMode(): void {
    if (!this.ctx) return;

    this.ctx.mountEl.innerHTML = `
      <div class="stage-workspace">
        <div class="guide-strip is-clickable" id="s2GuideStrip" title="点我可以再听一遍题目">
          <div class="guide-character char-mood-idle" id="s2CharAvatar">
            ${animalSvg(this.customer.id, 44, 'idle')}
          </div>
          <div class="guide-bubble">
            <div class="guide-bubble-text">
              ${this.customer.name}想买 <span class="order-target-pill">${this.targetNumber}</span> 颗糖，快装进左右房间吧！
            </div>
            <button type="button" id="s2SubmitPack" class="jelly-btn jelly-sm jelly-green">
              交货给${this.customer.name.slice(0, 2)}
            </button>
          </div>
        </div>

        <div class="candy-house-shell">
          <div class="candy-awning-roof">
            <div class="candy-doorplate-hang" aria-label="目标订单数字">
              <span class="doorplate-num" style="color:var(--pink-600);">${this.targetNumber}</span>
            </div>
          </div>

          <div class="candy-rooms-pair">
            <section class="candy-room candy-room-tens" id="s2RoomTens">
              <div class="candy-room-head">
                <span class="candy-room-title">左房 · 十位房</span>
                <span class="candy-room-tag">放整盒</span>
              </div>
              <div class="candy-shelf" id="s2ShelfTens"></div>
              <div class="room-bottom-dock">
                <div class="room-digit-badge">
                  <span style="color:var(--tens-700);">已装</span>
                  <span class="room-digit-pill" id="s2CountTens">0</span>
                  <span style="color:var(--tens-700);">盒</span>
                </div>
                <div class="room-local-controls">
                  <button type="button" id="s2SubBox" class="jelly-btn jelly-soft room-step-btn" aria-label="减少1盒">
                    −1盒
                  </button>
                  <button type="button" id="s2AddBox" class="jelly-btn jelly-orange room-step-btn" aria-label="增加1盒">
                    ${miniBoxIconSvg()}<span>+</span>
                  </button>
                </div>
              </div>
            </section>

            <section class="candy-room candy-room-ones" id="s2RoomOnes">
              <div class="candy-room-head">
                <span class="candy-room-title">右房 · 个位房</span>
                <span class="candy-room-tag">满 10 进 1 · 退 1 拆 10</span>
              </div>
              <div class="candy-shelf" id="s2ShelfOnes"></div>
              <div class="room-bottom-dock">
                <div class="room-digit-badge">
                  <span style="color:var(--ones-700);">已装</span>
                  <span class="room-digit-pill" id="s2CountOnes">0</span>
                  <span style="color:var(--ones-700);">颗</span>
                </div>
                <div class="room-local-controls">
                  <button type="button" id="s2SubCandy" class="jelly-btn jelly-soft room-step-btn" aria-label="减少1颗">
                    −1颗
                  </button>
                  <button type="button" id="s2AddCandy" class="jelly-btn jelly-blue room-step-btn" aria-label="增加1颗">
                    ${miniCandyIconSvg()}<span>+</span>
                  </button>
                </div>
              </div>
            </section>
          </div>
        </div>

        <div id="s2Feedback" class="stage-feedback-float" role="status" title="点击可立即关闭提示"></div>
      </div>
    `;

    this.refreshPackShelves();
    this.bindFeedbackDismiss();

    this.getEl('s2GuideStrip')?.addEventListener('click', (e) => {
      if (e.target instanceof Element && e.target.closest('#s2SubmitPack')) return;
      AudioEngine.pop();
      VoiceEngine.speak(this.currentOrderSpeech);
    });

    this.getEl('s2AddBox')?.addEventListener('click', () => {
      if (this.solved || this.isAnimating || this.tens >= 9) {
        if (this.tens >= 9) AudioEngine.gentleHint();
        return;
      }
      AudioEngine.pop();
      this.hideFeedback();
      this.tens += 1;
      this.refreshPackShelves();
    });

    this.getEl('s2SubBox')?.addEventListener('click', () => {
      if (this.solved || this.isAnimating || this.tens <= 0) {
        if (this.tens <= 0) AudioEngine.gentleHint();
        return;
      }
      AudioEngine.softDown();
      this.hideFeedback();
      this.tens -= 1;
      this.refreshPackShelves();
    });

    this.getEl('s2AddCandy')?.addEventListener('click', () => this.packAddOneCandy());
    this.getEl('s2SubCandy')?.addEventListener('click', () => this.packRemoveOneCandy());
    this.getEl('s2SubmitPack')?.addEventListener('click', () => this.checkPackAnswer());

    this.currentOrderSpeech = `${this.customer.name}想买${this.targetNumber}颗糖果！想一想需要几大盒和几颗散糖呢？`;
    this.ctx.setReplaySpeech(this.currentOrderSpeech);
    VoiceEngine.speak(this.currentOrderSpeech);
  }

  private packAddOneCandy(): void {
    if (!this.ctx || this.solved || this.isAnimating) return;
    if (this.tens >= 9 && this.ones >= 9) {
      AudioEngine.gentleHint();
      return;
    }

    AudioEngine.pop();
    this.hideFeedback();
    this.ones += 1;

    if (this.ones < 10) {
      this.refreshPackShelves();
      return;
    }

    this.isAnimating = true;
    this.setPackControlsDisabled(true);
    this.refreshPackShelves();

    const roomOnes = this.getEl('s2RoomOnes');
    const roomTens = this.getEl('s2RoomTens');
    roomOnes?.classList.add('is-packing');

    AudioEngine.magicPack();
    VoiceEngine.speak('满10颗啦，自动打包成1盒飞进十位房！');

    this.timers.setTimeout(() => {
      if (!this.ctx) return;
      flyBoxBetween(
        roomOnes,
        roomTens,
        tenBoxSvg(),
        (cx, cy) => this.ctx!.clientToStagePoint(cx, cy),
        this.timers,
        () => {
          roomOnes?.classList.remove('is-packing');
          roomTens?.classList.add('is-receiving');
          this.tens += 1;
          this.ones = 0;
          this.refreshPackShelves();

          this.timers.setTimeout(() => {
            roomTens?.classList.remove('is-receiving');
            this.isAnimating = false;
            this.setPackControlsDisabled(false);
          }, 260);
        }
      );
    }, 440);
  }

  private packRemoveOneCandy(): void {
    if (!this.ctx || this.solved || this.isAnimating) return;
    if (this.tens === 0 && this.ones === 0) {
      AudioEngine.gentleHint();
      return;
    }

    this.hideFeedback();

    if (this.ones > 0) {
      AudioEngine.softDown();
      this.ones -= 1;
      this.refreshPackShelves();
      return;
    }

    this.isAnimating = true;
    this.setPackControlsDisabled(true);

    const roomTens = this.getEl('s2RoomTens');
    const roomOnes = this.getEl('s2RoomOnes');
    AudioEngine.magicUnpack();
    VoiceEngine.speak('个位房空了，从十位房借1大盒拆成10颗，拿走1颗，还剩9颗！');

    flyBoxBetween(
      roomTens,
      roomOnes,
      tenBoxSvg(),
      (cx, cy) => this.ctx!.clientToStagePoint(cx, cy),
      this.timers,
      () => {
        roomOnes?.classList.add('is-receiving-ones');
        this.tens -= 1;
        this.ones = 9;
        this.refreshPackShelves();

        this.timers.setTimeout(() => {
          roomOnes?.classList.remove('is-receiving-ones');
          this.isAnimating = false;
          this.setPackControlsDisabled(false);
        }, 260);
      }
    );
  }

  private refreshPackShelves(): void {
    const sT = this.getEl('s2ShelfTens');
    const sO = this.getEl('s2ShelfOnes');
    if (!sT || !sO) return;

    sT.classList.toggle('is-dense-boxes', this.tens >= 5);
    sT.innerHTML =
      this.tens === 0
        ? '<div class="candy-empty-hint">点下方橙色加号放整盒</div>'
        : Array.from({ length: this.tens }, () => `<div class="candy-box-item">${tenBoxSvg()}</div>`).join('');

    sO.innerHTML =
      this.ones === 0
        ? '<div class="candy-empty-hint">点下方蓝色加号放散糖</div>'
        : Array.from({ length: this.ones }, (_v, i) => `<div class="candy-single-item">${singleCandySvg(i)}</div>`).join('');

    const cT = this.getEl('s2CountTens');
    const cO = this.getEl('s2CountOnes');
    if (cT) cT.textContent = String(this.tens);
    if (cO) cO.textContent = String(this.ones);
  }

  private setPackControlsDisabled(disabled: boolean): void {
    ['s2AddBox', 's2SubBox', 's2AddCandy', 's2SubCandy', 's2SubmitPack'].forEach((id) => {
      const btn = this.getEl<HTMLButtonElement>(id);
      if (btn) btn.disabled = disabled;
    });
  }

  private checkPackAnswer(): void {
    if (!this.ctx || this.solved || this.isAnimating) return;

    const userVal = this.tens * 10 + this.ones;
    const expT = Math.floor(this.targetNumber / 10);
    const expO = this.targetNumber % 10;
    const skillKey = expO === 0 ? 'zeroPlace' : 'compose';

    if (userVal === this.targetNumber) {
      this.solved = true;
      this.setCharacterMood('happy');
      this.ctx.recordSkill(skillKey, true);
      AudioEngine.success();
      ConfettiEngine.burst(38);
      this.ctx.rewardStar(1);

      this.showFeedback(
        'ok',
        `太棒啦！${this.targetNumber} 正好是 ${expT} 盒（${expT}个十）和 ${expO} 颗（${expO}个一）！`,
        1900
      );
      VoiceEngine.speak(`太棒啦！${this.targetNumber}正好是${expT}个十和${expO}个一！奖励一颗小星星！`);

      this.ctx.advanceRoundProgress();
      this.scheduleNextOrder();
    } else {
      this.setCharacterMood('think');
      this.ctx.recordSkill(skillKey, false);
      AudioEngine.gentleHint();

      if (this.tens === expO && this.ones === expT) {
        this.showFeedback(
          'hint',
          `你装了 ${userVal} 颗，好像把盒和颗放反啦！${this.targetNumber} 左边十位是 ${expT}，需要 ${expT} 大盒哦～`,
          HINT_AUTO_HIDE_MS
        );
        VoiceEngine.speak(
          `哎呀，你装成了${userVal}颗，好像把盒和颗放反啦！${this.targetNumber}左边十位是${expT}，需要${expT}大盒哦！`
        );
      } else {
        this.showFeedback(
          'hint',
          `现在装了 ${this.tens} 盒 ${this.ones} 颗（共 ${userVal} 颗），${this.customer.name}想要 ${this.targetNumber} 颗，快调一调吧！`,
          HINT_AUTO_HIDE_MS
        );
        VoiceEngine.speak(
          `你现在装了${userVal}颗，${this.customer.name}想要${this.targetNumber}颗哦，看看十位是${expT}，个位是${expO}，再调一调吧！`
        );
      }
    }
  }

  /* =========================================================================
     模式 B：看货写数
     ========================================================================= */
  private renderReadMode(): void {
    if (!this.ctx) return;

    const boxesHtml = Array.from(
      { length: this.tens },
      () => `<div class="candy-box-item">${tenBoxSvg()}</div>`
    ).join('');
    const candiesHtml =
      this.ones === 0
        ? '<div class="candy-empty-hint">空空的（0 颗散糖）</div>'
        : Array.from(
            { length: this.ones },
            (_v, i) => `<div class="candy-single-item">${singleCandySvg(i)}</div>`
          ).join('');

    this.ctx.mountEl.innerHTML = `
      <div class="stage-workspace">
        <div class="guide-strip is-clickable" id="s2GuideStrip" title="点我可以再听一遍题目">
          <div class="guide-character char-mood-idle" id="s2CharAvatar">
            ${animalSvg(this.customer.id, 44, 'idle')}
          </div>
          <div class="guide-bubble">
            <div class="guide-bubble-text">
              ${this.customer.name}摆好了糖果！数一数有几个十、几个一，合起来是多少？
            </div>
          </div>
        </div>

        <div class="stage2-read-split">
          <div class="candy-house-shell" style="flex:1 1 auto;">
            <div class="candy-awning-roof" style="flex:0 0 22px;"></div>
            <div class="candy-rooms-pair">
              <section class="candy-room candy-room-tens">
                <div class="candy-room-head">
                  <span class="candy-room-title">左房 · 十位房</span>
                  <span class="candy-room-tag">数有几盒</span>
                </div>
                <div class="candy-shelf ${this.tens >= 5 ? 'is-dense-boxes' : ''}">${boxesHtml}</div>
              </section>
              <section class="candy-room candy-room-ones">
                <div class="candy-room-head">
                  <span class="candy-room-title">右房 · 个位房</span>
                  <span class="candy-room-tag">数有几颗</span>
                </div>
                <div class="candy-shelf">${candiesHtml}</div>
              </section>
            </div>
          </div>

          <div class="stage2-read-sentence">
            有
            <button type="button" class="blank-slot is-active" id="s2Slot0" aria-label="几个十"></button>
            <span class="hl-tens">个十</span> 和
            <button type="button" class="blank-slot" id="s2Slot1" aria-label="几个一"></button>
            <span class="hl-ones">个一</span>，合起来是
            <button type="button" class="blank-slot" id="s2Slot2" aria-label="合起来是多少"></button> 。
          </div>

          <div class="kid-numpad" id="s2Numpad">
            ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 0]
              .map((d) => `<button type="button" class="numpad-key" data-digit="${d}">${d}</button>`)
              .join('')}
            <button type="button" class="numpad-key key-back" data-act="back">退格</button>
            <button type="button" class="numpad-key key-submit" data-act="submit">检查答案</button>
          </div>
        </div>

        <div id="s2Feedback" class="stage-feedback-float" role="status" title="点击可立即关闭提示"></div>
      </div>
    `;

    this.bindFeedbackDismiss();

    this.getEl('s2GuideStrip')?.addEventListener('click', () => {
      AudioEngine.pop();
      VoiceEngine.speak(this.currentOrderSpeech);
    });

    [0, 1, 2].forEach((idx) => {
      this.getEl(`s2Slot${idx}`)?.addEventListener('click', () => {
        if (this.solved) return;
        AudioEngine.pop();
        this.hideFeedback();
        this.activeReadSlot = idx;
        this.refreshReadSlots();
      });
    });

    this.getEl('s2Numpad')?.addEventListener('click', (e) => {
      const btn = e.target instanceof Element ? e.target.closest('button') : null;
      if (!btn || this.solved) return;
      const digit = btn.getAttribute('data-digit');
      const act = btn.getAttribute('data-act');
      if (digit !== null) {
        this.inputReadDigit(digit);
      } else if (act === 'back') {
        this.backspaceReadDigit();
      } else if (act === 'submit') {
        this.checkReadAnswer();
      }
    });

    KeyboardDispatcher.setStageHandler((action) => {
      if (this.solved || this.mode !== 'read') return;
      if (action.type === 'digit') {
        this.inputReadDigit(action.digit);
      } else if (action.type === 'backspace') {
        this.backspaceReadDigit();
      } else if (action.type === 'enter') {
        this.checkReadAnswer();
      } else if (action.type === 'tab') {
        this.activeReadSlot = (this.activeReadSlot + 1) % 3;
        this.refreshReadSlots();
      }
    });

    this.currentOrderSpeech = '数一数左边十位房有几盒，右边个位房有几颗，合起来是多少呢？';
    this.ctx.setReplaySpeech(this.currentOrderSpeech);
    VoiceEngine.speak(this.currentOrderSpeech);
  }

  private inputReadDigit(digit: string): void {
    AudioEngine.pop();
    this.hideFeedback();
    const maxLen = this.activeReadSlot === 2 ? 2 : 1;
    const cur = this.readInputs[this.activeReadSlot];
    const next = (cur + digit).slice(-maxLen);
    this.readInputs[this.activeReadSlot] = next;

    if (next.length >= maxLen && this.activeReadSlot < 2) {
      this.activeReadSlot += 1;
    }
    this.refreshReadSlots();
  }

  private backspaceReadDigit(): void {
    AudioEngine.softDown();
    this.hideFeedback();
    const cur = this.readInputs[this.activeReadSlot];
    if (cur.length > 0) {
      this.readInputs[this.activeReadSlot] = cur.slice(0, -1);
    } else if (this.activeReadSlot > 0) {
      this.activeReadSlot -= 1;
    }
    this.refreshReadSlots();
  }

  private refreshReadSlots(): void {
    [0, 1, 2].forEach((idx) => {
      const el = this.getEl(`s2Slot${idx}`);
      if (!el) return;
      el.textContent = this.readInputs[idx];
      el.classList.toggle('is-active', idx === this.activeReadSlot);
      el.classList.remove('is-ok', 'is-retry');
    });
  }

  private checkReadAnswer(): void {
    if (!this.ctx || this.solved) return;

    const expected = [String(this.tens), String(this.ones), String(this.targetNumber)];
    const okFlags = expected.map((exp, idx) => this.readInputs[idx] === exp);
    const allOk = okFlags.every(Boolean);
    const skillKey = this.ones === 0 ? 'zeroPlace' : 'compose';

    okFlags.forEach((ok, idx) => {
      const el = this.getEl(`s2Slot${idx}`);
      if (el) el.classList.add(ok ? 'is-ok' : 'is-retry');
    });

    if (allOk) {
      this.solved = true;
      this.setCharacterMood('happy');
      this.ctx.recordSkill(skillKey, true);
      AudioEngine.success();
      ConfettiEngine.burst(38);
      this.ctx.rewardStar(1);

      this.showFeedback(
        'ok',
        `全对啦！${this.tens} 个十和 ${this.ones} 个一合起来就是 ${this.targetNumber}！`,
        1900
      );
      VoiceEngine.speak(`太棒啦！${this.tens}个十和${this.ones}个一合起来就是${this.targetNumber}！奖励一颗小星星！`);

      this.ctx.advanceRoundProgress();
      this.scheduleNextOrder();
    } else {
      this.setCharacterMood('think');
      this.ctx.recordSkill(skillKey, false);
      AudioEngine.gentleHint();
      this.activeReadSlot = okFlags.indexOf(false);

      this.showFeedback(
        'hint',
        `黄色小框再数一数哦～ 左边有 ${this.tens} 盒，右边有 ${this.ones} 颗，按“左十右个”拼起来！`,
        HINT_AUTO_HIDE_MS
      );
      VoiceEngine.speak('黄色小框再数一数吧，左边是十位，右边是个位哦！');
    }
  }

  private scheduleNextOrder(): void {
    this.timers.setTimeout(() => {
      this.orderCounter += 1;
      this.startNextOrder();
    }, 2000);
  }

  private bindFeedbackDismiss(): void {
    this.getEl('s2Feedback')?.addEventListener('click', () => {
      this.hideFeedback();
    });
  }

  /**
   * 展示带自动超时消失与手动点击关闭能力的悬浮提示条
   */
  private showFeedback(kind: 'ok' | 'hint', text: string, autoHideMs = HINT_AUTO_HIDE_MS): void {
    this.clearFeedbackTimer();
    const el = this.getEl('s2Feedback');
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
    const el = this.getEl('s2Feedback');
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

  private setCharacterMood(mood: CharacterMood): void {
    this.currentMood = mood;
    const avatar = this.getEl('s2CharAvatar');
    if (!avatar) return;
    avatar.className = `guide-character char-mood-${mood}`;
    avatar.innerHTML = animalSvg(this.customer.id, 44, mood);
  }

  private getEl<T extends HTMLElement = HTMLElement>(id: string): T | null {
    return this.ctx ? (this.ctx.mountEl.querySelector(`#${id}`) as T | null) : null;
  }
}

