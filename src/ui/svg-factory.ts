/**
 * =============================================================================
 * 绘本级纯矢量 SVG 美术工厂（src/ui/svg-factory.ts）
 * 设计目标：
 *   1. 全站美术资源纯内联 SVG 矢量生成，任意缩放倍率和 4K/Retina 屏下均锐利清晰，
 *      且零额外图片网络请求。
 *   2. 教学视觉严谨性：
 *      - 十位礼盒内部清晰展示 2 排 × 5 列 = 10 颗糖果与醒目“10”角标，让孩子一眼看透本质。
 *      - 按钮内嵌迷你礼盒与迷你单糖矢量图标，实现“去文字化”直观操作。
 *   3. 角色情绪表现力：小兔/小熊/小猫/小鹿支持 idle / talk / happy / think 四种
 *      眼神与表情微变，给一年级小女孩温暖生动的情绪陪伴。
 *   4. 本次升级：在 HUD 图标库中新增带清晰静音斜杠的 `speaker-off` 图标与专属
 *      `replay` 读题重播图标，让声音开启/关闭状态一眼可辨。
 * =============================================================================
 */

import type { AnimalId, CharacterMood } from '../core/types';

/** 唯一渐变 ID 计数器，避免同页多个 SVG 渐变定义冲突 */
let svgGradientSeed = 0;

/**
 * 1 整盒装满 10 颗糖的暖蜜桃橙蝴蝶结礼盒（代表 1 个十）
 */
export function tenBoxSvg(): string {
  svgGradientSeed += 1;
  const gradId = `tbox_g_${svgGradientSeed}`;
  return `
    <svg viewBox="0 0 92 64" aria-label="1整盒10颗糖">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#ffedd5"/>
          <stop offset="100%" stop-color="#fed7aa"/>
        </linearGradient>
      </defs>
      <!-- 顶部橙色丝带蝴蝶结 -->
      <path d="M46 11 C38 2, 26 4, 30 12 C34 15, 42 14, 46 12 Z" fill="#f97316"/>
      <path d="M46 11 C54 2, 66 4, 62 12 C58 15, 50 14, 46 12 Z" fill="#f97316"/>
      <circle cx="46" cy="11.5" r="3.6" fill="#ea580c"/>
      <!-- 礼盒圆角外壳 -->
      <rect x="4" y="13" width="84" height="47" rx="10" fill="url(#${gradId})" stroke="#ea580c" stroke-width="2.6"/>
      <!-- 透明糖果橱窗，清晰排布 2×5 = 10 颗五彩糖果 -->
      <rect x="10" y="20" width="72" height="33" rx="6" fill="#ffffff" stroke="#fdba74" stroke-width="1.5"/>
      <circle cx="19" cy="29" r="4.6" fill="#fb7185"/>
      <circle cx="32.5" cy="29" r="4.6" fill="#fb923c"/>
      <circle cx="46" cy="29" r="4.6" fill="#facc15"/>
      <circle cx="59.5" cy="29" r="4.6" fill="#4ade80"/>
      <circle cx="73" cy="29" r="4.6" fill="#38bdf8"/>
      <circle cx="19" cy="43.5" r="4.6" fill="#c084fc"/>
      <circle cx="32.5" cy="43.5" r="4.6" fill="#f472b6"/>
      <circle cx="46" cy="43.5" r="4.6" fill="#fb923c"/>
      <circle cx="59.5" cy="43.5" r="4.6" fill="#38bdf8"/>
      <circle cx="73" cy="43.5" r="4.6" fill="#fb7185"/>
      <!-- 左上角“10”清晰角标 -->
      <rect x="4.5" y="9" width="23" height="14.5" rx="7.2" fill="#ea580c"/>
      <text x="16" y="19.8" text-anchor="middle" fill="#ffffff" font-size="10.2" font-weight="900">10</text>
    </svg>
  `;
}

/**
 * 1 颗天蓝色包装单颗糖果（代表 1 个一）
 */
export function singleCandySvg(variantIndex = 0): string {
  const palette = ['#38bdf8', '#60a5fa', '#22d3ee', '#7dd3fc'];
  const fill = palette[Math.abs(variantIndex) % palette.length];
  return `
    <svg viewBox="0 0 56 48" aria-label="1颗散糖">
      <polygon points="4,13 17,22 17,26 4,35 8,24" fill="${fill}" opacity="0.88"/>
      <polygon points="52,13 39,22 39,26 52,35 48,24" fill="${fill}" opacity="0.88"/>
      <ellipse cx="28" cy="24" rx="14" ry="12.5" fill="${fill}" stroke="#0284c7" stroke-width="2.3"/>
      <path d="M20 20 Q28 14 36 20" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.85"/>
      <path d="M21 28 Q28 33 35 28" fill="none" stroke="#e0f2fe" stroke-width="1.8" stroke-linecap="round" opacity="0.78"/>
      <circle cx="23" cy="19" r="2.3" fill="#ffffff" opacity="0.92"/>
    </svg>
  `;
}

