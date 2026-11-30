/**
 * =============================================================================
 * 第 1 关控制器：魔法打包厂（src/modules/place-value/stage1-factory.ts）
 * 教学目标：
 *   1. 通过“连体双拼糖果屋（左暖橙十位房 + 右天蓝个位房 + 屋檐合体门牌）”建立
 *      “左十右个合起来才是一个两位数”的绝对空间数感。
 *   2. 初始放置 7 颗散糖，让孩子只需点 3 次蓝色“+1颗”按钮即可亲眼见证“满 10 颗
 *      发光聚拢 → 打包成 1 个大礼盒飞进左边十位房”的因果魔法动画。
 *   3. 完整支持逆向“借一拆十”动画：当右房为空且左房有整盒时，点蓝色“-1颗”按钮，
 *      左边 1 个大礼盒飞回右房拆成 10 颗、拿走 1 颗后剩余 9 颗。
 *   4. 控制权“就近绑定”：十位加减按钮直接内嵌于左房底部，个位加减按钮直接内嵌于
 *      右房底部，按钮内嵌迷你礼盒/单糖图标，低龄儿童不识字也能凭直觉操作。
 * =============================================================================
 */

import { AudioEngine } from '../../core/audio';
import { KeyboardDispatcher } from '../../core/kid-guard';
import type { CharacterMood, StageController, StageRuntimeContext } from '../../core/types';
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

export class Stage1FactoryController implements StageController {
  private ctx: StageRuntimeContext | null = null;
  private readonly timers = new ScopedTimerManager();
  private readonly questionFactory = new PlaceValueQuestionFactory();

  private tens = 0;
  private ones = 7;
  private isAnimating = false;
  private missionTarget = 12;
  private missionCompletedCount = 0;
  private missionCelebrationLock = false;
  private currentMood: CharacterMood = 'idle';
  private unsubVoice: (() => void) | null = null;

  /**
   * 挂载并初始化第 1 关舞台
   */
  public mount(ctx: StageRuntimeContext): void {
    this.unmount();
    this.ctx = ctx;
    KeyboardDispatcher.clearStageHandler();

    // 初始从 0 盒 7 颗开始：孩子只需轻点 3 下“+1颗”即可立刻体验满十进一的震撼魔法
    this.tens = 0;
    this.ones = 7;
    this.isAnimating = false;
    this.missionTarget = 12;
    this.missionCompletedCount = 0;
    this.missionCelebrationLock = false;

    this.renderShell();
    this.bindEvents();
    this.syncVisualState(false);
    this.updateMissionDisplay();

    // 订阅语音朗读状态：说话时自动切换小兔“动耳朵说话”表情
    this.unsubVoice = VoiceEngine.subscribeSpeakingState((speaking) => {
      if (this.currentMood === 'happy' || this.currentMood === 'think') {
        return;
      }
      this.setCharacterMood(speaking ? 'talk' : 'idle');
    });

    const welcomeSpeech =
      '欢迎来到魔法打包厂！右边个位房现在有7颗糖，快点右下角蓝色加号加糖，看看满10颗会发生什么魔法吧！';
    this.ctx.setReplaySpeech(welcomeSpeech);
    VoiceEngine.speak(welcomeSpeech);

    // 新手前 3.5 秒给“+1颗”按钮加上柔和呼吸光圈无声引导
    const addOneBtn = this.getEl<HTMLButtonElement>('s1AddOne');
    if (addOneBtn) {
      addOneBtn.classList.add('jelly-pulse-guide');
      this.timers.setTimeout(() => {
        addOneBtn.classList.remove('jelly-pulse-guide');
      }, 3600);
    }
  }

  /**
   * 彻底卸载关卡并释放全部定时器、语音订阅与残留飞行道具
   */
  public unmount(): void {
    this.timers.clearAll();
    clearAllFlyers();
    KeyboardDispatcher.clearStageHandler();
    if (this.unsubVoice) {
      this.unsubVoice();
      this.unsubVoice = null;
    }
    this.isAnimating = false;
    this.missionCelebrationLock = false;
    this.ctx = null;
  }

