/**
 * =============================================================================
 * 应用外壳与全局场景状态机中枢（src/shell/app.ts）
 * 本次升级要点（v2.3.0）：
 *   1. 对接家长中心学习记录导入成功回调（onImportSuccess）：
 *      导入备份文件后，原子同步音效开关、语音开关、语速倍速、屏幕方向偏好、
 *      活跃学科 ID 与全部星星计数，并平滑刷新回到糖果小镇大厅，确保界面与数据 100% 一致。
 *   2. 接入全新的实时语音能力校验接口 `VoiceEngine.canSpeakRightNow()`：
 *      在断网且无本地原生 TTS 时，给家长/孩子展示精准、友好的中文排查提示，
 *      联网或原生 TTS 正常时即刻丝滑发声。
 *   3. 完整保留自动全屏双阶策略、防误触护盾、单例键盘调度与 5 题通关结算闭环。
 * =============================================================================
 */

import { AudioEngine } from '../core/audio';
import { KeyboardDispatcher, KidGuardEngine } from '../core/kid-guard';
import { StorageEngine } from '../core/storage';
import type {
  OrientationPreference,
  StageController,
  StageRuntimeContext,
  ViewportSnapshot
} from '../core/types';
import {
  clearAllFlyers,
  ConfettiEngine,
  ScopedTimerManager,
  showStageToast
} from '../core/utils';
import { ViewportEngine } from '../core/viewport';
import { VoiceEngine } from '../core/voice';
import { getModuleById, getRegisteredModules, getStageDescriptor } from '../modules/registry';
import {
  closeAllModals,
  openParentCenterModal,
  openRoundSettlementModal,
  openStickerAlbumModal
} from '../ui/modals';
import { bindParentHoldButton, openParentChallengeModal } from '../ui/parent-gate';
import { animalSvg, hudIconSvg } from '../ui/svg-factory';
import { mountLobbyScene } from './lobby';

/** 每小轮通关所需的答对题数（兼顾强烈成就感与低龄护眼休息节奏） */
const QUESTIONS_PER_ROUND = 5;

type AppViewMode = 'lobby' | 'stage';

class GameAppImpl {
  private initialized = false;
  private mode: AppViewMode = 'lobby';
  private activeModuleId = 'place-value';
  private activeStageId: string | null = null;
  private activeStageTitle = '';

  private activeController: StageController | null = null;
  private lobbyCleanup: (() => void) | null = null;
  private hudCleanup: (() => void) | null = null;

  /** 外壳独立作用域定时器（专用于每轮通关延迟弹出结算弹窗，切关时立即取消） */
  private readonly shellTimers = new ScopedTimerManager();

  private roundProgress = 0;
  private replaySpeechText = '';

  private hudEl: HTMLElement | null = null;
  private sceneEl: HTMLElement | null = null;

  /**
   * 全局应用启动入口（幂等保护，仅执行一次）
   */
  public init(): void {
    if (this.initialized) {
      return;
    }
    this.initialized = true;

    this.hudEl = document.getElementById('hudLayer');
    this.sceneEl = document.getElementById('sceneLayer');

    // 1. 载入本地持久化存档，恢复用户上次的声音开关、朗读语速与横竖屏偏好
    const save = StorageEngine.load();
    this.activeModuleId = getModuleById(save.activeSubjectId).id;

    // 2. 启动儿童防误触安全护盾与全局唯一单例键盘调度器
    KidGuardEngine.init(() => {
      closeAllModals();
    });
    KeyboardDispatcher.init();

    // 3. 初始化木琴音效引擎与全端在线/离线自适应中文语音引擎
    AudioEngine.setEnabled(save.sfxEnabled);
    AudioEngine.init();
    VoiceEngine.setEnabled(save.voiceEnabled);
    VoiceEngine.setRate(save.voiceRate);
    VoiceEngine.init();

    // 4. 启动跨端三态自适应视口引擎与“进入自动全屏”双阶策略
    ViewportEngine.init(save.orientationPref);
    ViewportEngine.initAutoFullscreen();
    ViewportEngine.subscribe((snapshot) => this.syncViewportIndicators(snapshot));

    // 5. 监听系统全屏状态变更，确保全屏按钮高亮状态与实际状态实时同步
    const onFullscreenChange = (): void => {
      this.syncFullscreenButtonUi();
      ViewportEngine.recalculate();
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);

    // 6. 首次进入糖果小镇大厅
    this.enterLobby(false);
  }

