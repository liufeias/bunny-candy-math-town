/**
 * =============================================================================
 * 核心领域类型契约定义（src/core/types.ts）
 * 设计目标：
 *   1. 为整个多学科儿童益智游戏平台建立严格、完备的 TypeScript 类型体系。
 *   2. 明确“核心微内核”、“公共 UI 组件”与“学科知识插件”之间的接口边界，
 *      确保未来扩展认识钟表、20以内加减法、认识人民币、拼音识字等新模块时，
 *      只需实现本文件定义的标准插件契约即可无缝接入，核心代码零修改。
 * 本次扩展（v2.2.0）：
 *   - 在 SpeechProvider 策略接口中新增 `setRate(rate)` 与 `getRate()` 语速控制契约；
 *   - 在 SaveDataSchema 持久化协议中新增 `voiceRate` 字段，实现语速偏好跨会话自动记忆。
 * =============================================================================
 */

/** 用户屏幕方向偏好设置：自动（手机默认横屏）/ 强制横屏 / 强制竖屏 */
export type OrientationPreference = 'auto' | 'landscape' | 'portrait';

/** 舞台当前实际生效的版面模式 */
export type EffectiveLayout = 'landscape' | 'portrait';

/** 设备形态分类 */
export type DeviceCategory = 'desktop' | 'mobile';

/** 舞台本地二维坐标点（原点位于 #gameStageFrame 左上角） */
export interface StagePoint {
  x: number;
  y: number;
}

/** 视口自适应引擎运行时快照（供拖拽投影与飞行动画坐标换算使用） */
export interface ViewportSnapshot {
  /** 舞台逻辑宽度（CSS 像素） */
  logicalWidth: number;
  /** 舞台逻辑高度（CSS 像素） */
  logicalHeight: number;
  /** 舞台统一缩放倍率 */
  scale: number;
  /** 舞台顺时针旋转角度（0 表示正常显示，90 表示竖握手机下的虚拟横屏投影） */
  rotationDeg: 0 | 90;
  /** 当前生效的版面布局模式 */
  layout: EffectiveLayout;
  /** 设备形态（电脑/大平板归为 desktop，手机归为 mobile） */
  device: DeviceCategory;
  /** 用户当前设置的方向偏好 */
  preference: OrientationPreference;
}

/** 角色情绪动画状态（待机轻眨眼、说话动耳朵、开心蹦跳、歪头思考） */
export type CharacterMood = 'idle' | 'talk' | 'happy' | 'think';

/** 可爱小动物角色标识 */
export type AnimalId = 'bunny' | 'bear' | 'cat' | 'deer';

/** 小动物顾客档案 */
export interface CustomerProfile {
  id: AnimalId;
  name: string;
  accentColor: string;
}

/** 贴纸收集册单枚贴纸元数据 */
export interface StickerItem {
  id: string;
  name: string;
  /** 解锁所需的累计星星数量 */
  requiredStars: number;
  emoji: string;
  bgColor: string;
}

/** 全局统一键盘调度器派发的标准化按键动作 */
export type KeyboardAction =
  | { type: 'digit'; digit: string }
  | { type: 'backspace' }
  | { type: 'enter' }
  | { type: 'tab' };

/** 键盘事件监听回调签名 */
export type KeyboardActionHandler = (action: KeyboardAction) => void;

/** 语音播报策略接口（支持原生 TTS、在线音频降级与未来真人音频包统一语速调节） */
export interface SpeechProvider {
  init(): void;
  speak(text: string, audioClipKey?: string): void;
  stop(): void;
  setEnabled(enabled: boolean): void;
  isEnabled(): boolean;
  /** 设置语音朗读倍速（合法范围由 VOICE_RATE_CONFIG 统一约束，默认 0.95x） */
  setRate(rate: number): void;
  /** 获取当前生效的语音朗读倍速 */
  getRate(): number;
}

/** 单个能力维度的学习统计数据 */
export interface SkillStatRecord {
  ok: number;
  total: number;
}