  /**
   * 渲染连体双拼糖果屋与就近控制区静态骨架
   */
  private renderShell(): void {
    if (!this.ctx) return;

    this.ctx.mountEl.innerHTML = `
      <div class="stage-workspace">
        <!-- 顶部小兔动态引导对话条 -->
        <div class="guide-strip">
          <div class="guide-character char-mood-idle" id="s1CharAvatar">
            ${animalSvg('bunny', 44, 'idle')}
          </div>
          <div class="guide-bubble">
            <div class="guide-bubble-text" id="s1SpeechText">
              右边<span class="hl-ones">个位房</span>满 10 颗糖就会变身大礼盒，飞进左边<span class="hl-tens">十位房</span>哦！
            </div>
            <button type="button" id="s1ClearBtn" class="jelly-btn jelly-sm jelly-soft" title="清空两间房的糖果">
              清空
            </button>
          </div>
        </div>

        <!-- 核心绘本级连体双拼糖果屋（草莓波浪遮阳棚 + 中央联动门牌 + 50/50 左十右个） -->
        <div class="candy-house-shell">
          <div class="candy-awning-roof">
            <div class="candy-doorplate-hang" aria-label="当前合体门牌数字">
              <span class="doorplate-num" id="s1Doorplate"></span>
            </div>
          </div>

          <div class="candy-rooms-pair">
            <!-- 左房：暖蜜桃橙 · 十位房（整盒） -->
            <section class="candy-room candy-room-tens" id="s1RoomTens">
              <div class="candy-room-head">
                <span class="candy-room-title">左房 · 十位房</span>
                <span class="candy-room-tag">1 盒 = 10 颗</span>
              </div>
              <div class="candy-shelf" id="s1ShelfTens"></div>
              <div class="room-bottom-dock">
                <div class="room-digit-badge">
                  <span style="color:var(--tens-700);">十位</span>
                  <span class="room-digit-pill" id="s1DigitTens">0</span>
                </div>
                <div class="room-local-controls">
                  <button type="button" id="s1SubTen" class="jelly-btn jelly-soft room-step-btn" aria-label="减少1整盒">
                    −1盒
                  </button>
                  <button type="button" id="s1AddTen" class="jelly-btn jelly-orange room-step-btn" aria-label="增加1整盒">
                    ${miniBoxIconSvg()}<span>+</span>
                  </button>
                </div>
              </div>
            </section>

            <!-- 右房：晴空天蓝 · 个位房（散糖） -->
            <section class="candy-room candy-room-ones" id="s1RoomOnes">
              <div class="candy-room-head">
                <span class="candy-room-title">右房 · 个位房</span>
                <span class="candy-room-tag">满 10 颗变 1 盒</span>
              </div>
              <div class="candy-shelf" id="s1ShelfOnes"></div>
              <div class="room-bottom-dock">
                <div class="room-digit-badge">
                  <span style="color:var(--ones-700);">个位</span>
                  <span class="room-digit-pill" id="s1DigitOnes">7</span>
                </div>
                <div class="room-local-controls">
                  <button type="button" id="s1SubOne" class="jelly-btn jelly-soft room-step-btn" aria-label="减少1颗散糖">
                    −1颗
                  </button>
                  <button type="button" id="s1AddOne" class="jelly-btn jelly-blue room-step-btn" aria-label="增加1颗散糖">
                    ${miniCandyIconSvg()}<span>+</span>
                  </button>
                </div>
              </div>
            </section>
          </div>
        </div>

        <!-- 底部实时语义播报与探索小目标条 -->
        <div class="stage1-footer-bar">
          <div class="stage1-sentence" id="s1Sentence"></div>
          <div class="stage1-mission-box">
            <span id="s1MissionText">目标：拼出 12</span>
            <button type="button" id="s1NextMissionBtn" class="jelly-btn jelly-sm jelly-soft" style="padding:4px 10px; font-size:12px;">
              换目标
            </button>
          </div>
        </div>
      </div>
    `;
  }

