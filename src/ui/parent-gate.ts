/**
 * =============================================================================
 * 家长安全门双层防误触验证组件（src/ui/parent-gate.ts）
 * 双重安全防线设计（专为一年级低龄儿童使用场景打造）：
 *   第一重防线：长按右上角家长锁图标满 1.5 秒（带 60fps 环形进度可视化反馈），
 *              彻底过滤孩子随手误点、狂点、路过划过等无意触碰。
 *   第二重防线：长按完成后弹出一道简单表内乘法口算验证（如 3 × 7 = ?），
 *              一年级孩子尚未学习九九乘法表，成人一眼即可心算通过，既零门槛又安全。
 *   完整兼容电脑鼠标、实体键盘、平板与手机触控，且在 90° 虚拟横屏态下正常居中显示。
 * =============================================================================
 */

import { AudioEngine } from '../core/audio';
import { KeyboardDispatcher } from '../core/kid-guard';
import { randomInt, showStageToast } from '../core/utils';

/** 长按解锁所需的持续毫秒数（1.5 秒） */
const HOLD_DURATION_MS = 1500;

/** 环形进度条周长（对应 SVG r=17 -> 2 * π * 17 ≈ 106.814） */
const RING_CIRCUMFERENCE = 106.8;

/** 乘法口算验证题模型 */
interface MultiplicationChallenge {
  a: number;
  b: number;
  answer: number;
}

/**
 * 为 HUD 中的家长锁按钮绑定“长按 1.5 秒 + 环形进度动画”监听
 * @param btnEl 家长安全门按钮 DOM（内部需包含 .parent-hold-ring-fg 圆形路径）
 * @param onHoldComplete 满 1.5 秒后触发的回调（通常用于弹出乘法口算验证框）
 * @returns 解绑清理函数（HUD 重建时调用，防止事件残留）
 */
export function bindParentHoldButton(btnEl: HTMLElement, onHoldComplete: () => void): () => void {
  const ringEl = btnEl.querySelector<SVGCircleElement>('.parent-hold-ring-fg');

  let activePointerId: number | null = null;
  let holdStartAt = 0;
  let rafId: number | null = null;
  let lastTickStage = -1;
  let completed = false;

  const setRingProgress = (ratio: number): void => {
    if (!ringEl) return;
    const clamped = Math.min(1, Math.max(0, ratio));
    ringEl.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - clamped));
  };

  const resetHoldState = (showShortTip: boolean): void => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }

    const elapsed = activePointerId !== null ? performance.now() - holdStartAt : 0;
    const wasIncomplete = activePointerId !== null && !completed;

    if (activePointerId !== null) {
      try {
        if (btnEl.hasPointerCapture(activePointerId)) {
          btnEl.releasePointerCapture(activePointerId);
        }
      } catch {
        // 忽略释放异常
      }
    }

    activePointerId = null;
    lastTickStage = -1;
    completed = false;
    btnEl.classList.remove('is-holding');
    setRingProgress(0);

    // 孩子或家长只是轻点了一下时，给出克制友好的操作提示
    if (showShortTip && wasIncomplete && elapsed > 40 && elapsed < HOLD_DURATION_MS) {
      showStageToast('家长安全门：请长按 1.5 秒进入', 1800);
    }
  };

  const tick = (now: number): void => {
    if (activePointerId === null) {
      return;
    }

    const elapsed = now - holdStartAt;
    const ratio = Math.min(1, elapsed / HOLD_DURATION_MS);
    setRingProgress(ratio);

    // 每经过 500ms 播放一次极轻确认滴答音，提供清晰的触听觉进度感知
    const tickStage = Math.floor(elapsed / 500);
    if (tickStage > lastTickStage && tickStage <= 2) {
      lastTickStage = tickStage;
      AudioEngine.subtleTick();
    }

    if (ratio >= 1) {
      completed = true;
      resetHoldState(false);
      AudioEngine.pop();
      onHoldComplete();
      return;
    }

    rafId = window.requestAnimationFrame(tick);
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 || activePointerId !== null) {
      return;
    }
    e.preventDefault();
    activePointerId = e.pointerId;
    holdStartAt = performance.now();
    lastTickStage = -1;
    completed = false;
    btnEl.classList.add('is-holding');

    try {
      btnEl.setPointerCapture(e.pointerId);
    } catch {
      // 忽略异常
    }

    rafId = window.requestAnimationFrame(tick);
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId !== activePointerId) return;
    resetHoldState(true);
  };

  const onPointerCancel = (e: PointerEvent): void => {
    if (e.pointerId !== activePointerId) return;
    resetHoldState(false);
  };

  btnEl.addEventListener('pointerdown', onPointerDown);
  btnEl.addEventListener('pointerup', onPointerUp);
  btnEl.addEventListener('pointercancel', onPointerCancel);

  return () => {
    resetHoldState(false);
    btnEl.removeEventListener('pointerdown', onPointerDown);
    btnEl.removeEventListener('pointerup', onPointerUp);
    btnEl.removeEventListener('pointercancel', onPointerCancel);
  };
}