/**
 * 按钮内嵌迷你礼盒图标（图形自解释，不识字也能一眼看懂操作对象）
 */
export function miniBoxIconSvg(): string {
  return `
    <svg viewBox="0 0 28 22" width="24" height="20" aria-hidden="true">
      <path d="M14 4 C10 0, 6 1, 8 4.5 Z M14 4 C18 0, 22 1, 20 4.5 Z" fill="#fff7ed"/>
      <rect x="2" y="5" width="24" height="15" rx="4" fill="#fff7ed" stroke="#ffffff" stroke-width="1.6"/>
      <text x="14" y="16" text-anchor="middle" fill="#ea580c" font-size="9.5" font-weight="900">10</text>
    </svg>
  `;
}

/**
 * 按钮内嵌迷你单颗糖图标
 */
export function miniCandyIconSvg(): string {
  return `
    <svg viewBox="0 0 28 22" width="24" height="20" aria-hidden="true">
      <polygon points="1,6 8,10 8,12 1,16 3,11" fill="#e0f2fe"/>
      <polygon points="27,6 20,10 20,12 27,16 25,11" fill="#e0f2fe"/>
      <ellipse cx="14" cy="11" rx="7.5" ry="6.8" fill="#ffffff" stroke="#e0f2fe" stroke-width="1.2"/>
      <text x="14" y="14.5" text-anchor="middle" fill="#0284c7" font-size="9.5" font-weight="900">1</text>
    </svg>
  `;
}

/**
 * 带 4 态情绪微表情的可爱小动物头像（小兔/小熊/小猫/小鹿）
 * @param animalId 动物标识
 * @param size 渲染尺寸（px）
 * @param mood 情绪状态：idle（温柔微笑）/ talk（张嘴说话）/ happy（弯眼大笑）/ think（歪嘴思考）
 */