/** 持久化存档数据结构契约（localStorage 存储协议） */
export interface SaveDataSchema {
  version: number;
  /** 累计获得的小星星总数 */
  stars: number;
  /** 中文语音自动读题开关 */
  voiceEnabled: boolean;
  /** 语音朗读倍速（0.60 ~ 1.50，默认 0.95 适配一年级儿童柔和听感） */
  voiceRate: number;
  /** 互动木琴音效开关 */
  sfxEnabled: boolean;
  /** 手机/网页横竖屏显示偏好 */
  orientationPref: OrientationPreference;
  /** 大厅当前选中的学科模块 ID */
  activeSubjectId: string;
  /** 各学科模块独立保存的难度档位 ID（例如 { 'place-value': '11-20' }） */
  moduleDifficulties: Record<string, string>;
  /** 各学科模块的自定义布尔标记（例如黑白试卷模式锁定） */
  moduleFlags: Record<string, boolean>;
  /** 跨学科能力统计记录，键名规范为 `${moduleId}:${skillKey}` */
  stats: Record<string, SkillStatRecord>;
}

/** 学科难度档位定义 */
export interface DifficultyOption {
  id: string;
  label: string;
  description: string;
}

/** 学科能力诊断维度定义（供家长中心报告动态生成进度条与辅导建议） */
export interface SkillDimensionDef {
  key: string;
  label: string;
}

/** 关卡传递给外壳的运行上下文（解耦关卡逻辑与外壳实现） */
export interface StageRuntimeContext {
  /** 关卡专属内容挂载根节点 */
  mountEl: HTMLElement;
  /** 所属学科模块 ID */
  moduleId: string;
  /** 当前关卡 ID */
  stageId: string;
  /** 当前生效的难度档位 ID */
  difficultyId: string;
  /** 将屏幕物理视口坐标 (clientX, clientY) 精确换算为舞台本地坐标 */
  clientToStagePoint(clientX: number, clientY: number): StagePoint;
  /** 奖励儿童指定数量的星星（自动检测贴纸解锁并触发庆祝） */
  rewardStar(delta?: number): void;
  /** 记录某项知识点的作答正误，纳入家长学情报告 */
  recordSkill(skillKey: string, isCorrect: boolean): void;
  /** 推进当前 5 题一小轮的星星进度（答满 5 题自动触发撒花结算礼盒） */
  advanceRoundProgress(): void;
  /** 临时设置顶部重听按钮对应的朗读文本 */
  setReplaySpeech(text: string): void;
  /** 查询当前是否处于竖屏布局 */
  isPortraitLayout(): boolean;
}

/** 单个游戏关卡控制器标准生命周期接口 */
export interface StageController {
  /** 挂载并启动关卡 */
  mount(ctx: StageRuntimeContext): void;
  /** 卸载关卡：必须在此彻底清理全部定时器、动画帧、拖拽实例与键盘监听 */
  unmount(): void;
}

/** 关卡卡片视觉与路由元数据 */
export interface StageDescriptor {
  id: string;
  /** 小屋左上角徽标（如“第 1 站”） */
  badge: string;
  /** 关卡主标题（如“魔法打包厂”） */
  title: string;
  /** 简短副标题（如“满十进一 · 自由探索”） */
  subtitle: string;
  /** 小屋主色调 */
  accentColor: string;
  /** 小屋深色描边与投影色 */
  darkColor: string;
  /** 小屋背景渐变底色 */
  bgColor: string;
  /** 小屋边框色 */
  borderColor: string;
  /** 小屋立体底边阴影色 */
  shadowColor: string;
  /** 小屋中央矢量图标键名 */
  iconSvg: string;
  /** 工厂方法：创建独立的关卡控制器实例 */
  createController(): StageController;
}

/**
 * =============================================================================
 * 学科知识插件标准契约（SubjectModulePlugin）
 * 任何新知识板块（如认识钟表、进退位加减法、图形与空间）只需实现此接口并注册，
 * 即可自动获得糖果小镇大厅入口、家长难度配置、学情诊断报告与横竖屏自适应能力。
 * =============================================================================
 */
export interface SubjectModulePlugin {
  /** 学科全局唯一标识（如 'place-value'） */
  id: string;
  /** 学科显示名称（如 '十位与个位'） */
  name: string;
  /** 适用年级标签（如 '一年级上册'） */
  gradeLabel: string;
  /** 学科图标 Emoji */
  iconEmoji: string;
  /** 默认难度档位 ID */
  defaultDifficultyId: string;
  /** 可选难度档位列表 */
  difficulties: readonly DifficultyOption[];
  /** 家长报告诊断能力维度列表 */
  skills: readonly SkillDimensionDef[];
  /** 该学科下的所有关卡描述列表 */
  stages: readonly StageDescriptor[];
  /** 根据孩子各维度的历史统计数据，生成个性化中文辅导建议 */
  buildParentAdvice(
    statsBySkill: Record<string, SkillStatRecord>,
    weakestSkillKey: string | null
  ): string;
}

