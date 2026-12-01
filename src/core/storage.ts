/**
 * =============================================================================
 * 高容错多学科持久化存储、学情统计与存档导入导出服务（src/core/storage.ts）
 * 设计目标：
 *   1. 对 localStorage 读写执行全方位异常保护，兼容浏览器隐私模式、file:// 沙箱
 *      与存储配额溢出，绝不因存储受限而导致白屏或交互中断。
 *   2. 启动期自动执行持久化探针检测（isPersistenceAvailable），明确感知当前环境是否
 *      可跨次保存进度，供家长中心展示克制、友好的状态说明。
 *   3. 提供企业级学习记录备份导出与校验导入能力（exportBackupJson / importBackupJson）：
 *      - 支持离线单文件跨版本升级、换手机/换平板无损迁移孩子的星星、贴纸与学情统计；
 *      - 严格校验文件大小、JSON 合法性、应用指纹标识与字段结构，彻底防御损坏文件、
 *        无关配置文件以及原型链污染（__proto__ / constructor / prototype）风险。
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

/** 本地存储可用性探针临时键名 */
const STORAGE_PROBE_KEY = '__bunny_candy_storage_probe__';

/** 备份导出文件格式协议标识与版本 */
const BACKUP_APP_ID = 'bunny-candy-math-town';
const BACKUP_FORMAT_VERSION = 1;

/** 允许导入的最大备份文件字符长度（512KB，防止误选大型图片或视频造成内存飙升） */
const MAX_IMPORT_JSON_LENGTH = 512 * 1024;

/** 防原型链污染黑名单键名集合 */
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** 全局统一的语音语速安全物理边界与默认配置（全端单一事实来源） */
export const VOICE_RATE_CONFIG = Object.freeze({
  min: 0.6,
  max: 1.5,
  defaultRate: 0.95,
  step: 0.05
});

/** 家长中心常用语速快捷档位预设（兼顾低龄慢速启蒙与熟练孩童提速需求） */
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

/** 备份导出文件标准化信封结构 */
export interface BackupFileEnvelope {
  app: string;
  formatVersion: number;
  exportedAt: string;
  data: SaveDataSchema;
}

/** 备份导入执行结果联合类型 */
export type BackupImportResult =
  | { ok: true; data: SaveDataSchema }
  | { ok: false; message: string };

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

/**
 * 校验对象键名是否安全（阻断原型链污染及超长异常键）
 */
function isSafeRecordKey(key: string): boolean {
  return key.length > 0 && key.length <= 100 && !FORBIDDEN_OBJECT_KEYS.has(key);
}

class StorageEngineImpl {
  private state: SaveDataSchema = this.createDefaultState();
  private persistenceAvailable = true;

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
   * 探测当前运行环境（特别是 file:// 或安卓 content:// 本地打开场景）是否支持持久化写入
   */
  private probeLocalStorage(): boolean {
    try {
      if (typeof window === 'undefined' || !window.localStorage) {
        return false;
      }
      window.localStorage.setItem(STORAGE_PROBE_KEY, '1');
      const readBack = window.localStorage.getItem(STORAGE_PROBE_KEY);
      window.localStorage.removeItem(STORAGE_PROBE_KEY);
      return readBack === '1';
    } catch {
      return false;
    }
  }