export function animalSvg(animalId: AnimalId = 'bunny', size = 48, mood: CharacterMood = 'idle'): string {
  const buildEyesAndMouth = (eyeY: number, mouthY: number, strokeColor: string): string => {
    const eyes =
      mood === 'happy'
        ? `<path d="M20.5 ${eyeY + 1} Q24.5 ${eyeY - 4} 28.5 ${eyeY + 1}" fill="none" stroke="#1e293b" stroke-width="2.6" stroke-linecap="round"/>
           <path d="M35.5 ${eyeY + 1} Q39.5 ${eyeY - 4} 43.5 ${eyeY + 1}" fill="none" stroke="#1e293b" stroke-width="2.6" stroke-linecap="round"/>`
        : `<circle cx="24.5" cy="${eyeY}" r="2.9" fill="#1e293b"/>
           <circle cx="39.5" cy="${eyeY}" r="2.9" fill="#1e293b"/>
           <circle cx="25.6" cy="${eyeY - 1}" r="1.05" fill="#ffffff"/>
           <circle cx="40.6" cy="${eyeY - 1}" r="1.05" fill="#ffffff"/>`;

    let mouth = `<path d="M28 ${mouthY} Q32 ${mouthY + 3.8} 36 ${mouthY}" fill="none" stroke="${strokeColor}" stroke-width="2.1" stroke-linecap="round"/>`;
    if (mood === 'talk') {
      mouth = `<ellipse cx="32" cy="${mouthY + 1.4}" rx="3.4" ry="2.8" fill="#fb7185" stroke="${strokeColor}" stroke-width="1.4"/>`;
    } else if (mood === 'happy') {
      mouth = `<path d="M27 ${mouthY - 0.5} Q32 ${mouthY + 6} 37 ${mouthY - 0.5} Z" fill="#fb7185" stroke="${strokeColor}" stroke-width="1.4"/>`;
    } else if (mood === 'think') {
      mouth = `<path d="M29 ${mouthY + 1.5} Q32 ${mouthY - 0.5} 35 ${mouthY + 1.5}" fill="none" stroke="${strokeColor}" stroke-width="2.1" stroke-linecap="round"/>`;
    }

    return `${eyes}${mouth}`;
  };

  switch (animalId) {
    case 'bear':
      return `
        <svg viewBox="0 0 64 64" width="${size}" height="${size}" aria-label="小熊布丁">
          <circle cx="17" cy="18" r="10" fill="#d97706"/>
          <circle cx="17" cy="18" r="5" fill="#fde68a"/>
          <circle cx="47" cy="18" r="10" fill="#d97706"/>
          <circle cx="47" cy="18" r="5" fill="#fde68a"/>
          <circle cx="32" cy="35" r="22" fill="#f59e0b"/>
          <ellipse cx="32" cy="41" rx="10" ry="8" fill="#fef3c7"/>
          <ellipse cx="32" cy="37.5" rx="3.5" ry="2.5" fill="#78350f"/>
          <circle cx="18" cy="39" r="3.2" fill="#fb7185" opacity="0.5"/>
          <circle cx="46" cy="39" r="3.2" fill="#fb7185" opacity="0.5"/>
          ${buildEyesAndMouth(32, 42.5, '#78350f')}
        </svg>
      `;

    case 'cat':
      return `
        <svg viewBox="0 0 64 64" width="${size}" height="${size}" aria-label="小猫团团">
          <polygon points="14,30 16,10 30,22" fill="#bae6fd" stroke="#0284c7" stroke-width="2"/>
          <polygon points="50,30 48,10 34,22" fill="#bae6fd" stroke="#0284c7" stroke-width="2"/>
          <circle cx="32" cy="36" r="21" fill="#e0f2fe" stroke="#0284c7" stroke-width="2"/>
          <polygon points="29,39 35,39 32,42" fill="#f472b6"/>
          <circle cx="19" cy="40" r="3" fill="#f472b6" opacity="0.45"/>
          <circle cx="45" cy="40" r="3" fill="#f472b6" opacity="0.45"/>
          ${buildEyesAndMouth(34, 44, '#0369a1')}
        </svg>
      `;

    case 'deer':
      return `
        <svg viewBox="0 0 64 64" width="${size}" height="${size}" aria-label="小鹿朵朵">
          <path d="M22 18 L18 6 M22 12 L26 9 M42 18 L46 6 M42 12 L38 9" stroke="#a855f7" stroke-width="3" stroke-linecap="round"/>
          <ellipse cx="14" cy="26" rx="7" ry="4" fill="#e9d5ff"/>
          <ellipse cx="50" cy="26" rx="7" ry="4" fill="#e9d5ff"/>
          <circle cx="32" cy="37" r="20" fill="#f3e8ff" stroke="#a855f7" stroke-width="2"/>
          <circle cx="32" cy="40" r="3" fill="#ec4899"/>
          ${buildEyesAndMouth(35, 44.5, '#7e22ce')}
        </svg>
      `;

    case 'bunny':
    default:
      return `
        <svg viewBox="0 0 64 64" width="${size}" height="${size}" aria-label="小兔妮妮">
          <ellipse cx="22" cy="17" rx="6.5" ry="15" transform="rotate(-10 22 17)" fill="#ffffff" stroke="#f472b6" stroke-width="2.2"/>
          <ellipse cx="22" cy="18" rx="3" ry="9" transform="rotate(-10 22 18)" fill="#fbcfe8"/>
          <ellipse cx="42" cy="17" rx="6.5" ry="15" transform="rotate(10 42 17)" fill="#ffffff" stroke="#f472b6" stroke-width="2.2"/>
          <ellipse cx="42" cy="18" rx="3" ry="9" transform="rotate(10 42 18)" fill="#fbcfe8"/>
          <circle cx="32" cy="40" r="19" fill="#ffffff" stroke="#f472b6" stroke-width="2.2"/>
          <ellipse cx="32" cy="42.5" rx="2.8" ry="2" fill="#f472b6"/>
          <circle cx="19" cy="43" r="3.4" fill="#fbcfe8"/>
          <circle cx="45" cy="43" r="3.4" fill="#fbcfe8"/>
          ${buildEyesAndMouth(38, 46, '#db2777')}
        </svg>
      `;
  }
}

/**
 * 糖果小镇大厅小屋专属矢量插画图标
 */
