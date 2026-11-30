/**
 * =============================================================================
 * 统一模态弹窗中心（src/ui/modals.ts）
 * 本次升级（v2.2.0）：
 *   - 在家长中心【难度与系统设置】标签页中新增“语音朗读语速调节”交互面板：
 *     支持【慢速 0.75x / 标准 0.95x / 稍快 1.15x / 快速 1.35x】四档一键快选，
 *     同时提供 0.60x ~ 1.50x（步进 0.05x）无级精细滑块；
 *     拖动或点击档位后实时写入本地存储并同步至 VoiceEngine，松手/选档可立刻点
 *     “试听”检验当前语速是否最适合孩子。
 *   - 完整保留贴纸收集册、多学科动态学情诊断报告、每 5 题结算礼盒与安全清理逻辑。
 * =============================================================================
 */

import { AudioEngine } from '../core/audio';
import { KeyboardDispatcher } from '../core/kid-guard';
import {
  STICKER_CATALOG,
  StorageEngine,
  VOICE_RATE_CONFIG,
  VOICE_RATE_PRESETS
} from '../core/storage';
import type { OrientationPreference, SubjectModulePlugin } from '../core/types';
import { showStageToast } from '../core/utils';
import { VoiceEngine } from '../core/voice';
import { animalSvg } from './svg-factory';

/** 家长控制中心弹窗回调契约 */
export interface ParentCenterCallbacks {
  /** 全部已注册的学科插件列表（用于动态渲染难度选择与多学科诊断报告） */
  modules: readonly SubjectModulePlugin[];
  /** 家长修改了某个学科的难度档位 */
  onDifficultyChange: (moduleId: string, difficultyId: string) => void;
  /** 家长修改了横竖屏方向偏好 */
  onOrientationChange: (pref: OrientationPreference) => void;
  /** 家长修改了语音开关、语速或音效开关 */
  onAudioPrefsChange: () => void;
  /** 家长确认清空全部学习进度与统计 */
  onResetAllData: () => void;
}

/** 每 5 题一小轮结算礼盒弹窗参数 */
export interface RoundSettlementOptions {
  stageTitle: string;
  roundStarsEarned: number;
  totalStars: number;
  onReplayRound: () => void;
  onBackToLobby: () => void;
}

/**
 * 关闭当前打开的任意弹窗并释放模态键盘独占权
 */
export function closeAllModals(): void {
  KeyboardDispatcher.clearModalHandler();
  const layer = document.getElementById('modalLayer');
  if (layer) {
    layer.innerHTML = '';
  }
}

/**
 * 弹窗 1：打开我的甜甜贴纸收集册
 */
export function openStickerAlbumModal(): void {
  const layer = document.getElementById('modalLayer');
  if (!layer) return;

  closeAllModals();
  const totalStars = StorageEngine.getData().stars;
  const unlockedCount = STICKER_CATALOG.filter((s) => totalStars >= s.requiredStars).length;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', '我的甜甜贴纸收集册');

  const cardsHtml = STICKER_CATALOG.map((item) => {
    const unlocked = totalStars >= item.requiredStars;
    return `
      <div class="sticker-card ${unlocked ? 'unlocked' : 'locked'}">
        <div style="width:56px; height:56px; margin:0 auto; border-radius:50%; background:${item.bgColor}; display:flex; align-items:center; justify-content:center; font-size:30px;">
          ${item.emoji}
        </div>
        <div style="margin-top:6px; font-size:13px; font-weight:900; color:#1e293b;">${item.name}</div>
        <div style="margin-top:2px; font-size:11px; font-weight:700; color:#64748b;">
          ${unlocked ? '已收集 ★' : `还差 ${item.requiredStars - totalStars} 颗星`}
        </div>
      </div>
    `;
  }).join('');

  backdrop.innerHTML = `
    <div class="modal-card">
      <div class="modal-head">
        <h2 class="modal-title">我的甜甜贴纸册（已收集 ${unlockedCount} / ${STICKER_CATALOG.length}）</h2>
        <button type="button" class="hud-icon-btn" id="modalCloseBtn">关闭</button>
      </div>
      <div class="modal-body">
        <p style="margin:0 0 12px; font-size:13px; font-weight:700; color:#64748b;">
          每答对题目赢得 3 颗小星星，就能自动解锁 1 枚闪亮贴纸哦！当前共有 <strong style="color:#d97706;">${totalStars} 颗 ★</strong>
        </p>
        <div class="sticker-grid">${cardsHtml}</div>
      </div>
    </div>
  `;

  backdrop.querySelector('#modalCloseBtn')?.addEventListener('click', closeAllModals);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeAllModals();
  });

  layer.appendChild(backdrop);
}