  /**
   * 切换至糖果小镇大厅场景
   */
  public enterLobby(speakGreeting = false): void {
    this.teardownActiveScene();
    closeAllModals();
    ConfettiEngine.stop();

    this.mode = 'lobby';
    this.activeStageId = null;
    this.activeStageTitle = '';
    this.roundProgress = 0;
    this.replaySpeechText = '欢迎来到小兔甜甜糖果小镇！点一座糖果小屋开始玩游戏吧！';

    this.renderHud();

    if (this.sceneEl) {
      this.sceneEl.innerHTML = '';
      const activeMod = getModuleById(this.activeModuleId);
      this.lobbyCleanup = mountLobbyScene({
        mountEl: this.sceneEl,
        modules: getRegisteredModules(),
        activeModule: activeMod,
        onSelectSubject: (nextModId) => {
          this.activeModuleId = getModuleById(nextModId).id;
          StorageEngine.setActiveSubjectId(this.activeModuleId);
          this.enterLobby(false);
        },
        onEnterStage: (modId, stageId) => {
          this.enterStage(modId, stageId);
        }
      });
    }

    if (speakGreeting) {
      VoiceEngine.speak(this.replaySpeechText);
    }
  }

  /**
   * 进入指定学科模块的指定关卡（纯净全屏游戏舞台）
   */
  public enterStage(moduleId: string, stageId: string): void {
    const mod = getModuleById(moduleId);
    const descriptor = getStageDescriptor(mod.id, stageId);
    if (!descriptor) {
      showStageToast('未找到对应关卡，已返回糖果小镇');
      this.enterLobby(false);
      return;
    }

    this.teardownActiveScene();
    closeAllModals();
    ConfettiEngine.stop();

    this.mode = 'stage';
    this.activeModuleId = mod.id;
    this.activeStageId = descriptor.id;
    this.activeStageTitle = descriptor.title;
    this.roundProgress = 0;
    this.replaySpeechText = '';

    this.renderHud();

    if (!this.sceneEl) {
      return;
    }
    this.sceneEl.innerHTML = '';

    const difficultyId = StorageEngine.getModuleDifficulty(mod.id, mod.defaultDifficultyId);
    const controller = descriptor.createController();
    this.activeController = controller;

    const runtimeCtx: StageRuntimeContext = {
      mountEl: this.sceneEl,
      moduleId: mod.id,
      stageId: descriptor.id,
      difficultyId,
      clientToStagePoint: (cx, cy) => ViewportEngine.clientToStagePoint(cx, cy),
      rewardStar: (delta = 1) => this.handleRewardStar(delta),
      recordSkill: (skillKey, isCorrect) => {
        StorageEngine.recordSkill(mod.id, skillKey, isCorrect);
      },
      advanceRoundProgress: () => this.handleAdvanceRoundProgress(),
      setReplaySpeech: (text) => {
        this.replaySpeechText = text;
      },
      isPortraitLayout: () => ViewportEngine.getSnapshot().layout === 'portrait'
    };

    controller.mount(runtimeCtx);
  }

  /**
   * 彻底卸载当前活跃的大厅或关卡场景
   */
  private teardownActiveScene(): void {
    this.shellTimers.clearAll();
    VoiceEngine.stop();
    KeyboardDispatcher.clearStageHandler();
    clearAllFlyers();

    if (this.lobbyCleanup) {
      this.lobbyCleanup();
      this.lobbyCleanup = null;
    }

    if (this.activeController) {
      this.activeController.unmount();
      this.activeController = null;
    }
  }

  /**
   * 发放星星奖励，实时刷新 HUD 星星计数并检测贴纸解锁惊喜
   */
  private handleRewardStar(delta: number): void {
    const newlyUnlocked = StorageEngine.addStars(delta);
    const starNumEl = document.getElementById('hudStarCount');
    if (starNumEl) {
      starNumEl.textContent = String(StorageEngine.getData().stars);
    }

    if (newlyUnlocked) {
      AudioEngine.stickerUnlock();
      ConfettiEngine.burst(58);
      showStageToast(
        `惊喜解锁新贴纸：${newlyUnlocked.emoji} ${newlyUnlocked.name}！点星星打开贴纸册看看吧`,
        3600
      );
    }
  }