  /**
   * 绑定全部就近操作按钮事件
   */
  private bindEvents(): void {
    this.getEl('s1AddOne')?.addEventListener('click', () => this.handleAddOneCandy());
    this.getEl('s1SubOne')?.addEventListener('click', () => this.handleRemoveOneCandy());
    this.getEl('s1AddTen')?.addEventListener('click', () => this.handleAddOneBox());
    this.getEl('s1SubTen')?.addEventListener('click', () => this.handleRemoveOneBox());

    this.getEl('s1ClearBtn')?.addEventListener('click', () => {
      if (this.isAnimating) return;
      AudioEngine.softDown();
      this.tens = 0;
      this.ones = 0;
      this.missionCelebrationLock = false;
      this.syncVisualState(false);
      this.updateSpeech('糖果清空啦，重新动手摆一摆吧！');
      VoiceEngine.speak('糖果清空啦，重新动手摆一摆吧！');
    });

    this.getEl('s1NextMissionBtn')?.addEventListener('click', () => {
      if (this.isAnimating) return;
      AudioEngine.pop();
      this.pickNextMission();
    });
  }

  /**
   * 加 1 颗散糖：若个位凑满 10 颗，触发“聚拢闪烁 → 打包飞盒进左房”完整因果动画
   */
  private handleAddOneCandy(): void {
    if (!this.ctx || this.isAnimating) return;
    if (this.tens >= 9 && this.ones >= 9) {
      AudioEngine.gentleHint();
      this.setCharacterMood('think');
      VoiceEngine.speak('哇，99颗糖已经装满整个糖果屋啦！');
      return;
    }

    // 移除新手光圈
    this.getEl('s1AddOne')?.classList.remove('jelly-pulse-guide');

    AudioEngine.pop();
    this.ones += 1;

    if (this.ones < 10) {
      this.syncVisualState(false);
      this.checkMissionReached();
      return;
    }

    // 达到 10 颗！先展示满 10 颗的金色聚拢瞬间，再飞盒进左房
    this.isAnimating = true;
    this.setControlsDisabled(true);
    this.syncVisualState(true);

    const roomOnes = this.getEl('s1RoomOnes');
    const roomTens = this.getEl('s1RoomTens');
    roomOnes?.classList.add('is-packing');

    const packText = '哇！右边个位房满 10 颗糖啦！魔法打包成 1 大盒，飞进左边十位房！';
    this.updateSpeech(packText);
    this.ctx.setReplaySpeech(packText);
    VoiceEngine.speak(packText);
    AudioEngine.magicPack();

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
          this.syncVisualState(false);

          this.timers.setTimeout(() => {
            roomTens?.classList.remove('is-receiving');
            this.isAnimating = false;
            this.setControlsDisabled(false);
            this.checkMissionReached();
          }, 280);
        }
      );
    }, 480);
  }

  /**
   * 减 1 颗散糖：若右房已空且左房有整盒，执行“借一拆十”飞盒动画
   */
  private handleRemoveOneCandy(): void {
    if (!this.ctx || this.isAnimating) return;
    if (this.tens === 0 && this.ones === 0) {
      AudioEngine.gentleHint();
      return;
    }

    if (this.ones > 0) {
      AudioEngine.softDown();
      this.ones -= 1;
      this.syncVisualState(false);
      this.checkMissionReached();
      return;
    }

    // 个位为 0 且十位 > 0 -> 触发借一拆十！
    this.isAnimating = true;
    this.setControlsDisabled(true);

    const roomTens = this.getEl('s1RoomTens');
    const roomOnes = this.getEl('s1RoomOnes');
    const unpackText = '个位房空了，向十位房借 1 大盒拆成 10 颗，拿走 1 颗，还剩 9 颗！';
    this.updateSpeech(unpackText);
    this.ctx.setReplaySpeech(unpackText);
    VoiceEngine.speak(unpackText);
    AudioEngine.magicUnpack();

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
        this.syncVisualState(false);

        this.timers.setTimeout(() => {
          roomOnes?.classList.remove('is-receiving-ones');
          this.isAnimating = false;
          this.setControlsDisabled(false);
          this.checkMissionReached();
        }, 260);
      }
    );
  }

  /**
   * 在左边十位房增加 1 整盒（10 颗）
   */
  private handleAddOneBox(): void {
    if (this.isAnimating) return;
    if (this.tens >= 9) {
      AudioEngine.gentleHint();
      VoiceEngine.speak('左边十位房最多放9大盒哦！');
      return;
    }
    AudioEngine.pop();
    this.tens += 1;
    this.syncVisualState(false);
    this.checkMissionReached();
  }

  /**
   * 在左边十位房减少 1 整盒
   */
  private handleRemoveOneBox(): void {
    if (this.isAnimating || this.tens <= 0) {
      AudioEngine.gentleHint();
      return;
    }
    AudioEngine.softDown();
    this.tens -= 1;
    this.syncVisualState(false);
    this.checkMissionReached();
  }

  /**
   * 同步刷新左右房间礼盒/散糖货架、屋檐联动门牌及底部数学语义句
   */
  private syncVisualState(isPackingTempTen: boolean): void {
    const shelfTens = this.getEl('s1ShelfTens');
    const shelfOnes = this.getEl('s1ShelfOnes');
    if (!shelfTens || !shelfOnes) return;

    // 1. 左房十位整盒陈列（>=5 盒自动进入紧凑尺寸模式，绝不溢出）
    shelfTens.classList.toggle('is-dense-boxes', this.tens >= 5);
    if (this.tens === 0) {
      shelfTens.innerHTML = '<div class="candy-empty-hint">空空的<br/>满10颗会飞进来</div>';
    } else {
      shelfTens.innerHTML = Array.from(
        { length: this.tens },
        () => `<div class="candy-box-item">${tenBoxSvg()}</div>`
      ).join('');
    }

    // 2. 右房个位散糖陈列
    if (this.ones === 0) {
      shelfOnes.innerHTML = '<div class="candy-empty-hint">0 颗散糖<br/>（0 来站岗占位）</div>';
    } else {
      shelfOnes.innerHTML = Array.from(
        { length: this.ones },
        (_v, i) => `<div class="candy-single-item">${singleCandySvg(i)}</div>`
      ).join('');
    }

    // 3. 房间底部独立数位计数器
    const dTens = this.getEl('s1DigitTens');
    const dOnes = this.getEl('s1DigitOnes');
    if (dTens) dTens.textContent = String(this.tens);
    if (dOnes) dOnes.textContent = String(this.ones);

    // 4. 屋檐正中联动双色门牌
    const doorEl = this.getEl('s1Doorplate');
    if (doorEl) {
      if (isPackingTempTen) {
        doorEl.innerHTML = '<span style="color:#f59e0b; font-size:20px;">打包中…</span>';
      } else if (this.tens === 0) {
        doorEl.innerHTML = `<span class="d-ones">${this.ones}</span>`;
      } else {
        doorEl.innerHTML = `<span class="d-tens">${this.tens}</span><span class="d-ones">${this.ones}</span>`;
      }
    }

    // 5. 底部语义解读句
    const total = this.tens * 10 + this.ones;
    const sentenceEl = this.getEl('s1Sentence');
    if (sentenceEl) {
      if (total === 0) {
        sentenceEl.innerHTML = '现在有 <strong>0</strong> 颗糖果，点房间底下的加号放糖果吧！';
      } else if (this.tens === 0) {
        sentenceEl.innerHTML = `<strong>${total}</strong> 里面有 <span style="color:var(--ones-600);">${this.ones} 个一</span>（还不够 1 整盒）。`;
      } else if (this.ones === 0) {
        sentenceEl.innerHTML = `<strong>${total}</strong> 里面有 <span style="color:var(--tens-600);">${this.tens} 个十</span>，右边个位用 <span style="color:var(--ones-600);">0</span> 占位！`;
      } else {
        sentenceEl.innerHTML = `<strong>${total}</strong> = <span style="color:var(--tens-600);">${this.tens} 个十</span> + <span style="color:var(--ones-600);">${this.ones} 个一</span>（十位 ${this.tens}，个位 ${this.ones}）`;
      }
    }
  }

  /**
   * 校验当前拼出的数字是否达成探索小目标
   */
  private checkMissionReached(): void {
    if (!this.ctx || this.missionCelebrationLock) return;
    const total = this.tens * 10 + this.ones;
    if (total !== this.missionTarget) return;

    this.missionCelebrationLock = true;
    this.missionCompletedCount += 1;

    this.setCharacterMood('happy');
    AudioEngine.success();
    ConfettiEngine.burst(38);
    this.ctx.rewardStar(1);
    this.ctx.recordSkill(this.ones === 0 ? 'zeroPlace' : 'compose', true);

    const praise = `太棒啦！你成功拼出了 ${total}（${this.tens}个十，个位上是${this.ones}），奖励 1 颗小星星！`;
    this.updateSpeech(praise);
    this.ctx.setReplaySpeech(praise);
    VoiceEngine.speak(praise);

    // 推进 5 题一小轮进度（满 5 次将自动弹出通关庆祝礼盒）
    this.ctx.advanceRoundProgress();

    this.timers.setTimeout(() => {
      this.missionCelebrationLock = false;
      this.setCharacterMood('idle');
      this.pickNextMission();
    }, 2000);
  }

  /**
   * 抽取下一个探索小目标（第 2 个目标在 11-20 阶段刻意安排 20，巩固 0 占位）
   */
  private pickNextMission(): void {
    if (!this.ctx) return;
    const diff = this.ctx.difficultyId;
    if (this.missionCompletedCount === 1 && diff === '11-20') {
      this.missionTarget = 20;
    } else {
      let nextVal = this.questionFactory.pickSmartNumber(diff);
      if (nextVal === this.tens * 10 + this.ones) {
        nextVal = this.questionFactory.pickSmartNumber(diff);
      }
      this.missionTarget = nextVal;
    }

    this.updateMissionDisplay();
    const prompt = `新小目标来啦！快动手拼出数字 ${this.missionTarget} 吧！`;
    this.updateSpeech(prompt);
    this.ctx.setReplaySpeech(prompt);
    VoiceEngine.speak(prompt);
  }

  private updateMissionDisplay(): void {
    const el = this.getEl('s1MissionText');
    if (el) {
      el.innerHTML = `小目标：拼出 <strong style="font-size:17px; color:#db2777;">${this.missionTarget}</strong>`;
    }
  }

  private updateSpeech(htmlOrText: string): void {
    const el = this.getEl('s1SpeechText');
    if (el) {
      el.textContent = htmlOrText;
    }
  }

  private setCharacterMood(mood: CharacterMood): void {
    this.currentMood = mood;
    const avatar = this.getEl('s1CharAvatar');
    if (!avatar) return;
    avatar.className = `guide-character char-mood-${mood}`;
    avatar.innerHTML = animalSvg('bunny', 44, mood);
  }

  private setControlsDisabled(disabled: boolean): void {
    ['s1AddOne', 's1SubOne', 's1AddTen', 's1SubTen', 's1ClearBtn', 's1NextMissionBtn'].forEach((id) => {
      const btn = this.getEl<HTMLButtonElement>(id);
      if (btn) btn.disabled = disabled;
    });
  }

  private getEl<T extends HTMLElement = HTMLElement>(id: string): T | null {
    return this.ctx ? (this.ctx.mountEl.querySelector(`#${id}`) as T | null) : null;
  }
}