/**
 * 弹窗 2：打开家长控制中心（含“动态多学科学情报告”与“学习设置”双标签页）
 */
export function openParentCenterModal(callbacks: ParentCenterCallbacks): void {
  const layer = document.getElementById('modalLayer');
  if (!layer) return;

  closeAllModals();
  let activeTab: 'report' | 'settings' = 'report';
  let resetConfirmArmed = false;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', '家长中心');

  /** 动态渲染全部已注册学科的能力掌握报告 */
  const buildReportTabHtml = (): string => {
    const save = StorageEngine.getData();
    let globalAttempts = 0;

    const modulesHtml = callbacks.modules
      .map((mod) => {
        const modStats = StorageEngine.getModuleStats(mod.id);
        let weakestKey: string | null = null;
        let weakestRate = 101;

        const rowsHtml = mod.skills
          .map((skill) => {
            const rec = modStats[skill.key] ?? { ok: 0, total: 0 };
            globalAttempts += rec.total;
            const rate = rec.total > 0 ? Math.round((rec.ok / rec.total) * 100) : null;
            if (rate !== null && rate < weakestRate) {
              weakestRate = rate;
              weakestKey = skill.key;
            }
            return `
              <div class="report-row">
                <div class="report-row-label">
                  <span>${skill.label}</span>
                  <span>${rec.total > 0 ? `正确 ${rec.ok}/${rec.total}（${rate}%）` : '暂未作答'}</span>
                </div>
                <div class="report-bar-track">
                  <div class="report-bar-fill" style="width:${rate ?? 0}%;"></div>
                </div>
              </div>
            `;
          })
          .join('');

        const adviceHtml = mod.buildParentAdvice(modStats, weakestKey);
        return `
          <div class="report-module-card">
            <h3 class="report-module-title">${mod.iconEmoji} ${mod.name}（${mod.gradeLabel}）</h3>
            ${rowsHtml}
            <div class="report-advice"><strong>个性化辅导建议：</strong><br/>${adviceHtml}</div>
          </div>
        `;
      })
      .join('');

    return `
      <p style="margin:0 0 12px; font-size:13.5px; font-weight:700; color:#475569;">
        累计星星：<strong style="color:#d97706;">${save.stars} 颗 ★</strong> ｜ 累计有效答题：<strong>${globalAttempts} 次</strong>
      </p>
      ${modulesHtml}
    `;
  };

  /** 动态渲染通用声音/语速/屏幕偏好与全部学科难度档位配置 */
  const buildSettingsTabHtml = (): string => {
    const save = StorageEngine.getData();
    const voiceDiag = VoiceEngine.getEngineDiagnostics();

    const difficultyRows = callbacks.modules
      .map((mod) => {
        const currentDiff = StorageEngine.getModuleDifficulty(mod.id, mod.defaultDifficultyId);
        const optionsHtml = mod.difficulties
          .map(
            (opt) =>
              `<option value="${opt.id}" ${opt.id === currentDiff ? 'selected' : ''}>${opt.label}</option>`
          )
          .join('');

        return `
          <div class="parent-setting-row">
            <div>
              <strong>${mod.iconEmoji} ${mod.name} · 难度范围</strong>
              <small>调整后下次或当前关卡即时生效</small>
            </div>
            <select class="hud-icon-btn js-mod-diff-select" data-mod-id="${mod.id}" style="padding:0 10px;">
              ${optionsHtml}
            </select>
          </div>
        `;
      })
      .join('');

    const presetChipsHtml = VOICE_RATE_PRESETS.map((preset) => {
      const isSelected = Math.abs(save.voiceRate - preset.rate) < 0.025;
      return `
        <button
          type="button"
          class="rate-preset-chip js-rate-preset ${isSelected ? 'active' : ''}"
          data-rate="${preset.rate.toFixed(2)}"
        >
          ${preset.label}
        </button>
      `;
    }).join('');

    return `
      ${difficultyRows}

      <div class="parent-setting-row">
        <div>
          <strong>中文语音自动读题</strong>
          <small>当前引擎：${voiceDiag.label}</small>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          <button type="button" id="pcTestVoice" class="jelly-btn jelly-sm jelly-blue">
            试听
          </button>
          <button type="button" id="pcToggleVoice" class="jelly-btn jelly-sm ${save.voiceEnabled ? 'jelly-green' : 'jelly-soft'}">
            ${save.voiceEnabled ? '已开启' : '已关闭'}
          </button>
        </div>
      </div>

      <!-- 语音朗读语速调节面板（预设档位 + 0.60x ~ 1.50x 精细滑块） -->
      <div class="parent-setting-row parent-rate-row">
        <div class="parent-rate-head">
          <div>
            <strong>语音朗读语速</strong>
            <small>支持 0.60x ~ 1.50x 自由调节，实时应用于原生与在线语音</small>
          </div>
          <span class="rate-value-badge" id="pcRateValue">${save.voiceRate.toFixed(2)}x</span>
        </div>
        <div class="parent-rate-slider-wrap">
          <span class="rate-edge-label">慢</span>
          <input
            type="range"
            id="pcVoiceRateSlider"
            class="voice-rate-slider"
            min="${VOICE_RATE_CONFIG.min}"
            max="${VOICE_RATE_CONFIG.max}"
            step="${VOICE_RATE_CONFIG.step}"
            value="${save.voiceRate}"
            aria-label="语音朗读语速滑块"
          />
          <span class="rate-edge-label">快</span>
        </div>
        <div class="rate-presets-bar" id="pcRatePresets">
          ${presetChipsHtml}
        </div>
      </div>

      <div class="parent-setting-row">
        <div>
          <strong>玩具木琴与庆祝音效</strong>
          <small>柔和护耳音色，增强点击与打包反馈</small>
        </div>
        <button type="button" id="pcToggleSfx" class="jelly-btn jelly-sm ${save.sfxEnabled ? 'jelly-green' : 'jelly-soft'}">
          ${save.sfxEnabled ? '已开启' : '已关闭'}
        </button>
      </div>

      <div class="parent-setting-row">
        <div>
          <strong>手机/页面横竖屏模式</strong>
          <small>默认横屏更宽敞，也可随时手动切换竖屏</small>
        </div>
        <select id="pcOrientSelect" class="hud-icon-btn" style="padding:0 10px;">
          <option value="auto" ${save.orientationPref === 'auto' ? 'selected' : ''}>自动（手机默认横屏）</option>
          <option value="landscape" ${save.orientationPref === 'landscape' ? 'selected' : ''}>固定横屏模式</option>
          <option value="portrait" ${save.orientationPref === 'portrait' ? 'selected' : ''}>固定竖屏模式</option>
        </select>
      </div>

      <div class="parent-setting-row" style="border-color:#fecaca; background:#fef2f2;">
        <div>
          <strong style="color:#991b1b;">重置全部学习数据</strong>
          <small style="color:#b91c1c;">清空星星、贴纸与答题统计，重新从零开始</small>
        </div>
        <button type="button" id="pcResetData" class="jelly-btn jelly-sm ${resetConfirmArmed ? 'jelly-pink' : 'jelly-soft'}">
          ${resetConfirmArmed ? '再次点击确认清空' : '清空记录'}
        </button>
      </div>
    `;
  };

  /** 局部无闪烁更新语速数字徽标、滑块位置与预设档位高亮 */
  const syncRateControlUi = (rate: number): void => {
    const valBadge = backdrop.querySelector<HTMLElement>('#pcRateValue');
    if (valBadge) {
      valBadge.textContent = `${rate.toFixed(2)}x`;
    }
    const slider = backdrop.querySelector<HTMLInputElement>('#pcVoiceRateSlider');
    if (slider) {
      slider.value = String(rate);
    }
    backdrop.querySelectorAll<HTMLButtonElement>('.js-rate-preset').forEach((chip) => {
      const chipRate = Number(chip.dataset.rate);
      chip.classList.toggle('active', Math.abs(chipRate - rate) < 0.025);
    });
  };

  const renderModal = (): void => {
    backdrop.innerHTML = `
      <div class="modal-card">
        <div class="modal-head">
          <h2 class="modal-title">家长辅导与设置中心</h2>
          <button type="button" class="hud-icon-btn" id="pcCloseBtn">关闭</button>
        </div>
        <div class="modal-body">
          <div class="parent-tabs">
            <button type="button" class="parent-tab-btn ${activeTab === 'report' ? 'active' : ''}" data-tab="report">
              掌握度诊断报告
            </button>
            <button type="button" class="parent-tab-btn ${activeTab === 'settings' ? 'active' : ''}" data-tab="settings">
              难度与系统设置
            </button>
          </div>
          <div>${activeTab === 'report' ? buildReportTabHtml() : buildSettingsTabHtml()}</div>
        </div>
        <div class="modal-foot">
          <button type="button" class="jelly-btn jelly-sm jelly-pink" id="pcDoneBtn">完成并返回游戏</button>
        </div>
      </div>
    `;

    backdrop.querySelector('#pcCloseBtn')?.addEventListener('click', closeAllModals);
    backdrop.querySelector('#pcDoneBtn')?.addEventListener('click', closeAllModals);

    backdrop.querySelectorAll<HTMLButtonElement>('.parent-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        AudioEngine.pop();
        const nextTab = btn.dataset.tab === 'settings' ? 'settings' : 'report';
        if (nextTab !== activeTab) {
          activeTab = nextTab;
          resetConfirmArmed = false;
          renderModal();
        }
      });
    });

    if (activeTab === 'settings') {
      backdrop.querySelectorAll<HTMLSelectElement>('.js-mod-diff-select').forEach((sel) => {
        sel.addEventListener('change', () => {
          const modId = sel.dataset.modId;
          if (!modId) return;
          AudioEngine.pop();
          callbacks.onDifficultyChange(modId, sel.value);
          showStageToast('难度范围已更新并自动保存');
        });
      });

      backdrop.querySelector('#pcTestVoice')?.addEventListener('click', () => {
        AudioEngine.pop();
        VoiceEngine.speakTest();
        showStageToast(`正在以 ${VoiceEngine.getRate().toFixed(2)}x 语速试听`, 2200);
      });

      backdrop.querySelector('#pcToggleVoice')?.addEventListener('click', () => {
        const d = StorageEngine.getData();
        const nextVoice = !d.voiceEnabled;
        StorageEngine.setAudioPrefs(nextVoice, d.sfxEnabled);
        VoiceEngine.setEnabled(nextVoice);
        callbacks.onAudioPrefsChange();
        renderModal();
      });

      // 精细滑块拖动：实时更新语速显示与引擎倍速，松手时自动落盘并提示
      const rateSlider = backdrop.querySelector<HTMLInputElement>('#pcVoiceRateSlider');
      rateSlider?.addEventListener('input', () => {
        const nextRate = StorageEngine.setVoiceRate(Number(rateSlider.value));
        VoiceEngine.setRate(nextRate);
        syncRateControlUi(nextRate);
        callbacks.onAudioPrefsChange();
      });
      rateSlider?.addEventListener('change', () => {
        AudioEngine.pop();
        showStageToast(`语音语速已设为 ${VoiceEngine.getRate().toFixed(2)}x`, 1600);
      });

      // 常用档位一键快选（慢速 / 标准 / 稍快 / 快速）
      backdrop.querySelectorAll<HTMLButtonElement>('.js-rate-preset').forEach((chip) => {
        chip.addEventListener('click', () => {
          const targetRate = Number(chip.dataset.rate);
          const applied = StorageEngine.setVoiceRate(targetRate);
          VoiceEngine.setRate(applied);
          syncRateControlUi(applied);
          callbacks.onAudioPrefsChange();
          AudioEngine.pop();
          showStageToast(`语音语速已切换为 ${applied.toFixed(2)}x`, 1600);
        });
      });

      backdrop.querySelector('#pcToggleSfx')?.addEventListener('click', () => {
        const d = StorageEngine.getData();
        const nextSfx = !d.sfxEnabled;
        StorageEngine.setAudioPrefs(d.voiceEnabled, nextSfx);
        AudioEngine.setEnabled(nextSfx);
        if (nextSfx) AudioEngine.pop();
        callbacks.onAudioPrefsChange();
        renderModal();
      });

      backdrop.querySelector<HTMLSelectElement>('#pcOrientSelect')?.addEventListener('change', (e) => {
        const val = (e.target as HTMLSelectElement).value as OrientationPreference;
        AudioEngine.pop();
        callbacks.onOrientationChange(val);
        showStageToast('屏幕方向偏好已保存');
      });

      backdrop.querySelector('#pcResetData')?.addEventListener('click', () => {
        if (!resetConfirmArmed) {
          AudioEngine.gentleHint();
          resetConfirmArmed = true;
          renderModal();
          return;
        }
        AudioEngine.softDown();
        closeAllModals();
        callbacks.onResetAllData();
      });
    }
  };

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeAllModals();
  });

  renderModal();
  layer.appendChild(backdrop);
}