  /**
   * 推进当前 5 题一小轮进度槽；达成 5 题后弹出通关结算礼盒
   */
  private handleAdvanceRoundProgress(): void {
    if (this.mode !== 'stage') {
      return;
    }

    this.roundProgress = Math.min(QUESTIONS_PER_ROUND, this.roundProgress + 1);
    this.syncRoundTrackUi();

    if (this.roundProgress >= QUESTIONS_PER_ROUND) {
      const stageIdSnapshot = this.activeStageId;
      const modIdSnapshot = this.activeModuleId;
      const titleSnapshot = this.activeStageTitle;

      this.shellTimers.setTimeout(() => {
        if (this.activeController) {
          this.activeController.unmount();
          this.activeController = null;
        }
        VoiceEngine.stop();
        ConfettiEngine.burst(72);
        VoiceEngine.speak(`太棒啦！你在${titleSnapshot}连续赢了5颗星星，本轮全通关！`);

        openRoundSettlementModal({
          stageTitle: titleSnapshot,
          roundStarsEarned: QUESTIONS_PER_ROUND,
          totalStars: StorageEngine.getData().stars,
          onReplayRound: () => {
            if (stageIdSnapshot) {
              this.enterStage(modIdSnapshot, stageIdSnapshot);
            } else {
              this.enterLobby(false);
            }
          },
          onBackToLobby: () => {
            this.enterLobby(false);
          }
        });
      }, 1250);
    }
  }

  /**
   * 生成语音开启/关闭开关按钮内部清晰可视化 DOM（双波纹绿标 vs 带叉灰标）
   */
  private buildVoiceToggleInnerHtml(enabled: boolean): string {
    return enabled
      ? `${hudIconSvg('speaker')}<span class="hud-btn-text">语音开</span>`
      : `${hudIconSvg('speaker-off')}<span class="hud-btn-text">已静音</span>`;
  }

  /**
   * 渲染顶部悬浮极简 HUD 导航栏
   */
  private renderHud(): void {
    if (!this.hudEl) return;

    if (this.hudCleanup) {
      this.hudCleanup();
      this.hudCleanup = null;
    }

    const save = StorageEngine.getData();
    const vp = ViewportEngine.getSnapshot();
    const orientBtnLabel = vp.layout === 'landscape' ? '切竖屏' : '切横屏';
    const showFullscreenBtn = ViewportEngine.isFullscreenSupported();

    const leftHtml =
      this.mode === 'lobby'
        ? `
          <div class="hud-brand-inline">
            <span class="hud-brand-avatar" aria-hidden="true">${animalSvg('bunny', 32, 'idle')}</span>
            <span class="hud-brand-name">小兔甜甜糖果屋</span>
          </div>
        `
        : `
          <button type="button" id="hudHomeBtn" class="hud-home-btn" title="返回糖果小镇大厅">
            ${hudIconSvg('home')}
            <span>小镇</span>
          </button>
          <span class="hud-stage-badge">${this.activeStageTitle}</span>
        `;

    const centerHtml =
      this.mode === 'stage'
        ? `<div class="hud-round-track" id="hudRoundTrack" aria-label="本轮闯关进度">${this.buildRoundDotsHtml()}</div>`
        : '';

    const replayBtnHtml =
      this.mode === 'stage'
        ? `
          <button type="button" id="hudReplayVoiceBtn" class="hud-icon-btn hud-replay-btn" title="重新朗读当前题目">
            ${hudIconSvg('replay')}
            <span class="hud-btn-text">读题</span>
          </button>
        `
        : '';

    const fullscreenBtnHtml = showFullscreenBtn
      ? `
        <button
          type="button"
          id="hudFullscreenBtn"
          class="hud-icon-btn ${ViewportEngine.isFullscreenActive() ? 'is-active' : ''}"
          title="切换全屏游戏模式"
          aria-label="切换全屏模式"
        >
          ${hudIconSvg('fullscreen')}
        </button>
      `
      : '';

    this.hudEl.innerHTML = `
      <div class="hud-bar">
        <div class="hud-left">${leftHtml}</div>
        <div class="hud-center">${centerHtml}</div>
        <div class="hud-right">
          ${replayBtnHtml}
          <button
            type="button"
            id="hudVoiceToggleBtn"
            class="hud-icon-btn ${save.voiceEnabled ? 'hud-voice-on' : 'hud-voice-off'}"
            title="${save.voiceEnabled ? '语音读题已开启，点击静音' : '语音读题已关闭，点击开启'}"
            aria-pressed="${save.voiceEnabled ? 'true' : 'false'}"
          >
            ${this.buildVoiceToggleInnerHtml(save.voiceEnabled)}
          </button>
          <button type="button" id="hudStarBtn" class="hud-star-pill" title="打开我的甜甜贴纸收集册">
            <span>★</span>
            <span id="hudStarCount">${save.stars}</span>
          </button>
          <button type="button" id="hudOrientBtn" class="hud-icon-btn" title="在横屏与竖屏模式间手动切换">
            ${hudIconSvg('rotate')}
            <span id="hudOrientLabel" class="hud-btn-text">${orientBtnLabel}</span>
          </button>
          ${fullscreenBtnHtml}
          <button
            type="button"
            id="hudParentHoldBtn"
            class="parent-hold-btn"
            title="家长安全门：长按 1.5 秒进入"
            aria-label="家长安全门，请长按1.5秒进入"
          >
            <svg class="parent-hold-ring" viewBox="0 0 40 40" aria-hidden="true">
              <circle class="parent-hold-ring-bg" cx="20" cy="20" r="17"></circle>
              <circle class="parent-hold-ring-fg" cx="20" cy="20" r="17"></circle>
            </svg>
            ${hudIconSvg('lock')}
          </button>
        </div>
      </div>
    `;

    this.bindHudEvents();
  }

