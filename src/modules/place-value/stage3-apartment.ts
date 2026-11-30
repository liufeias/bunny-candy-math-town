/**
 * =============================================================================
 * 第 3 关控制器：房间找主人（src/modules/place-value/stage3-apartment.ts）
 * 教学目标：
 *   1. 专治一年级纸面练习最高频陷阱：题目故意以 75% 概率“先说个位、再说十位”
 *      （例如“个位上是 4，十位上是 1”），训练孩子不再机械从左往右抄数字。
 *   2. 搭载自研跨端 PointerDragManager：同时支持“直接手指/鼠标拖进房间”与
 *      “点一下卡片、再点一下房间”双交互；即便手机处于 90° 虚拟横屏，拖拽幽灵卡片
 *      依然 100% 精准贴手。
 *   3. 视觉因果自纠错：若孩子误把“个位上的 4”放进左边十位房，左房瞬间弹出 4 大盒
 *      （40 颗糖）并温和语音提醒，让孩子亲眼看到“放错房间会变大 10 倍”，自我顿悟！
 *   4. 每张数字卡片分配独立 cardId，完美兼容 11、22 等十位个位数字相同的特殊题。
 * =============================================================================
 */

import { AudioEngine } from '../../core/audio';
import { KeyboardDispatcher } from '../../core/kid-guard';
import { PointerDragManager, type DragDropZone } from '../../core/pointer-drag';
import type { CharacterMood, StageController, StageRuntimeContext } from '../../core/types';
import {
  ConfettiEngine,
  randomFloat,
  randomInt,
  ScopedTimerManager,
  shuffle
} from '../../core/utils';
import { VoiceEngine } from '../../core/voice';
import { animalSvg, singleCandySvg, tenBoxSvg } from '../../ui/svg-factory';
import { PlaceValueQuestionFactory } from './questions';

interface NumberCardItem {
  cardId: string;
  digit: number;
  used: boolean;
}

export class Stage3ApartmentController implements StageController {
  private ctx: StageRuntimeContext | null = null;
  private readonly timers = new ScopedTimerManager();
  private readonly questionFactory = new PlaceValueQuestionFactory();
  private dragManager: PointerDragManager<NumberCardItem> | null = null;

  private targetNumber = 14;
  private tensTarget = 1;
  private onesTarget = 4;
  private onesFirst = true;

  private cards: NumberCardItem[] = [];
  private selectedCardId: string | null = null;
  private placedTens: number | null = null;
  private placedOnes: number | null = null;
  private isBusy = false;

  private currentMood: CharacterMood = 'idle';
  private unsubVoice: (() => void) | null = null;

  public mount(ctx: StageRuntimeContext): void {
    this.unmount();
    this.ctx = ctx;
    KeyboardDispatcher.clearStageHandler();

    this.unsubVoice = VoiceEngine.subscribeSpeakingState((speaking) => {
      if (this.currentMood === 'happy' || this.currentMood === 'think') {
        return;
      }
      this.setCharacterMood(speaking ? 'talk' : 'idle');
    });

    this.nextQuestion();
  }

  public unmount(): void {
    this.timers.clearAll();
    this.destroyDragManager();
    KeyboardDispatcher.clearStageHandler();
    if (this.unsubVoice) {
      this.unsubVoice();
      this.unsubVoice = null;
    }
    this.isBusy = false;
    this.ctx = null;
  }

  /**
   * 生成新一道“数字卡片找房间”题目
   */
  private nextQuestion(): void {
    if (!this.ctx) return;
    this.timers.clearAll();
    this.destroyDragManager();

    this.isBusy = false;
    this.selectedCardId = null;
    this.placedTens = null;
    this.placedOnes = null;
    this.currentMood = 'idle';

    this.targetNumber = this.questionFactory.pickSmartNumber(this.ctx.difficultyId);
    this.tensTarget = Math.floor(this.targetNumber / 10);
    this.onesTarget = this.targetNumber % 10;
    // 75% 概率先报个位再报十位，专门破除从左到右机械填空的惯性
    this.onesFirst = randomFloat() < 0.75;

    // 构造 4 张数字卡（必含真实十位与个位两张，再补充 2 个不重复的干扰数字）
    const digits: number[] = [this.tensTarget, this.onesTarget];
    while (digits.length < 4) {
      const candidate = randomInt(0, 9);
      if (!digits.includes(candidate)) {
        digits.push(candidate);
      }
    }

    this.cards = shuffle(digits).map((digit, idx) => ({
      cardId: `card_${idx}`,
      digit,
      used: false
    }));

    this.render();

    const speech = this.onesFirst
      ? `请听题！个位房住着${this.onesTarget}，十位房住着${this.tensTarget}。把数字卡片拖进或点进对应房间吧！注意个位在右边哦！`
      : `请听题！十位房住着${this.tensTarget}，个位房住着${this.onesTarget}。把数字卡片送回对应的房间吧！`;
    this.ctx.setReplaySpeech(speech);
    VoiceEngine.speak(speech);
  }

