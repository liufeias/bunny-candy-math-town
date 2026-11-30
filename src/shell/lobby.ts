/**
 * =============================================================================
 * 糖果小镇大厅场景渲染器（src/shell/lobby.ts）
 * 设计目标：
 *   1. 将“多学科游乐园地图”与“纯净关卡舞台”彻底分离，消除传统网页顶部导航噪音。
 *   2. 自动读取注册中心（registry.ts）中的全部学科插件：
 *      - 单学科时展示清爽的主题难度徽章；
 *      - 未来扩展多门学科（如认识钟表、20以内进退位加减法、认识人民币）时，
 *        自动呈现优雅的学科主题切换胶囊栏，无需修改大厅核心代码。
 *   3. 自适应横竖屏零滚动：横屏呈 4 列全景糖果小屋街景，竖屏自动转为 2×2 精致四宫格。
 *   4. 严格返回作用域清理函数（dispose），离开大厅时自动注销语音状态订阅，零泄漏。
 * =============================================================================
 */

import { AudioEngine } from '../core/audio';
import { StorageEngine } from '../core/storage';
import type { SubjectModulePlugin } from '../core/types';
import { VoiceEngine } from '../core/voice';
import { animalSvg, houseIconSvg } from '../ui/svg-factory';

/** 大厅渲染所需参数与事件回调契约 */
export interface LobbyRenderOptions {
  /** 大厅挂载容器（#sceneLayer） */
  mountEl: HTMLElement;
  /** 全平台已注册的全部学科插件列表 */
  modules: readonly SubjectModulePlugin[];
  /** 当前选中的学科插件对象 */
  activeModule: SubjectModulePlugin;
  /** 切换学科标签时的回调 */
  onSelectSubject: (moduleId: string) => void;
  /** 点击某座糖果小屋进入对应关卡时的回调 */
  onEnterStage: (moduleId: string, stageId: string) => void;
}

/**
 * 渲染糖果小镇大厅并绑定全部交互事件
 * @returns 场景卸载清理函数（进入关卡前由 GameApp 自动调用）
 */