  /**
   * 绑定 HUD 顶栏全部按钮交互与家长安全门长按 1.5 秒触发器
   */
  private bindHudEvents(): void {
    document.getElementById('hudHomeBtn')?.addEventListener('click', () => {
      AudioEngine.pop();
      this.enterLobby(false);
    });

    document.getElementById('hudVoiceToggleBtn')?.addEventListener('click', () => {
      const save = StorageEngine.getData();
      const nextVoice = !save.voiceEnabled;
      StorageEngine.setAudioPrefs(nextVoice, save.sfxEnabled);
      VoiceEngine.setEnabled(nextVoice);
      this.syncVoiceToggleUi();

      if (nextVoice) {
        AudioEngine.pop();
        const check = VoiceEngine.canSpeakRightNow();
        if (!check.ok) {
          showStageToast(check.reason ?? '当前环境暂不支持语音播报', 3200);
          return;
        }
        showStageToast('语音读题已开启', 1600);
        const textToRead = this.replaySpeechText || '语音读题已开启！';
        VoiceEngine.speak(textToRead);
      } else {
        AudioEngine.softDown();
        showStageToast('已静音，不再自动朗读', 1600);
      }
    });

    document.getElementById('hudReplayVoiceBtn')?.addEventListener('click', () => {
      AudioEngine.pop();
      const check = VoiceEngine.canSpeakRightNow();
      if (!check.ok) {
        showStageToast(check.reason ?? '当前环境暂不支持语音播报', 3200);
        return;
      }
      if (!VoiceEngine.isEnabled()) {
        showStageToast('当前处于静音状态，请点击右侧“已静音”开启声音', 2400);
        return;
      }
      if (this.replaySpeechText) {
        VoiceEngine.speak(this.replaySpeechText);
      }
    });

    document.getElementById('hudStarBtn')?.addEventListener('click', () => {
      AudioEngine.pop();
      openStickerAlbumModal();
    });

    document.getElementById('hudOrientBtn')?.addEventListener('click', () => {
      AudioEngine.pop();
      const nextPref = ViewportEngine.toggleOrientation();
      StorageEngine.setOrientationPref(nextPref);
      showStageToast(nextPref === 'portrait' ? '已切换为竖屏模式' : '已切换为横屏模式', 1600);
    });

    document.getElementById('hudFullscreenBtn')?.addEventListener('click', () => {
      AudioEngine.pop();
      void ViewportEngine.toggleFullscreen().then(() => {
        this.syncFullscreenButtonUi();
      });
    });

    const holdBtn = document.getElementById('hudParentHoldBtn');
    if (holdBtn) {
      this.hudCleanup = bindParentHoldButton(holdBtn, () => {
        openParentChallengeModal(() => {
          this.openParentCenter();
        });
      });
    }
  }

