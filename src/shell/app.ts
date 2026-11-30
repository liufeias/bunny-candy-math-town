/**
 * =============================================================================
 * 应用外壳与全局场景状态机中枢（src/shell/app.ts）
 * 核心职责：
 *   1. 统一编排底层全部核心引擎初始化顺序：
 *      存档加载 -> 防误触护盾 -> 单例键盘调度器 -> 音频/语音 -> 三态视口引擎。
 *   2. 管理双场景平滑路由：糖果小镇大厅（lobby） ↔ 纯净关卡舞台（stage），
 *      严格执行旧场景定时器、指针拖拽、语音与键盘监听的彻底销毁。
 *   3. 托管极简悬浮 HUD 顶栏：
 *      - 大厅态：品牌头像 + 贴纸册 + 横竖屏切换 + 全屏 + 家长安全门（长按1.5s）
 *      - 关卡态：返回小镇 + 关卡名 + 5题星星进度槽 + 重听语音 + 星星贴纸 + 切屏 + 家长安全门
 *   4. 管理“5 题一小轮”通关撒花结算礼盒闭环：
 *      在触发结算前先安全卸载当前关卡的自动切题定时器（同时保留胜利画面作为背景），
 *      彻底杜绝结算弹窗出现后后台仍自动切题并播报下一题语音的竞态隐患。
 *   5. 管理家长安全门两级防线：长按 1.5 秒环形确认 → 表内乘法口算验证 → 家长控制中心。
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

    // 1. 载入本地持久化存档，恢复用户上次的声音与横竖屏偏好
    const save = StorageEngine.load();
    this.activeModuleId = getModuleById(save.activeSubjectId).id;

    // 2. 启动儿童防误触安全护盾与全局唯一单例键盘调度器
    KidGuardEngine.init(() => {
      // Esc 键仅安全关闭当前打开的弹窗，不干扰系统
      closeAllModals();
    });
    KeyboardDispatcher.init();

    // 3. 初始化音频合成引擎与策略化中文语音引擎
    AudioEngine.setEnabled(save.sfxEnabled);
    AudioEngine.init();
    VoiceEngine.setEnabled(save.voiceEnabled);
    VoiceEngine.init();

    // 4. 启动跨端三态自适应视口引擎（手机默认横屏，支持手动切竖屏与 90° 虚拟横屏投影）
    ViewportEngine.init(save.orientationPref);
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
   * @param speakGreeting 是否播报温柔欢迎语音（避免首次无手势时触发部分浏览器语音拦截）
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

    // 构造隔离的关卡运行时上下文（遵循依赖倒置原则，关卡不直接耦合外壳内部状态）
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
   * 彻底卸载当前活跃的大厅或关卡场景（防止定时器、语音、拖拽或键盘回调残留）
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
   * 推进当前 5 题一小轮的进度槽；达成 5 题后在庆祝动画播完时弹出通关结算礼盒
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

      // 延迟 1.25 秒弹出通关结算礼盒（严格早于各关卡 1.95s~2.3s 的自动切题计时器）
      this.shellTimers.setTimeout(() => {
        // 先安全卸载当前关卡定时器（不清空 #sceneLayer DOM，保留胜利现场作为弹窗柔美背景）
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
   * 渲染顶部悬浮极简 HUD 导航栏（根据大厅态与关卡态精准切换信息密度）
   */
  private renderHud(): void {
    if (!this.hudEl) return;

    // 卸载旧 HUD 中家长安全门的长按监听器，防止重复绑定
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
          <button type="button" id="hudReplayVoiceBtn" class="hud-icon-btn" title="再听一遍题目语音">
            ${hudIconSvg('speaker')}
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
          <button type="button" id="hudStarBtn" class="hud-star-pill" title="打开我的甜甜贴纸收集册">
            <span>★</span>
            <span id="hudStarCount">${save.stars}</span>
          </button>
          <button type="button" id="hudOrientBtn" class="hud-icon-btn" title="在横屏与竖屏模式间手动切换">
            ${hudIconSvg('rotate')}
            <span id="hudOrientLabel">${orientBtnLabel}</span>
          </button>
          ${fullscreenBtnHtml}
          <!-- 家长安全门：必须长按 1.5 秒并答对简单乘法口算才能进入，严防低龄儿童误触 -->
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

    document.getElementById('hudReplayVoiceBtn')?.addEventListener('click', () => {
      AudioEngine.pop();
      if (!VoiceEngine.isEnabled()) {
        showStageToast('语音读题已关闭，可在家长中心开启');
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

    // 绑定第一重家长安全门（长按 1.5 秒） -> 解锁后触发第二重安全门（简单乘法口算）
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
   * 打开家长控制与动态多学科诊断报告中心
   */
  private openParentCenter(): void {
    openParentCenterModal({
      modules: getRegisteredModules(),
      onDifficultyChange: (modId, diffId) => {
        StorageEngine.setModuleDifficulty(modId, diffId);
        // 若孩子当前正好在该学科的关卡内，平滑重载关卡使新难度范围即时生效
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
        AudioEngine.setEnabled(d.sfxEnabled);
      },
      onResetAllData: () => {
        StorageEngine.resetAll();
        const fresh = StorageEngine.getData();
        AudioEngine.setEnabled(fresh.sfxEnabled);
        VoiceEngine.setEnabled(fresh.voiceEnabled);
        ViewportEngine.setPreference(fresh.orientationPref);
        this.activeModuleId = getModuleById(fresh.activeSubjectId).id;
        this.enterLobby(false);
        showStageToast('已清空全部记录，可以重新开始闯关啦！', 2400);
      }
    });
  }

  /**
   * 生成本轮 5 颗星星进度点 HTML
   */
  private buildRoundDotsHtml(): string {
    let html = '';
    for (let i = 0; i < QUESTIONS_PER_ROUND; i += 1) {
      const cls =
        i < this.roundProgress ? 'is-done' : i === this.roundProgress ? 'is-current' : '';
      html += `<span class="hud-star-dot ${cls}" aria-hidden="true">★</span>`;
    }
    return html;
  }

  /**
   * 局部无闪烁刷新本轮星星进度槽
   */
  private syncRoundTrackUi(): void {
    const track = document.getElementById('hudRoundTrack');
    if (track) {
      track.innerHTML = this.buildRoundDotsHtml();
    }
  }

  /**
   * 视口方向变更后，局部刷新 HUD 切屏按钮文字，绝不打断正在进行的关卡进度
   */
  private syncViewportIndicators(snapshot: ViewportSnapshot): void {
    const labelEl = document.getElementById('hudOrientLabel');
    if (labelEl) {
      labelEl.textContent = snapshot.layout === 'landscape' ? '切竖屏' : '切横屏';
    }
  }

  /**
   * 同步全屏按钮的激活高亮状态
   */
  private syncFullscreenButtonUi(): void {
    const btn = document.getElementById('hudFullscreenBtn');
    if (btn) {
      btn.classList.toggle('is-active', ViewportEngine.isFullscreenActive());
    }
  }
}

export const GameApp = new GameAppImpl();