export function mountLobbyScene(options: LobbyRenderOptions): () => void {
  const { mountEl, modules, activeModule, onSelectSubject, onEnterStage } = options;

  // 解析当前学科已保存的难度档位描述，用于温柔展示给家长与孩子
  const currentDiffId = StorageEngine.getModuleDifficulty(
    activeModule.id,
    activeModule.defaultDifficultyId
  );
  const currentDiffObj =
    activeModule.difficulties.find((d) => d.id === currentDiffId) ?? activeModule.difficulties[0];
  const diffLabel = currentDiffObj ? currentDiffObj.label : currentDiffId;

  // 若未来扩展了多门学科，自动展示横向学科切换胶囊栏；单学科时仅展示当前主题铭牌
  const subjectBarHtml =
    modules.length > 1
      ? `
        <div class="lobby-subject-bar" role="tablist" aria-label="选择学习主题">
          ${modules
            .map(
              (mod) => `
                <button
                  type="button"
                  role="tab"
                  aria-selected="${mod.id === activeModule.id ? 'true' : 'false'}"
                  class="subject-pill ${mod.id === activeModule.id ? 'active' : ''}"
                  data-subject-id="${mod.id}"
                >
                  <span>${mod.iconEmoji}</span>
                  <span>${mod.name}</span>
                </button>
              `
            )
            .join('')}
        </div>
      `
      : `
        <div class="lobby-subject-bar">
          <span class="subject-pill active" style="cursor:default;">
            <span>${activeModule.iconEmoji}</span>
            <span>${activeModule.name} · ${diffLabel}</span>
          </span>
        </div>
      `;

  // 根据当前学科声明的 stages 列表，动态生成立体草莓屋顶糖果小屋入口卡片
  const housesHtml = activeModule.stages
    .map(
      (stage) => `
        <button
          type="button"
          class="house-card"
          data-stage-id="${stage.id}"
          aria-label="进入${stage.badge} ${stage.title}，${stage.subtitle}"
          style="
            --house-accent: ${stage.accentColor};
            --house-dark: ${stage.darkColor};
            --house-bg: ${stage.bgColor};
            --house-border: ${stage.borderColor};
            --house-shadow: ${stage.shadowColor};
          "
        >
          <div class="house-roof">
            <span class="house-badge">${stage.badge}</span>
          </div>
          <div class="house-body">
            <div class="house-icon-wrap">
              ${houseIconSvg(stage.iconSvg)}
            </div>
            <div>
              <h2 class="house-title">${stage.title}</h2>
              <p class="house-desc">${stage.subtitle}</p>
            </div>
            <span class="house-play-tag">进去玩耍 ▶</span>
          </div>
        </button>
      `
    )
    .join('');

  mountEl.innerHTML = `
    <div class="lobby-scene">
      <!-- 顶部小兔迎宾横幅与多学科扩展入口栏 -->
      <section class="lobby-hero" aria-label="糖果小镇欢迎语">
        <div class="lobby-hero-left">
          <div class="guide-character char-mood-idle" id="lobbyBunnyAvatar" style="width:52px; height:52px;">
            ${animalSvg('bunny', 46, 'idle')}
          </div>
          <div>
            <h1 class="lobby-hero-title">欢迎来到小兔甜甜糖果小镇！</h1>
            <p class="lobby-hero-desc">点一座喜欢的糖果小屋，一起边玩魔法糖果、边赢闪亮贴纸吧～</p>
          </div>
        </div>
        ${subjectBarHtml}
      </section>

      <!-- 核心 4 座立体糖果小屋游乐园地图 -->
      <section class="lobby-houses-grid" id="lobbyHousesGrid" aria-label="游戏关卡小屋列表">
        ${housesHtml}
      </section>
    </div>
  `;

  // 订阅语音朗读状态：大厅欢迎语播报时，同步让小兔头像呈现生动说话表情
  const unsubVoice = VoiceEngine.subscribeSpeakingState((speaking) => {
    const avatar = mountEl.querySelector<HTMLElement>('#lobbyBunnyAvatar');
    if (!avatar) return;
    const mood = speaking ? 'talk' : 'idle';
    avatar.className = `guide-character char-mood-${mood}`;
    avatar.innerHTML = animalSvg('bunny', 46, mood);
  });

  // 绑定多学科切换胶囊点击事件
  mountEl.querySelectorAll<HTMLButtonElement>('.subject-pill[data-subject-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.subjectId;
      if (!targetId || targetId === activeModule.id) return;
      AudioEngine.pop();
      onSelectSubject(targetId);
    });
  });

  // 绑定糖果小屋点击入场事件（事件委托，高性能且代码整洁）
  const gridEl = mountEl.querySelector<HTMLElement>('#lobbyHousesGrid');
  const onGridClick = (e: Event): void => {
    const target = e.target instanceof Element ? e.target.closest<HTMLButtonElement>('.house-card') : null;
    if (!target) return;
    const stageId = target.dataset.stageId;
    if (!stageId) return;
    AudioEngine.pop();
    onEnterStage(activeModule.id, stageId);
  };
  gridEl?.addEventListener('click', onGridClick);

  // 点击迎宾小兔头像可主动触发亲切问候互动
  const bunnyAvatar = mountEl.querySelector<HTMLElement>('#lobbyBunnyAvatar');
  const onBunnyClick = (): void => {
    AudioEngine.pop();
    VoiceEngine.speak('你好呀小朋友！今天想去哪一座糖果小屋玩游戏呢？');
  };
  bunnyAvatar?.addEventListener('click', onBunnyClick);

  // 返回彻底清理函数
  return () => {
    unsubVoice();
    gridEl?.removeEventListener('click', onGridClick);
    bunnyAvatar?.removeEventListener('click', onBunnyClick);
  };
}

