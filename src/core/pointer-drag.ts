/**
 * =============================================================================
 * 统一跨端指针拖拽引擎（src/core/pointer-drag.ts）
 * 设计背景：
 *   HTML5 原生 Drag & Drop 在手机触屏上不可用，且在 CSS 90° 虚拟横屏投影下会发生
 *   坐标轴错乱。本引擎完全基于 W3C Pointer Events 自研，具备以下生产级特性：
 *     1. 统一兼容鼠标、单指触控与触控笔，全端手感一致。
 *     2. 通过 ViewportEngine.clientToStagePoint 实时投影坐标，90° 虚拟横屏下
 *        幽灵卡片依然 100% 精准贴合儿童手指移动，零偏移、零卡顿。
 *     3. 智能区分“轻点（Tap）”与“拖拽（Drag）”（舞台空间位移阈值 9px），
 *        让孩子既可以直接拖卡片进房间，也可以“先点卡片、再点房间”。
 *     4. 完整支持 PointerCapture 与 destroy() 资源释放，杜绝异常中断残留幽灵节点。
 * =============================================================================
 */

import type { StagePoint } from './types';

export interface DragDropZone {
  /** 投放区域唯一业务标识（例如 'tens' 或 'ones'） */
  id: string;
  /** 对应的房间 DOM 元素 */
  element: HTMLElement;
}

export interface PointerDragOptions<TItem> {
  /** 将屏幕物理坐标映射为舞台本地坐标的转换函数 */
  clientToStagePoint: (clientX: number, clientY: number) => StagePoint;
  /** 返回当前允许投放的全部目标区域 */
  getDropZones: () => DragDropZone[];
  /** 是否允许开启交互（例如动画播放期间返回 false 进行锁定） */
  canInteract: () => boolean;
  /** 构造拖拽跟随幽灵节点内部的显示内容（文本或安全 HTML） */
  renderGhostContent: (item: TItem) => string;
  /** 用户仅轻点未拖动时的回调（触发“选中卡片”） */
  onTap: (item: TItem) => void;
  /** 用户正式进入拖拽态时的回调（高亮可投放房间） */
  onDragStart?: (item: TItem) => void;
  /** 拖拽结束且命中某个有效投放区时的回调 */
  onDrop: (item: TItem, zoneId: string) => void;
  /** 拖拽取消或未命中投放区时的收尾回调 */
  onDragCancel?: (item: TItem) => void;
}

/** 判定为正式拖拽的舞台逻辑位移阈值（像素） */
const DRAG_ACTIVATION_DISTANCE = 9;

/**
 * 作用域指针拖拽管理器：由具体关卡实例化，并在关卡 unmount() 时调用 destroy() 彻底销毁
 */
export class PointerDragManager<TItem> {
  private readonly options: PointerDragOptions<TItem>;
  private readonly boundCleanups: Array<() => void> = [];

  private activePointerId: number | null = null;
  private activeSourceEl: HTMLElement | null = null;
  private activeItem: TItem | null = null;
  private startStagePt: StagePoint = { x: 0, y: 0 };
  private isDragging = false;
  private ghostEl: HTMLDivElement | null = null;
  private hoveredZoneId: string | null = null;

  constructor(options: PointerDragOptions<TItem>) {
    this.options = options;
  }