  /**
   * 统一严格 Schema 清洗与防污染归一化（供 load() 与 importBackupJson() 共同复用）
   */
  private sanitizeSchema(rawParsed: unknown): SaveDataSchema {
    const def = this.createDefaultState();
    const src = rawParsed && typeof rawParsed === 'object' ? (rawParsed as Record<string, unknown>) : {};

    // 1. 清洗基础数值与开关字段（星星数安全上限 999999 防溢出）
    const rawStars = Number(src.stars);
    const stars = Number.isFinite(rawStars) ? Math.min(999999, Math.max(0, Math.floor(rawStars))) : 0;
    const voiceEnabled = typeof src.voiceEnabled === 'boolean' ? src.voiceEnabled : def.voiceEnabled;
    const voiceRate = normalizeVoiceRate(src.voiceRate);
    const sfxEnabled = typeof src.sfxEnabled === 'boolean' ? src.sfxEnabled : def.sfxEnabled;
    const orientationPref: OrientationPreference =
      typeof src.orientationPref === 'string' && VALID_ORIENTATIONS.has(src.orientationPref as OrientationPreference)
        ? (src.orientationPref as OrientationPreference)
        : def.orientationPref;
    const activeSubjectId =
      typeof src.activeSubjectId === 'string' &&
      src.activeSubjectId.trim().length > 0 &&
      src.activeSubjectId.trim().length <= 64
        ? src.activeSubjectId.trim()
        : def.activeSubjectId;

    // 2. 清洗多学科难度映射
    const moduleDifficulties: Record<string, string> = { ...def.moduleDifficulties };
    if (src.moduleDifficulties && typeof src.moduleDifficulties === 'object') {
      const rawDiffs = src.moduleDifficulties as Record<string, unknown>;
      for (const [k, v] of Object.entries(rawDiffs)) {
        if (isSafeRecordKey(k) && typeof v === 'string' && v.trim().length > 0 && v.length <= 48) {
          moduleDifficulties[k] = v.trim();
        }
      }
    }

    // 3. 清洗模块布尔标志位
    const moduleFlags: Record<string, boolean> = {};
    if (src.moduleFlags && typeof src.moduleFlags === 'object') {
      const rawFlags = src.moduleFlags as Record<string, unknown>;
      for (const [k, v] of Object.entries(rawFlags)) {
        if (isSafeRecordKey(k) && typeof v === 'boolean') {
          moduleFlags[k] = v;
        }
      }
    }

    // 4. 清洗多学科能力统计明细
    const stats: Record<string, SkillStatRecord> = {};
    if (src.stats && typeof src.stats === 'object') {
      const rawStats = src.stats as Record<string, unknown>;
      for (const [k, v] of Object.entries(rawStats)) {
        if (isSafeRecordKey(k) && v && typeof v === 'object') {
          const item = v as Record<string, unknown>;
          const rawTotal = Number(item.total);
          const rawOk = Number(item.ok);
          const total = Number.isFinite(rawTotal)
            ? Math.min(999999, Math.max(0, Math.floor(rawTotal)))
            : 0;
          const ok = Number.isFinite(rawOk) ? Math.min(total, Math.max(0, Math.floor(rawOk))) : 0;
          stats[k] = { ok, total };
        }
      }
    }

    return {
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
  }

  /**
   * 从本地存储加载并执行持久化探针与严格 Schema 清洗
   */
  public load(): SaveDataSchema {
    this.persistenceAvailable = this.probeLocalStorage();

    let rawParsed: unknown = null;
    if (this.persistenceAvailable) {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw) {
          rawParsed = JSON.parse(raw);
        }
      } catch {
        rawParsed = null;
      }
    }

    this.state = this.sanitizeSchema(rawParsed);
    return this.state;
  }

  /**
   * 立即持久化当前完整存档；写入受限时平滑退化为当前会话内存态
   */
  public save(): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
      this.persistenceAvailable = true;
    } catch {
      this.persistenceAvailable = false;
    }
  }

  /**
   * 查询当前浏览器打开方式是否支持持久化保存学习记录
   */
  public isPersistenceAvailable(): boolean {
    return this.persistenceAvailable;
  }

  /** 获取当前存档引用快照 */
  public getData(): SaveDataSchema {
    return this.state;
  }

  /**
   * 生成带日期标识的中文备份文件名（用于浏览器一键下载保存）
   */
  public buildBackupFilename(): string {
    const now = new Date();
    const pad = (n: number): string => String(n).padStart(2, '0');
    const dateStamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    return `小兔甜甜糖果屋-学习记录-${dateStamp}.json`;
  }

  /**
   * 导出标准化 JSON 学习记录备份字符串（含应用标识、格式版本、导出时间与完整数据）
   */
  public exportBackupJson(): string {
    const cleanSnapshot = this.sanitizeSchema(this.state);
    const envelope: BackupFileEnvelope = {
      app: BACKUP_APP_ID,
      formatVersion: BACKUP_FORMAT_VERSION,
      exportedAt: new Date().toISOString(),
      data: cleanSnapshot
    };
    return `${JSON.stringify(envelope, null, 2)}\n`;
  }

  /**
   * 校验并导入学习记录备份 JSON（支持标准导出信封格式与原始存档格式，防御非法/损坏文件）
   */
  public importBackupJson(rawText: string): BackupImportResult {
    if (typeof rawText !== 'string' || rawText.trim().length === 0) {
      return { ok: false, message: '导入失败：所选文件内容为空，请选择正确的学习记录备份文件。' };
    }

    if (rawText.length > MAX_IMPORT_JSON_LENGTH) {
      return { ok: false, message: '导入失败：文件体积过大，请选择本应用导出的 JSON 备份文件。' };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return { ok: false, message: '导入失败：文件不是合法的 JSON 格式，可能已损坏或选错了文件。' };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, message: '导入失败：备份文件数据结构无效，请重新导出后再试。' };
    }

    const record = parsed as Record<string, unknown>;
    let payload: unknown = null;

    // 优先匹配标准导出信封（强校验应用标识，防止误导其他网站的 JSON 文件）
    if (record.app === BACKUP_APP_ID && record.data && typeof record.data === 'object' && !Array.isArray(record.data)) {
      payload = record.data;
    } else if (
      typeof record.version === 'number' &&
      typeof record.stars === 'number' &&
      record.stats &&
      typeof record.stats === 'object'
    ) {
      // 兼容直接导入未包裹信封的原始 SaveDataSchema 数据
      payload = record;
    } else {
      return {
        ok: false,
        message: '导入失败：该文件不是“小兔甜甜糖果屋”导出的学习记录备份文件。'
      };
    }

    const sanitized = this.sanitizeSchema(payload);
    this.state = sanitized;
    this.save();

    return { ok: true, data: this.state };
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