/**
 * 弹窗 3：每 5 题一小轮通关撒花结算礼盒（仪式感闭环 + 护眼休息提示）
 */
export function openRoundSettlementModal(options: RoundSettlementOptions): void {
  const layer = document.getElementById('modalLayer');
  if (!layer) return;

  closeAllModals();
  AudioEngine.roundClear();

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', '本轮通关庆祝');

  backdrop.innerHTML = `
    <div class="modal-card settlement-card">
      <div style="display:flex; justify-content:center; margin-bottom:6px;">
        <div class="guide-character char-mood-happy" style="width:78px; height:78px;">
          ${animalSvg('bunny', 72, 'happy')}
        </div>
      </div>
      <h2 class="modal-title" style="font-size:22px; margin-bottom:4px;">太棒啦！本轮全通关！</h2>
      <div class="settlement-stars">★★★★★</div>
      <p style="margin:6px 0 0; font-size:15px; font-weight:800; color:#334155; line-height:1.6;">
        你在【${options.stageTitle}】连赢 ${options.roundStarsEarned} 颗星星！<br/>
        累计已收集 <strong style="color:#d97706;">${options.totalStars} 颗 ★</strong>，眼睛也可以轻轻眨一眨休息一下哦～
      </p>
      <div class="settlement-actions">
        <button type="button" id="settleLobbyBtn" class="jelly-btn jelly-soft">回糖果小镇</button>
        <button type="button" id="settleReplayBtn" class="jelly-btn jelly-pink">再玩一轮</button>
      </div>
    </div>
  `;

  backdrop.querySelector('#settleLobbyBtn')?.addEventListener('click', () => {
    AudioEngine.pop();
    closeAllModals();
    options.onBackToLobby();
  });

  backdrop.querySelector('#settleReplayBtn')?.addEventListener('click', () => {
    AudioEngine.pop();
    closeAllModals();
    options.onReplayRound();
  });

  layer.appendChild(backdrop);
}

