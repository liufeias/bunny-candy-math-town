/**
 * =============================================================================
 * 基础高性能工具集、定时器生命周期管理器与粒子/飞行动画引擎（src/core/utils.ts）
 * 设计目标：
 *   1. 提供加密级均匀随机算法，确保儿童每次练习题分布均衡不枯燥。
 *   2. 提供 ScopedTimerManager，杜绝关卡切换后遗留定时器引发的状态错乱与内存泄漏。
 *   3. 提供统一舞台坐标系的礼盒飞行动画与按需唤醒的 Canvas 礼花粒子系统。
 * =============================================================================
 */

import type { StagePoint } from './types';

/**
 * 生成 [0, 1) 区间的高熵均匀随机数
 * 优先调用 Web Crypto API，若运行在极少数受限环境则安全降级为 Math.random
 */
export function randomFloat(): number {
  try {
    if (typeof window !== 'undefined' && window.crypto && typeof window.crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      window.crypto.getRandomValues(buf);
      return buf[0] / 4294967296;
    }
  } catch {
    // 忽略安全限制异常，自动降级
  }
  return Math.random();
}

/**
 * 生成闭区间 [min, max] 内的均匀随机整数
 */
export function randomInt(min: number, max: number): number {
  const lo = Math.ceil(Math.min(min, max));
  const hi = Math.floor(Math.max(min, max));
  return lo + Math.floor(randomFloat() * (hi - lo + 1));
}

/**
 * Fisher-Yates 原地洗牌算法（返回全新副本，不修改原始只读数组）
 */