/**
 * 生成一道适合成人瞬答、有效阻挡一年级幼儿的乘法口算题（避开 1× 与 2×）
 */
function createMultiplicationChallenge(): MultiplicationChallenge {
  const a = randomInt(3, 9);
  const b = randomInt(4, 9);
  return {
    a,
    b,
    answer: a * b
  };
}

/**
 * 打开家长安全门第二重防线：简单表内乘法口算验证弹窗
 * @param onVerified 口算验证通过后的回调函数（打开家长设置与学情诊断中心）
 */
export function openParentChallengeModal(onVerified: () => void): void {
  const modalLayer = document.getElementById('modalLayer');
  if (!modalLayer) return;

  // 先清理可能残留的旧弹窗与旧键盘独占处理器
  KeyboardDispatcher.clearModalHandler();
  modalLayer.innerHTML = '';

  let challenge = createMultiplicationChallenge();
  let inputBuffer = '';

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', '家长安全验证');

  const renderChallengeContent = (errorMessage = ''): void => {
    backdrop.innerHTML = `
      <div class="modal-card" style="max-width: 460px;">
        <div class="modal-head">
          <h2 class="modal-title">家长安全验证</h2>
          <button type="button" class="hud-icon-btn" id="pgCloseBtn">关闭</button>
        </div>
        <div class="modal-body">
          <div class="parent-gate-box">
            <p class="parent-gate-tip">请家长完成下方口算题，即可进入难度设置与学情报告</p>
            <div class="parent-gate-eq">
              <span>${challenge.a} × ${challenge.b} =</span>
              <span class="parent-gate-display" id="pgDisplay">${inputBuffer || '?'}</span>
            </div>
            <div class="parent-gate-error" id="pgError">${errorMessage}</div>
            <div class="kid-numpad" id="pgNumpad" style="max-width: 390px;">
              ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 0]
                .map((d) => `<button type="button" class="numpad-key" data-digit="${d}">${d}</button>`)
                .join('')}
              <button type="button" class="numpad-key key-back" data-act="back">退格</button>
              <button type="button" class="numpad-key key-submit" data-act="submit">确认进入</button>
            </div>
          </div>
        </div>
      </div>
    `;

    const closeBtn = backdrop.querySelector('#pgCloseBtn');
    closeBtn?.addEventListener('click', closeSelf);

    const numpad = backdrop.querySelector('#pgNumpad');
    numpad?.addEventListener('click', (e) => {
      const target = e.target instanceof Element ? e.target.closest('button') : null;
      if (!target) return;
      const digit = target.getAttribute('data-digit');
      const act = target.getAttribute('data-act');
      if (digit !== null) {
        appendDigit(digit);
      } else if (act === 'back') {
        backspaceDigit();
      } else if (act === 'submit') {
        verifyAnswer();
      }
    });
  };

  const refreshDisplay = (): void => {
    const displayEl = backdrop.querySelector('#pgDisplay');
    if (displayEl) {
      displayEl.textContent = inputBuffer || '?';
    }
    const errEl = backdrop.querySelector('#pgError');
    if (errEl && inputBuffer.length > 0) {
      errEl.textContent = '';
    }
  };

  const appendDigit = (digit: string): void => {
    AudioEngine.pop();
    if (inputBuffer.length >= 2) {
      inputBuffer = inputBuffer.slice(1) + digit;
    } else {
      inputBuffer += digit;
    }
    refreshDisplay();
  };

  const backspaceDigit = (): void => {
    AudioEngine.softDown();
    inputBuffer = inputBuffer.slice(0, -1);
    refreshDisplay();
  };

  const closeSelf = (): void => {
    KeyboardDispatcher.clearModalHandler();
    if (backdrop.parentNode) {
      backdrop.parentNode.removeChild(backdrop);
    }
  };

  const verifyAnswer = (): void => {
    if (inputBuffer.length === 0) {
      AudioEngine.gentleHint();
      const errEl = backdrop.querySelector('#pgError');
      if (errEl) errEl.textContent = '请先输入计算结果哦';
      return;
    }

    if (Number(inputBuffer) === challenge.answer) {
      AudioEngine.pop();
      closeSelf();
      onVerified();
      return;
    }

    // 回答错误时立即更换新题，防止试错穷举
    AudioEngine.gentleHint();
    challenge = createMultiplicationChallenge();
    inputBuffer = '';
    renderChallengeContent('答案不对哦，已为您换了一道新题，请再试一次');
  };

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) {
      closeSelf();
    }
  });

  // 注册模态独占键盘监听，确保电脑端家长可以直接用实体键盘盲打答案并回车
  KeyboardDispatcher.setModalHandler((action) => {
    if (action.type === 'digit') {
      appendDigit(action.digit);
    } else if (action.type === 'backspace') {
      backspaceDigit();
    } else if (action.type === 'enter') {
      verifyAnswer();
    }
  });

  renderChallengeContent();
  modalLayer.appendChild(backdrop);
}

