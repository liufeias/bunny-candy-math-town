/**
 * =============================================================================
 * 高容错多学科持久化存储与学情统计服务（src/core/storage.ts）
 * 设计目标：
 *   1. 对 localStorage 读写执行全方位异常保护，兼容浏览器隐私模式与存储配额溢出。
 *   2. 对读取出的历史存档执行严格 Schema 清洗与字段归一化，防止版本升级导致崩溃。
 *   3. 支持多学科独立难度档位与能力维度统计（按 `${moduleId}:${skillKey}` 隔离存储）。
 * 本次扩展（v2.2.0）：
 *   - 导出全局统一的语音语速范围常量 VOICE_RATE_CONFIG 与常用档位预设 VOICE_RATE_PRESETS；
 *   - 持久化并严格校验 `voiceRate` 参数（合法区间 0.60 ~ 1.50，精度保留两位小数），
 *     兼容旧版无该字段的历史存档并自动平滑回退至 0.95x 柔和标准语速。
 * =============================================================================
 */

import type {
  CustomerProfile,
  OrientationPreference,
  SaveDataSchema,
  SkillStatRecord,
  StickerItem
} from './types';
import { clamp } from './utils';

export const STORAGE_KEY = 'bunny_candy_math_town_v2';

/** 全局统一的语音语速安全物理边界与默认配置（全端单一事实来源） */
export const VOICE_RATE_CONFIG = Object.freeze({
  min: 0.6,
  max: 1.5,
  defaultRate: 0.95,
  step: 0.05
});

/** 家长中心常用语速快捷档位预设（兼顾听障/低龄慢速启蒙与熟练孩童提速需求） */
export const VOICE_RATE_PRESETS: ReadonlyArray<{ label: string; rate: number }> = Object.freeze([
  { label: '慢速', rate: 0.75 },
  { label: '标准', rate: 0.95 },
  { label: '稍快', rate: 1.15 },
  { label: '快速', rate: 1.35 }
]);

/** 小动物顾客图鉴（供互动教学关卡随机出场陪伴） */
export const CUSTOMER_CATALOG: readonly CustomerProfile[] = Object.freeze([
  { id: 'bunny', name: '小兔妮妮', accentColor: '#f472b6' },
  { id: 'bear', name: '小熊布丁', accentColor: '#fb923c' },
  { id: 'cat', name: '小猫团团', accentColor: '#38bdf8' },
  { id: 'deer', name: '小鹿朵朵', accentColor: '#a78bfa' }
]);

/** 12 枚可爱贴纸收集册（每获得 3 颗星星解锁 1 枚，给予持续正向成就激励） */
export const STICKER_CATALOG: readonly StickerItem[] = Object.freeze([
  { id: 's1', name: '草莓糖果', requiredStars: 3, emoji: '🍓', bgColor: '#ffe4e6' },
  { id: 's2', name: '蝴蝶结', requiredStars: 6, emoji: '🎀', bgColor: '#fce7f3' },
  { id: 's3', name: '彩虹云朵', requiredStars: 9, emoji: '🌈', bgColor: '#e0f2fe' },
  { id: 's4', name: '甜蜜蛋糕', requiredStars: 12, emoji: '🧁', bgColor: '#fef3c7' },
  { id: 's5', name: '闪亮皇冠', requiredStars: 15, emoji: '👑', bgColor: '#fef9c3' },
  { id: 's6', name: '独角兽', requiredStars: 18, emoji: '🦄', bgColor: '#f3e8ff' },
  { id: 's7', name: '樱花花瓣', requiredStars: 21, emoji: '🌸', bgColor: '#fce7f3' },
  { id: 's8', name: '魔法棒糖', requiredStars: 24, emoji: '🍭', bgColor: '#ffedd5' },
  { id: 's9', name: '蝴蝶仙子', requiredStars: 27, emoji: '🦋', bgColor: '#dbeafe' },
  { id: 's10', name: '甜筒冰激凌', requiredStars: 30, emoji: '🍦', bgColor: '#fef3c7' },
  { id: 's11', name: '星星精灵', requiredStars: 33, emoji: '🌟', bgColor: '#fef9c3' },
  { id: 's12', name: '糖果城堡', requiredStars: 36, emoji: '🏰', bgColor: '#f3e8ff' }
]);