export function shuffle<T>(list: readonly T[]): T[] {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(randomFloat() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * 从非空数组中随机抽取一个元素
 */
export function pickOne<T>(list: readonly T[]): T {
  if (list.length === 0) {
    throw new Error('[Utils.pickOne] 候选数组不能为空。');
  }
  return list[randomInt(0, list.length - 1)];
}

/**
 * 数值安全钳位，防止 NaN / Infinity 导致界面渲染越界
 */
export function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}

/**
 * =============================================================================
 * 作用域定时器托管器（ScopedTimerManager）
 * 每个关卡独立持有一个实例；关卡卸载时调用 clearAll() 可一次性销毁全部未完成延时
 * 与周期任务，从架构层面根除跨关卡回调污染。
 * =============================================================================
 */
export class ScopedTimerManager {
  private readonly timeoutIds = new Set<number>();
  private readonly intervalIds = new Set<number>();

  /**
   * 注册受托管的一次性延时任务
   */
  public setTimeout(callback: () => void, delayMs: number): number {
    const id = window.setTimeout(() => {
      this.timeoutIds.delete(id);
      callback();
    }, delayMs);
    this.timeoutIds.add(id);
    return id;
  }

  /**
   * 注册受托管的周期任务
   */
  public setInterval(callback: () => void, intervalMs: number): number {
    const id = window.setInterval(callback, intervalMs);
    this.intervalIds.add(id);
    return id;
  }

  /**
   * 取消指定的延时任务
   */
  public clearTimeout(id: number): void {
    if (this.timeoutIds.has(id)) {
      window.clearTimeout(id);
      this.timeoutIds.delete(id);
    }
  }

  /**
   * 一次性销毁全部已注册的定时器
   */
  public clearAll(): void {
    this.timeoutIds.forEach((id) => window.clearTimeout(id));
    this.timeoutIds.clear();
    this.intervalIds.forEach((id) => window.clearInterval(id));
    this.intervalIds.clear();
  }
}

/**
 * =============================================================================
 * 公共礼盒平滑飞行动画引擎（flyBoxBetween）
 * 核心优势：
 *   通过 toStagePoint 将物理屏幕坐标映射至 #gameStageFrame 内部坐标系，
 *   因此无论设备处于电脑宽屏、手机原生横屏还是竖握 90° 虚拟横屏，
 *   飞行的糖果礼盒都 100% 精准沿着两间房的连线飞行，绝不偏移！
 * =============================================================================
 */
export function flyBoxBetween(
  fromEl: HTMLElement | null,
  toEl: HTMLElement | null,
  boxSvgHtml: string,
  toStagePoint: (clientX: number, clientY: number) => StagePoint,
  timers: ScopedTimerManager,
  onArrive: () => void
): void {
  const flyerLayer = document.getElementById('flyerLayer');
  if (!fromEl || !toEl || !flyerLayer) {
    onArrive();
    return;
  }

  const fromRect = fromEl.getBoundingClientRect();
  const toRect = toEl.getBoundingClientRect();

  const startPt = toStagePoint(fromRect.left + fromRect.width / 2, fromRect.top + fromRect.height / 2);
  const endPt = toStagePoint(toRect.left + toRect.width / 2, toRect.top + toRect.height / 2);

  const flyer = document.createElement('div');
  flyer.className = 'flying-gift-box';
  flyer.innerHTML = boxSvgHtml;
  flyer.style.left = `${startPt.x}px`;
  flyer.style.top = `${startPt.y}px`;
  flyer.style.transform = 'translate3d(0px, 0px, 0) scale(0.92)';
  flyerLayer.appendChild(flyer);

  // 强制浏览器同步计算初始样式，确保随后的 CSS transition 稳定触发
  void flyer.offsetWidth;

  const dx = endPt.x - startPt.x;
  const dy = endPt.y - startPt.y;
  flyer.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.14)`;

  timers.setTimeout(() => {
    if (flyer.parentNode) {
      flyer.parentNode.removeChild(flyer);
    }
    onArrive();
  }, 620);
}

/**
 * 清除飞行图层中的全部残留动画节点（关卡切换或重置时调用）
 */
export function clearAllFlyers(): void {
  const flyerLayer = document.getElementById('flyerLayer');
  if (flyerLayer) {
    flyerLayer.innerHTML = '';
  }
}

/**
 * =============================================================================
 * 舞台内悬浮温柔轻提示（showStageToast）
 * =============================================================================
 */
export function showStageToast(message: string, durationMs = 2200): void {
  const layer = document.getElementById('toastLayer');
  if (!layer) return;

  const pill = document.createElement('div');
  pill.className = 'toast-pill';
  pill.textContent = message;
  layer.appendChild(pill);

  window.setTimeout(() => {
    pill.style.opacity = '0';
    pill.style.transition = 'opacity 0.24s ease';
    window.setTimeout(() => {
      if (pill.parentNode) {
        pill.parentNode.removeChild(pill);
      }
    }, 250);
  }, durationMs);
}

/**
 * =============================================================================
 * 高性能全舞台礼花粒子引擎（ConfettiEngine）
 * 特性：按需启动 requestAnimationFrame，粒子消散完毕后立即停止循环，静止时零 CPU 消耗。
 * =============================================================================
 */
interface ConfettiParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  rot: number;
  vRot: number;
  life: number;
}

class ConfettiEngineImpl {
  private particles: ConfettiParticle[] = [];
  private rafId: number | null = null;

  /**
   * 在舞台中上方发射五彩糖果纸屑庆祝特效
   */
  public burst(count = 40): void {
    const canvas = document.getElementById('confettiCanvas') as HTMLCanvasElement | null;
    const stageEl = document.getElementById('gameStageFrame');
    if (!canvas || !stageEl) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = stageEl.offsetWidth || 800;
    const height = stageEl.offsetHeight || 500;
    canvas.width = width;
    canvas.height = height;

    const colors = ['#f472b6', '#fb923c', '#38bdf8', '#fbbf24', '#4ade80', '#c084fc'];
    const originX = width * 0.5;
    const originY = height * 0.36;

    for (let i = 0; i < count; i += 1) {
      const angle = randomFloat() * Math.PI * 2;
      const speed = 2.8 + randomFloat() * 6.5;
      this.particles.push({
        x: originX,
        y: originY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 3.2,
        size: 6 + randomFloat() * 6,
        color: colors[i % colors.length],
        rot: randomFloat() * 360,
        vRot: (randomFloat() - 0.5) * 14,
        life: 1.0
      });
    }

    if (this.rafId === null) {
      const renderLoop = (): void => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        for (let i = this.particles.length - 1; i >= 0; i -= 1) {
          const p = this.particles[i];
          p.x += p.vx;
          p.y += p.vy;
          p.vy += 0.2;
          p.vx *= 0.985;
          p.rot += p.vRot;
          p.life -= 0.019;

          if (p.life <= 0) {
            this.particles.splice(i, 1);
            continue;
          }

          ctx.save();
          ctx.globalAlpha = Math.max(0, p.life);
          ctx.translate(p.x, p.y);
          ctx.rotate((p.rot * Math.PI) / 180);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.65);
          ctx.restore();
        }

        if (this.particles.length > 0) {
          this.rafId = window.requestAnimationFrame(renderLoop);
        } else {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          this.rafId = null;
        }
      };

      this.rafId = window.requestAnimationFrame(renderLoop);
    }
  }

  /**
   * 立即清空画布并停止动画循环
   */
  public stop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.particles = [];
    const canvas = document.getElementById('confettiCanvas') as HTMLCanvasElement | null;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }
}

export const ConfettiEngine = new ConfettiEngineImpl();