  /**
   * 渲染第 3 关双拼数字公寓与数字卡片托盘
   */
  private render(): void {
    if (!this.ctx) return;

    const promptHtml = this.onesFirst
      ? `一个数 <span class="hl-ones">个位上是 ${this.onesTarget}</span>，<span class="hl-tens">十位上是 ${this.tensTarget}</span>，快送它们回房间！`
      : `一个数 <span class="hl-tens">十位上是 ${this.tensTarget}</span>，<span class="hl-ones">个位上是 ${this.onesTarget}</span>，快送它们回房间！`;

    this.ctx.mountEl.innerHTML = `
      <div class="stage-workspace">
        <div class="guide-strip">
          <div class="guide-character char-mood-idle" id="s3CharAvatar">
            ${animalSvg('bunny', 44, 'idle')}
          </div>
          <div class="guide-bubble">
            <div class="guide-bubble-text">${promptHtml}</div>
          </div>
        </div>

        <div class="candy-house-shell">
          <div class="candy-awning-roof">
            <div class="candy-doorplate-hang" aria-label="合体门牌">
              <span class="doorplate-num" id="s3Doorplate">
                <span class="d-tens">?</span><span class="d-ones">?</span>
              </span>
            </div>
          </div>

          <div class="candy-rooms-pair">
            <section class="candy-room candy-room-tens stage3-drop-room" id="s3DropTens" data-room="tens">
              <div class="candy-room-head">
                <span class="candy-room-title">左房 · 十位房</span>
                <span class="candy-room-tag">拖或点进来</span>
              </div>
              <div class="stage3-drop-slot" id="s3SlotTens">?</div>
              <div class="candy-shelf" id="s3VisualTens">
                <div class="candy-empty-hint">等待十位主人入住</div>
              </div>
            </section>

            <section class="candy-room candy-room-ones stage3-drop-room" id="s3DropOnes" data-room="ones">
              <div class="candy-room-head">
                <span class="candy-room-title">右房 · 个位房</span>
                <span class="candy-room-tag">拖或点进来</span>
              </div>
              <div class="stage3-drop-slot" id="s3SlotOnes">?</div>
              <div class="candy-shelf" id="s3VisualOnes">
                <div class="candy-empty-hint">等待个位主人入住</div>
              </div>
            </section>
          </div>
        </div>

        <!-- 底部饼干质感数字卡片托盘 -->
        <div class="stage3-tray" id="s3CardTray" aria-label="数字卡片区"></div>

        <!-- 悬浮纠错与成功反馈 -->
        <div id="s3Feedback" class="stage-feedback-float" role="status"></div>
      </div>
    `;

    this.bindRoomClickTargets();
    this.rebuildCardTray();
  }

  /**
   * 绑定两个房间的点击投放交互（配合“先点卡片、再点房间”玩法）
   */
  private bindRoomClickTargets(): void {
    (['s3DropTens', 's3DropOnes'] as const).forEach((id) => {
      const roomEl = this.getEl(id);
      if (!roomEl) return;
      const roomType = roomEl.dataset.room === 'tens' ? 'tens' : 'ones';

      roomEl.addEventListener('click', () => {
        if (this.isBusy || !this.selectedCardId) return;
        this.attemptPlaceCard(this.selectedCardId, roomType);
      });
    });
  }

  /**
   * 获取当前尚未入住的可投放房间列表（供 PointerDragManager 碰撞检测）
   */
  private getActiveDropZones(): DragDropZone[] {
    const zones: DragDropZone[] = [];
    const tensEl = this.getEl('s3DropTens');
    const onesEl = this.getEl('s3DropOnes');

    if (tensEl && this.placedTens === null) {
      zones.push({ id: 'tens', element: tensEl });
    }
    if (onesEl && this.placedOnes === null) {
      zones.push({ id: 'ones', element: onesEl });
    }
    return zones;
  }