  /**
   * 为单个可拖拽卡片元素绑定统一指针交互
   */
  public bindDraggable(sourceEl: HTMLElement, item: TItem): void {
    const onPointerDown = (e: PointerEvent): void => {
      // 仅响应主键（左键或单指触控），且同一时刻只允许追踪 1 根手指防止多指冲突
      if (e.button !== 0 || this.activePointerId !== null) {
        return;
      }
      if (!this.options.canInteract()) {
        return;
      }

      e.preventDefault();
      this.activePointerId = e.pointerId;
      this.activeSourceEl = sourceEl;
      this.activeItem = item;
      this.isDragging = false;
      this.hoveredZoneId = null;
      this.startStagePt = this.options.clientToStagePoint(e.clientX, e.clientY);

      // 捕获当前指针，保证手指快速滑出卡片边缘时事件流依然稳定送达
      try {
        sourceEl.setPointerCapture(e.pointerId);
      } catch {
        // 忽略极少数浏览器不支持捕获的情况
      }
    };

    const onPointerMove = (e: PointerEvent): void => {
      if (e.pointerId !== this.activePointerId || !this.activeItem) {
        return;
      }

      const currentPt = this.options.clientToStagePoint(e.clientX, e.clientY);
      const dx = currentPt.x - this.startStagePt.x;
      const dy = currentPt.y - this.startStagePt.y;
      const dist = Math.hypot(dx, dy);

      // 超过阈值后正式启动拖拽并生成跟随幽灵卡片
      if (!this.isDragging && dist >= DRAG_ACTIVATION_DISTANCE) {
        this.isDragging = true;
        this.activeSourceEl?.classList.add('is-dragging-source');
        this.spawnGhost(this.activeItem, currentPt);
        this.options.onDragStart?.(this.activeItem);
      }

      if (this.isDragging) {
        e.preventDefault();
        this.moveGhost(currentPt);
        this.updateHoveredDropZone(e.clientX, e.clientY);
      }
    };

    const finishPointer = (e: PointerEvent, cancelled: boolean): void => {
      if (e.pointerId !== this.activePointerId) {
        return;
      }

      const finishedItem = this.activeItem;
      const wasDragging = this.isDragging;
      const targetZoneId = cancelled ? null : this.hitTestDropZone(e.clientX, e.clientY);

      // 安全释放指针捕获并清理所有临时视觉状态
      try {
        if (this.activeSourceEl && this.activeSourceEl.hasPointerCapture(e.pointerId)) {
          this.activeSourceEl.releasePointerCapture(e.pointerId);
        }
      } catch {
        // 忽略释放异常
      }

      this.resetActiveState();

      if (!finishedItem) {
        return;
      }

      if (!wasDragging) {
        // 未触发拖拽位移 -> 视为精准轻点（Tap）
        if (!cancelled) {
          this.options.onTap(finishedItem);
        }
        return;
      }

      if (targetZoneId) {
        this.options.onDrop(finishedItem, targetZoneId);
      } else {
        this.options.onDragCancel?.(finishedItem);
      }
    };

    const onPointerUp = (e: PointerEvent): void => finishPointer(e, false);
    const onPointerCancel = (e: PointerEvent): void => finishPointer(e, true);

    sourceEl.addEventListener('pointerdown', onPointerDown);
    sourceEl.addEventListener('pointermove', onPointerMove);
    sourceEl.addEventListener('pointerup', onPointerUp);
    sourceEl.addEventListener('pointercancel', onPointerCancel);

    this.boundCleanups.push(() => {
      sourceEl.removeEventListener('pointerdown', onPointerDown);
      sourceEl.removeEventListener('pointermove', onPointerMove);
      sourceEl.removeEventListener('pointerup', onPointerUp);
      sourceEl.removeEventListener('pointercancel', onPointerCancel);
    });
  }

  /**
   * 在 #flyerLayer 舞台图层中生成跟手幽灵卡片（采用舞台坐标，自动随舞台旋转）
   */
  private spawnGhost(item: TItem, stagePt: StagePoint): void {
    this.removeGhost();
    const flyerLayer = document.getElementById('flyerLayer');
    if (!flyerLayer) {
      return;
    }

    const ghost = document.createElement('div');
    ghost.className = 'drag-ghost-card';
    ghost.innerHTML = this.options.renderGhostContent(item);
    ghost.style.left = `${stagePt.x}px`;
    ghost.style.top = `${stagePt.y}px`;
    flyerLayer.appendChild(ghost);
    this.ghostEl = ghost;
  }

  /**
   * 实时更新幽灵卡片位置（60fps 硬件跟手）
   */
  private moveGhost(stagePt: StagePoint): void {
    if (!this.ghostEl) return;
    this.ghostEl.style.left = `${stagePt.x}px`;
    this.ghostEl.style.top = `${stagePt.y}px`;
  }

  /**
   * 使用物理视口包围盒执行精确投放区碰撞检测
   * getBoundingClientRect() 返回经过所有旋转与缩放后的真实屏幕矩形，因此与
   * (clientX, clientY) 直接比较在任何方向下都 100% 准确。
   */
  private hitTestDropZone(clientX: number, clientY: number): string | null {
    const zones = this.options.getDropZones();
    for (const zone of zones) {
      const rect = zone.element.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return zone.id;
      }
    }
    return null;
  }

  /**
   * 刷新投放区悬停高亮反馈
   */
  private updateHoveredDropZone(clientX: number, clientY: number): void {
    const hitId = this.hitTestDropZone(clientX, clientY);
    if (hitId === this.hoveredZoneId) {
      return;
    }
    this.hoveredZoneId = hitId;
    const zones = this.options.getDropZones();
    for (const zone of zones) {
      zone.element.classList.toggle('is-drop-hover', zone.id === hitId);
    }
  }

  /**
   * 移除所有投放区悬停高亮
   */
  private clearDropHoverClasses(): void {
    const zones = this.options.getDropZones();
    for (const zone of zones) {
      zone.element.classList.remove('is-drop-hover');
    }
    this.hoveredZoneId = null;
  }

  private removeGhost(): void {
    if (this.ghostEl && this.ghostEl.parentNode) {
      this.ghostEl.parentNode.removeChild(this.ghostEl);
    }
    this.ghostEl = null;
  }

  private resetActiveState(): void {
    this.activeSourceEl?.classList.remove('is-dragging-source');
    this.removeGhost();
    this.clearDropHoverClasses();
    this.activePointerId = null;
    this.activeSourceEl = null;
    this.activeItem = null;
    this.isDragging = false;
  }

  /**
   * 清空已绑定的全部卡片监听并销毁残留状态（重新渲染卡片托盘或卸载关卡时调用）
   */
  public destroy(): void {
    this.resetActiveState();
    this.boundCleanups.forEach((cleanup) => cleanup());
    this.boundCleanups.length = 0;
  }
}