export function houseIconSvg(iconKey: string): string {
  switch (iconKey) {
    case 'factory':
      return `
        <svg viewBox="0 0 64 64" width="60" height="60" aria-hidden="true">
          <rect x="8" y="20" width="48" height="32" rx="9" fill="#ffedd5" stroke="#ea580c" stroke-width="2.8"/>
          <path d="M32 18 C25 8, 16 11, 20 18 Z M32 18 C39 8, 48 11, 44 18 Z" fill="#f97316"/>
          <circle cx="32" cy="18" r="3.5" fill="#ea580c"/>
          <circle cx="20" cy="32" r="4" fill="#fb7185"/>
          <circle cx="32" cy="32" r="4" fill="#facc15"/>
          <circle cx="44" cy="32" r="4" fill="#38bdf8"/>
          <circle cx="20" cy="43" r="4" fill="#4ade80"/>
          <circle cx="32" cy="43" r="4" fill="#c084fc"/>
          <circle cx="44" cy="43" r="4" fill="#fb923c"/>
        </svg>
      `;
    case 'shop':
      return `
        <svg viewBox="0 0 64 64" width="60" height="60" aria-hidden="true">
          <rect x="10" y="24" width="44" height="28" rx="8" fill="#fdf2f8" stroke="#ec4899" stroke-width="2.8"/>
          <path d="M8 26 L14 12 L50 12 L56 26 Z" fill="#f472b6" stroke="#db2777" stroke-width="2.4" stroke-linejoin="round"/>
          <rect x="23" y="34" width="18" height="18" rx="4" fill="#bae6fd" stroke="#0284c7" stroke-width="2.2"/>
          <circle cx="32" cy="20" r="3" fill="#ffffff"/>
          <circle cx="21" cy="20" r="3" fill="#ffffff"/>
          <circle cx="43" cy="20" r="3" fill="#ffffff"/>
        </svg>
      `;
    case 'apartment':
      return `
        <svg viewBox="0 0 64 64" width="60" height="60" aria-hidden="true">
          <rect x="8" y="16" width="22" height="36" rx="7" fill="#ffedd5" stroke="#ea580c" stroke-width="2.6"/>
          <rect x="34" y="16" width="22" height="36" rx="7" fill="#e0f2fe" stroke="#0284c7" stroke-width="2.6"/>
          <text x="19" y="41" text-anchor="middle" fill="#c2410c" font-size="18" font-weight="900">十</text>
          <text x="45" y="41" text-anchor="middle" fill="#0369a1" font-size="18" font-weight="900">个</text>
        </svg>
      `;
    case 'magic-exam':
      return `
        <svg viewBox="0 0 64 64" width="60" height="60" aria-hidden="true">
          <rect x="12" y="10" width="34" height="44" rx="7" fill="#ffffff" stroke="#9333ea" stroke-width="2.6"/>
          <line x1="19" y1="22" x2="39" y2="22" stroke="#d8b4fe" stroke-width="3" stroke-linecap="round"/>
          <line x1="19" y1="32" x2="35" y2="32" stroke="#d8b4fe" stroke-width="3" stroke-linecap="round"/>
          <line x1="19" y1="42" x2="31" y2="42" stroke="#d8b4fe" stroke-width="3" stroke-linecap="round"/>
          <circle cx="44" cy="42" r="11" fill="#fef08a" stroke="#d97706" stroke-width="2.4"/>
          <text x="44" y="47" text-anchor="middle" fill="#b45309" font-size="14" font-weight="900">★</text>
        </svg>
      `;
    default:
      return `
        <svg viewBox="0 0 64 64" width="60" height="60" aria-hidden="true">
          <circle cx="32" cy="32" r="22" fill="#fce7f3" stroke="#ec4899" stroke-width="3"/>
          <text x="32" y="40" text-anchor="middle" fill="#9d174d" font-size="24" font-weight="900">★</text>
        </svg>
      `;
  }
}

/**
 * 极简圆润 HUD 矢量图标集
 * 明确区分 `speaker`（开启发声双波纹）、`speaker-off`（静音红斜杠）与 `replay`（重新读题）
 */
export function hudIconSvg(
  name: 'home' | 'speaker' | 'speaker-off' | 'replay' | 'rotate' | 'fullscreen' | 'lock' | 'wand'
): string {
  switch (name) {
    case 'home':
      return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 001 1h12a1 1 0 001-1V9.5"/></svg>`;
    case 'speaker':
      return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.2 8.8a4.8 4.8 0 010 6.4"/><path d="M18.6 5.8a9 9 0 010 12.4"/></svg>`;
    case 'speaker-off':
      return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>`;
    case 'replay':
      return `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 103-6.7L3 8"/><path d="M3 3v5h5"/><polygon points="10.5 9 15.5 12 10.5 15 10.5 9" fill="currentColor" stroke="none"/></svg>`;
    case 'rotate':
      return `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="6" width="16" height="12" rx="2.5"/><path d="M9 3l3-1.5L11 5"/></svg>`;
    case 'fullscreen':
      return `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>`;
    case 'wand':
      return `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 4l5 5L8 21l-5-5L15 4z"/><path d="M13 6l5 5"/><path d="M4 4l1 2 2 1-2 1-1 2-1-2-2-1 2-1 1-2z"/></svg>`;
    case 'lock':
    default:
      return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V7.5a4 4 0 018 0V11"/></svg>`;
  }
}