  /**
   * 将当前 StorageEngine 中的偏好状态一次性同步至全部运行时引擎（供导入/重置后复用）
   */
  private syncEnginesFromStorage(): void {
    const fresh = StorageEngine.getData();
    AudioEngine.setEnabled(fresh.sfxEnabled);
    VoiceEngine.setEnabled(fresh.voiceEnabled);
    VoiceEngine.setRate(fresh.voiceRate);
    ViewportEngine.setPreference(fresh.orientationPref);
    this.activeModuleId = getModuleById(fresh.activeSubjectId).id;
  }

  /**
   * 打开家长控制与动态多学科诊断报告中心
   */
  private openParentCenter(): void {
    openParentCenterModal({
      modules: getRegisteredModules(),
      onDifficultyChange: (modId, diffId) => {
        StorageEngine.setModuleDifficulty(modId, diffId);
        if (this.mode === 'stage' && this.activeModuleId === modId && this.activeStageId) {
          this.enterStage(modId, this.activeStageId);
        } else if (this.mode === 'lobby' && this.activeModuleId === modId) {
          this.enterLobby(false);
        }
      },
      onOrientationChange: (pref: OrientationPreference) => {
        StorageEngine.setOrientationPref(pref);
        ViewportEngine.setPreference(pref);
      },
      onAudioPrefsChange: () => {
        const d = StorageEngine.getData();
        VoiceEngine.setEnabled(d.voiceEnabled);
        VoiceEngine.setRate(d.voiceRate);
        AudioEngine.setEnabled(d.sfxEnabled);
        this.syncVoiceToggleUi();
      },
      onImportSuccess: () => {
        this.syncEnginesFromStorage();
        const stars = StorageEngine.getData().stars;
        this.enterLobby(false);
        showStageToast(`学习记录导入成功！已恢复 ${stars} 颗星星与全部设置`, 3000);
      },
      onResetAllData: () => {
        StorageEngine.resetAll();
        this.syncEnginesFromStorage();
        this.enterLobby(false);
        showStageToast('已清空全部记录，可以重新开始闯关啦！', 2400);
      }
    });
  }

  private syncVoiceToggleUi(): void {
    const btn = document.getElementById('hudVoiceToggleBtn');
    if (!btn) return;
    const enabled = VoiceEngine.isEnabled();
    btn.classList.toggle('hud-voice-on', enabled);
    btn.classList.toggle('hud-voice-off', !enabled);
    btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    btn.title = enabled ? '语音读题已开启，点击静音' : '语音读题已关闭，点击开启';
    btn.innerHTML = this.buildVoiceToggleInnerHtml(enabled);
  }

  private buildRoundDotsHtml(): string {
    let html = '';
    for (let i = 0; i < QUESTIONS_PER_ROUND; i += 1) {
      const cls =
        i < this.roundProgress ? 'is-done' : i === this.roundProgress ? 'is-current' : '';
      html += `<span class="hud-star-dot ${cls}" aria-hidden="true">★</span>`;
    }
    return html;
  }

  private syncRoundTrackUi(): void {
    const track = document.getElementById('hudRoundTrack');
    if (track) {
      track.innerHTML = this.buildRoundDotsHtml();
    }
  }

  private syncViewportIndicators(snapshot: ViewportSnapshot): void {
    const labelEl = document.getElementById('hudOrientLabel');
    if (labelEl) {
      labelEl.textContent = snapshot.layout === 'landscape' ? '切竖屏' : '切横屏';
    }
  }

  private syncFullscreenButtonUi(): void {
    const btn = document.getElementById('hudFullscreenBtn');
    if (btn) {
      btn.classList.toggle('is-active', ViewportEngine.isFullscreenActive());
    }
  }
}

export const GameApp = new GameAppImpl();