const VALID_ORIENTATIONS = new Set<OrientationPreference>(['auto', 'landscape', 'portrait']);

/**
 * 归一化并校验语速数值：防范 null / 空串 / NaN / 越界值污染存档
 */
export function normalizeVoiceRate(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return VOICE_RATE_CONFIG.defaultRate;
  }
  const bounded = clamp(raw, VOICE_RATE_CONFIG.min, VOICE_RATE_CONFIG.max, VOICE_RATE_CONFIG.defaultRate);
  return Math.round(bounded * 100) / 100;
}

class StorageEngineImpl {
  private state: SaveDataSchema = this.createDefaultState();

  /**
   * 构造默认初始存档对象
   */
  private createDefaultState(): SaveDataSchema {
    return {
      version: 2,
      stars: 0,
      voiceEnabled: true,
      voiceRate: VOICE_RATE_CONFIG.defaultRate,
      sfxEnabled: true,
      orientationPref: 'auto',
      activeSubjectId: 'place-value',
      moduleDifficulties: {
        'place-value': '11-20'
      },
      moduleFlags: {},
      stats: {}
    };
  }

  /**
   * 从本地存储加载并执行严格 Schema 清洗（向后兼容旧版无 voiceRate 字段的存档）
   */
  public load(): SaveDataSchema {
    let rawParsed: unknown = null;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        rawParsed = JSON.parse(raw);
      }
    } catch {
      rawParsed = null;
    }

    const def = this.createDefaultState();
    const src = rawParsed && typeof rawParsed === 'object' ? (rawParsed as Record<string, unknown>) : {};

    // 1. 清洗基础数值与开关字段
    const stars = Number.isFinite(Number(src.stars)) ? Math.max(0, Math.floor(Number(src.stars))) : 0;
    const voiceEnabled = typeof src.voiceEnabled === 'boolean' ? src.voiceEnabled : def.voiceEnabled;
    const voiceRate = normalizeVoiceRate(src.voiceRate);
    const sfxEnabled = typeof src.sfxEnabled === 'boolean' ? src.sfxEnabled : def.sfxEnabled;
    const orientationPref: OrientationPreference =
      typeof src.orientationPref === 'string' && VALID_ORIENTATIONS.has(src.orientationPref as OrientationPreference)
        ? (src.orientationPref as OrientationPreference)
        : def.orientationPref;
    const activeSubjectId =
      typeof src.activeSubjectId === 'string' && src.activeSubjectId.trim().length > 0
        ? src.activeSubjectId
        : def.activeSubjectId;

    // 2. 清洗多学科难度映射
    const moduleDifficulties: Record<string, string> = { ...def.moduleDifficulties };
    if (src.moduleDifficulties && typeof src.moduleDifficulties === 'object') {
      const rawDiffs = src.moduleDifficulties as Record<string, unknown>;
      for (const [k, v] of Object.entries(rawDiffs)) {
        if (typeof v === 'string' && v.length > 0) {
          moduleDifficulties[k] = v;
        }
      }
    }

    // 3. 清洗模块布尔标志位
    const moduleFlags: Record<string, boolean> = {};
    if (src.moduleFlags && typeof src.moduleFlags === 'object') {
      const rawFlags = src.moduleFlags as Record<string, unknown>;
      for (const [k, v] of Object.entries(rawFlags)) {
        if (typeof v === 'boolean') {
          moduleFlags[k] = v;
        }
      }
    }

    // 4. 清洗多学科能力统计明细
    const stats: Record<string, SkillStatRecord> = {};
    if (src.stats && typeof src.stats === 'object') {
      const rawStats = src.stats as Record<string, unknown>;
      for (const [k, v] of Object.entries(rawStats)) {
        if (v && typeof v === 'object') {
          const item = v as Record<string, unknown>;
          const total = Number.isFinite(Number(item.total)) ? Math.max(0, Math.floor(Number(item.total))) : 0;
          const ok = Number.isFinite(Number(item.ok)) ? Math.min(total, Math.max(0, Math.floor(Number(item.ok)))) : 0;
          stats[k] = { ok, total };
        }
      }
    }

    this.state = {
      version: 2,
      stars,
      voiceEnabled,
      voiceRate,
      sfxEnabled,
      orientationPref,
      activeSubjectId,
      moduleDifficulties,
      moduleFlags,
      stats
    };

    return this.state;
  }

  /**
   * 立即持久化当前完整存档
   */
  public save(): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // 隐私模式或存储配额不足时静默容错，保障前台运行不中断
    }
  }

  /** 获取只读存档快照 */
  public getData(): SaveDataSchema {
    return this.state;
  }

  /**
   * 奖励星星并检测是否解锁了新贴纸
   * @returns 若本次刚好解锁新贴纸则返回对应贴纸，否则返回 null
   */
  public addStars(delta = 1): StickerItem | null {
    const safeDelta = Math.max(1, Math.floor(delta));
    const prevStars = this.state.stars;
    this.state.stars = prevStars + safeDelta;
    this.save();

    const newlyUnlocked = STICKER_CATALOG.find(
      (item) => item.requiredStars > prevStars && item.requiredStars <= this.state.stars
    );
    return newlyUnlocked ?? null;
  }

  /**
   * 记录某一学科某一能力维度的练习表现
   */
  public recordSkill(moduleId: string, skillKey: string, isCorrect: boolean): void {
    const compositeKey = `${moduleId}:${skillKey}`;
    const current = this.state.stats[compositeKey] ?? { ok: 0, total: 0 };
    current.total += 1;
    if (isCorrect) {
      current.ok += 1;
    }
    this.state.stats[compositeKey] = current;
    this.save();
  }

  /**
   * 获取指定学科模块的各维度统计切片
   */
  public getModuleStats(moduleId: string): Record<string, SkillStatRecord> {
    const prefix = `${moduleId}:`;
    const result: Record<string, SkillStatRecord> = {};
    for (const [key, record] of Object.entries(this.state.stats)) {
      if (key.startsWith(prefix)) {
        const skillKey = key.slice(prefix.length);
        result[skillKey] = { ok: record.ok, total: record.total };
      }
    }
    return result;
  }

  /**
   * 获取指定学科当前选中的难度档位
   */
  public getModuleDifficulty(moduleId: string, fallbackId: string): string {
    return this.state.moduleDifficulties[moduleId] ?? fallbackId;
  }

  /**
   * 更新指定学科的难度档位
   */
  public setModuleDifficulty(moduleId: string, difficultyId: string): void {
    this.state.moduleDifficulties[moduleId] = difficultyId;
    this.save();
  }

  /**
   * 读取模块布尔标志位
   */
  public getModuleFlag(flagKey: string, fallback = false): boolean {
    const val = this.state.moduleFlags[flagKey];
    return typeof val === 'boolean' ? val : fallback;
  }

  /**
   * 写入模块布尔标志位
   */
  public setModuleFlag(flagKey: string, value: boolean): void {
    this.state.moduleFlags[flagKey] = value;
    this.save();
  }

  /**
   * 更新方向偏好并持久化
   */
  public setOrientationPref(pref: OrientationPreference): void {
    if (VALID_ORIENTATIONS.has(pref)) {
      this.state.orientationPref = pref;
      this.save();
    }
  }

  /**
   * 更新当前活跃学科 ID
   */
  public setActiveSubjectId(subjectId: string): void {
    this.state.activeSubjectId = subjectId;
    this.save();
  }

  /**
   * 更新语音与音效开关
   */
  public setAudioPrefs(voiceEnabled: boolean, sfxEnabled: boolean): void {
    this.state.voiceEnabled = voiceEnabled;
    this.state.sfxEnabled = sfxEnabled;
    this.save();
  }

  /**
   * 更新并持久化语音朗读语速（自动执行边界钳位与两位小数规整）
   * @returns 归一化后实际保存的语速倍速值
   */
  public setVoiceRate(rate: number): number {
    const normalized = normalizeVoiceRate(rate);
    this.state.voiceRate = normalized;
    this.save();
    return normalized;
  }

  /**
   * 家长清空全部学习记录与星星，重新开始
   */
  public resetAll(): void {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // 忽略异常
    }
    this.state = this.createDefaultState();
    this.save();
  }
}

export const StorageEngine = new StorageEngineImpl();