  /**
   * 重建卡片托盘并重新绑定统一指针拖拽引擎
   */
  private rebuildCardTray(): void {
    if (!this.ctx) return;
    const tray = this.getEl('s3CardTray');
    if (!tray) return;

    this.destroyDragManager();
    tray.innerHTML = '';

    this.dragManager = new PointerDragManager<NumberCardItem>({
      clientToStagePoint: (cx, cy) => this.ctx!.clientToStagePoint(cx, cy),
      getDropZones: () => this.getActiveDropZones(),
      canInteract: () => !this.isBusy,
      renderGhostContent: (item) => String(item.digit),
      onTap: (item) => {
        if (this.isBusy || item.used) return;
        AudioEngine.pop();
        this.selectedCardId = this.selectedCardId === item.cardId ? null : item.cardId;
        this.syncCardSelectionUi();
        this.highlightAvailableRooms(this.selectedCardId !== null);
      },
      onDragStart: (item) => {
        AudioEngine.pop();
        this.selectedCardId = item.cardId;
        this.syncCardSelectionUi();
        this.highlightAvailableRooms(true);
      },
      onDrop: (item, zoneId) => {
        this.highlightAvailableRooms(false);
        const roomType = zoneId === 'tens' ? 'tens' : 'ones';
        this.attemptPlaceCard(item.cardId, roomType);
      },
      onDragCancel: () => {
        this.selectedCardId = null;
        this.syncCardSelectionUi();
        this.highlightAvailableRooms(false);
      }
    });

    for (const card of this.cards) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'drag-digit-card';
      btn.dataset.cardId = card.cardId;
      btn.textContent = String(card.digit);
      if (card.used) btn.classList.add('is-used');
      if (card.cardId === this.selectedCardId) btn.classList.add('is-selected');

      if (!card.used) {
        this.dragManager.bindDraggable(btn, card);
      }
      tray.appendChild(btn);
    }
  }

  private syncCardSelectionUi(): void {
    const tray = this.getEl('s3CardTray');
    if (!tray) return;
    tray.querySelectorAll<HTMLButtonElement>('.drag-digit-card').forEach((btn) => {
      const cid = btn.dataset.cardId ?? '';
      const card = this.cards.find((c) => c.cardId === cid);
      btn.classList.toggle('is-selected', cid === this.selectedCardId && Boolean(card && !card.used));
      btn.classList.toggle('is-used', Boolean(card?.used));
    });
  }

  private highlightAvailableRooms(active: boolean): void {
    const rT = this.getEl('s3DropTens');
    const rO = this.getEl('s3DropOnes');
    rT?.classList.toggle('is-drop-ready', active && this.placedTens === null);
    rO?.classList.toggle('is-drop-ready', active && this.placedOnes === null);
  }

  /**
   * 尝试将指定卡片放入十位房或个位房；放错时执行“视觉因果演示纠错”
   */
  private attemptPlaceCard(cardId: string, roomType: 'tens' | 'ones'): void {
    if (!this.ctx || this.isBusy) return;
    const card = this.cards.find((c) => c.cardId === cardId && !c.used);
    if (!card) return;
    if (roomType === 'tens' && this.placedTens !== null) return;
    if (roomType === 'ones' && this.placedOnes !== null) return;

    const expected = roomType === 'tens' ? this.tensTarget : this.onesTarget;
    const roomEl = this.getEl(roomType === 'tens' ? 's3DropTens' : 's3DropOnes');
    const slotEl = this.getEl(roomType === 'tens' ? 's3SlotTens' : 's3SlotOnes');
    const visualEl = this.getEl(roomType === 'tens' ? 's3VisualTens' : 's3VisualOnes');
    if (!roomEl || !slotEl || !visualEl) return;

    if (card.digit === expected) {
      // 住进正确房间！
      card.used = true;
      this.selectedCardId = null;
      AudioEngine.pop();
      this.hideFeedback();

      slotEl.textContent = String(card.digit);
      slotEl.classList.add('filled-ok');

      if (roomType === 'tens') {
        this.placedTens = card.digit;
        visualEl.classList.toggle('is-dense-boxes', card.digit >= 5);
        visualEl.innerHTML = Array.from(
          { length: card.digit },
          () => `<div class="candy-box-item">${tenBoxSvg()}</div>`
        ).join('');
      } else {
        this.placedOnes = card.digit;
        visualEl.innerHTML =
          card.digit === 0
            ? '<div class="candy-empty-hint">0 颗散糖（0 站岗啦！）</div>'
            : Array.from(
                { length: card.digit },
                (_v, i) => `<div class="candy-single-item">${singleCandySvg(i)}</div>`
              ).join('');
      }

      this.updateDoorplate();
      this.rebuildCardTray();
      this.highlightAvailableRooms(false);

      // 两间房全部入住完毕 -> 揭晓合体两位数门牌并奖励星星！
      if (this.placedTens !== null && this.placedOnes !== null) {
        this.isBusy = true;
        this.setCharacterMood('happy');
        this.ctx.recordSkill(this.onesTarget === 0 ? 'zeroPlace' : 'placeOrder', true);
        AudioEngine.success();
        ConfettiEngine.burst(42);
        this.ctx.rewardStar(1);

        this.showFeedback(
          'ok',
          `住对啦！左边 ${this.tensTarget}、右边 ${this.onesTarget}，合起来就是 ${this.targetNumber}！`
        );
        VoiceEngine.speak(
          `太棒啦！十位是${this.tensTarget}，个位是${this.onesTarget}，合起来这个数是${this.targetNumber}！奖励一颗小星星！`
        );

        this.ctx.advanceRoundProgress();
        this.timers.setTimeout(() => this.nextQuestion(), 2300);
      } else {
        VoiceEngine.speak('放对啦！再送下一张数字卡片回房间吧！');
      }
      return;
    }

    // 放错房间 -> 启动视觉因果演示自纠错！
    this.isBusy = true;
    this.selectedCardId = null;
    this.setCharacterMood('think');
    this.ctx.recordSkill('placeOrder', false);
    AudioEngine.gentleHint();

    roomEl.classList.add('is-shake');
    slotEl.textContent = String(card.digit);
    slotEl.classList.add('filled-oops');

    let feedbackText = '';
    let speechText = '';

    if (roomType === 'tens') {
      visualEl.classList.toggle('is-dense-boxes', card.digit >= 5);
      visualEl.innerHTML =
        card.digit === 0
          ? '<div class="candy-empty-hint">0 盒糖（十位不能是 0 哦）</div>'
          : Array.from(
              { length: card.digit },
              () => `<div class="candy-box-item">${tenBoxSvg()}</div>`
            ).join('');
      feedbackText = `哎呀！${card.digit} 住进十位房会变成 ${card.digit} 大盒（${card.digit * 10} 颗糖）！题目说十位上是 ${this.tensTarget} 哦～`;
      speechText = `哎呀！${card.digit}住进左边十位房，变成${card.digit}大盒、${card.digit * 10}颗糖啦！题目说十位上是${this.tensTarget}，再试一次吧！`;
    } else {
      visualEl.innerHTML =
        card.digit === 0
          ? '<div class="candy-empty-hint">0 颗散糖</div>'
          : Array.from(
              { length: card.digit },
              (_v, i) => `<div class="candy-single-item">${singleCandySvg(i)}</div>`
            ).join('');
      feedbackText =
        card.digit === this.tensTarget
          ? `哎呀！右边个位房住的是 ${this.onesTarget}，数字 ${card.digit} 应该住进左边的十位房哦！`
          : `哎呀！题目说右边个位房住着 ${this.onesTarget}，不是 ${card.digit}，再听听题吧～`;
      speechText =
        card.digit === this.tensTarget
          ? `哎呀，右边个位房住的是${this.onesTarget}，${card.digit}应该住进左边的十位房哦！`
          : `哎呀，右边个位房住的是${this.onesTarget}，不是${card.digit}哦，再试一次吧！`;
    }

    this.showFeedback('hint', feedbackText);
    VoiceEngine.speak(speechText);

    // 演示 2.2 秒后温和复位，让孩子自己重新放到正确房间
    this.timers.setTimeout(() => {
      roomEl.classList.remove('is-shake');
      slotEl.textContent = '?';
      slotEl.classList.remove('filled-oops');
      visualEl.classList.remove('is-dense-boxes');
      visualEl.innerHTML = `<div class="candy-empty-hint">等待${roomType === 'tens' ? '十位' : '个位'}主人入住</div>`;
      this.isBusy = false;
      this.setCharacterMood('idle');
      this.syncCardSelectionUi();
      this.highlightAvailableRooms(false);
    }, 2200);
  }

  private updateDoorplate(): void {
    const door = this.getEl('s3Doorplate');
    if (!door) return;
    const tStr = this.placedTens !== null ? String(this.placedTens) : '?';
    const oStr = this.placedOnes !== null ? String(this.placedOnes) : '?';
    door.innerHTML = `<span class="d-tens">${tStr}</span><span class="d-ones">${oStr}</span>`;
  }

  private showFeedback(kind: 'ok' | 'hint', text: string): void {
    const el = this.getEl('s3Feedback');
    if (!el) return;
    el.className = `stage-feedback-float show is-${kind}`;
    el.textContent = text;
  }

  private hideFeedback(): void {
    const el = this.getEl('s3Feedback');
    if (el) el.className = 'stage-feedback-float';
  }

  private setCharacterMood(mood: CharacterMood): void {
    this.currentMood = mood;
    const avatar = this.getEl('s3CharAvatar');
    if (!avatar) return;
    avatar.className = `guide-character char-mood-${mood}`;
    avatar.innerHTML = animalSvg('bunny', 44, mood);
  }

  private destroyDragManager(): void {
    if (this.dragManager) {
      this.dragManager.destroy();
      this.dragManager = null;
    }
  }

  private getEl<T extends HTMLElement = HTMLElement>(id: string): T | null {
    return this.ctx ? (this.ctx.mountEl.querySelector(`#${id}`) as T | null) : null;
  }
}

