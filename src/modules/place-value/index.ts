/**
 * =============================================================================
 * 学科插件包声明：小学一年级《十位与个位》（src/modules/place-value/index.ts）
 * 设计规范：
 *   本文件是“十位与个位”学科模块的唯一对外插件清单，严格实现 SubjectModulePlugin
 *   契约，将元数据、难度档位、能力诊断维度、4 关渐进小屋及家长辅导建议高内聚封装，
 *   与底层核心引擎和外层大厅完全解耦。
 * =============================================================================
 */

import type { SkillStatRecord, SubjectModulePlugin } from '../../core/types';
import { Stage1FactoryController } from './stage1-factory';
import { Stage2ShopController } from './stage2-shop';
import { Stage3ApartmentController } from './stage3-apartment';
import { Stage4ExamController } from './stage4-exam';

export const placeValueModule: SubjectModulePlugin = {
  id: 'place-value',
  name: '十位与个位',
  gradeLabel: '一年级上册',
  iconEmoji: '🍬',
  defaultDifficultyId: '11-20',

  // 供家长控制中心动态渲染的学科难度档位
  difficulties: [
    {
      id: '11-20',
      label: '11 ~ 20（一年级上册推荐）',
      description: '专注攻克十几的组成、20 占位与数位顺序'
    },
    {
      id: '11-50',
      label: '11 ~ 50（进阶拓展）',
      description: '拓展至 50 以内两位数，强化多个十的直觉'
    },
    {
      id: '11-99',
      label: '11 ~ 99（百以内高手）',
      description: '无缝衔接一年级下册百以内数的认识'
    }
  ],

  // 供家长学情报告自动渲染的能力雷达维度
  skills: [
    { key: 'compose', label: '数的组成（几个十和几个一）' },
    { key: 'placeOrder', label: '数位顺序（防个位十位写反）' },
    { key: 'zeroPlace', label: '逆向写数与整十占位 0（如 20）' },
    { key: 'position', label: '中间数与前后位置理解' }
  ],

  // 糖果小镇大厅的 4 座渐进式立体糖果小屋
  stages: [
    {
      id: 'factory',
      badge: '第 1 站',
      title: '魔法打包厂',
      subtitle: '满十进一 · 自由探索',
      accentColor: '#f97316',
      darkColor: '#c2410c',
      bgColor: '#fff7ed',
      borderColor: '#fdba74',
      shadowColor: '#fed7aa',
      iconSvg: 'factory',
      createController: () => new Stage1FactoryController()
    },
    {
      id: 'shop',
      badge: '第 2 站',
      title: '糖果店接单',
      subtitle: '几个十和几个一',
      accentColor: '#ec4899',
      darkColor: '#be185d',
      bgColor: '#fdf2f8',
      borderColor: '#f9a8d4',
      shadowColor: '#fbcfe8',
      iconSvg: 'shop',
      createController: () => new Stage2ShopController()
    },
    {
      id: 'apartment',
      badge: '第 3 站',
      title: '房间找主人',
      subtitle: '专治个位十位写反',
      accentColor: '#0ea5e9',
      darkColor: '#0369a1',
      bgColor: '#f0f9ff',
      borderColor: '#7dd3fc',
      shadowColor: '#bae6fd',
      iconSvg: 'apartment',
      createController: () => new Stage3ApartmentController()
    },
    {
      id: 'magic-exam',
      badge: '第 4 站',
      title: '摘掉魔法镜',
      subtitle: '无缝衔接学校试卷',
      accentColor: '#9333ea',
      darkColor: '#6b21a8',
      bgColor: '#faf5ff',
      borderColor: '#d8b4fe',
      shadowColor: '#e9d5ff',
      iconSvg: 'magic-exam',
      createController: () => new Stage4ExamController()
    }
  ],

  /**
   * 根据孩子在本学科各维度的真实作答统计，生成精准、温和且可执行的家长辅导建议
   */
  buildParentAdvice(
    statsBySkill: Record<string, SkillStatRecord>,
    weakestSkillKey: string | null
  ): string {
    const totalAttempts = Object.values(statsBySkill).reduce((sum, rec) => sum + rec.total, 0);

    if (totalAttempts < 4 || !weakestSkillKey) {
      return '建议先陪孩子在【第 1 站 · 魔法打包厂】自由玩 3 分钟，重点看清“右房满 10 颗变 1 盒飞到左房”，再按顺序闯第 2、3、4 站。';
    }

    const weakestRecord = statsBySkill[weakestSkillKey];
    const weakestRate =
      weakestRecord && weakestRecord.total > 0
        ? Math.round((weakestRecord.ok / weakestRecord.total) * 100)
        : 100;

    if (weakestRate >= 92) {
      return '孩子对当前范围的【十位与个位】已经掌握得非常牢固！可以在“难度与系统设置”中尝试切换至 <strong>11 ~ 50</strong>，或在【第 4 站】开启纯黑白试卷巩固提速。';
    }

    switch (weakestSkillKey) {
      case 'placeOrder':
        return '当前重点巩固项为【数位顺序（易把个位十位写反）】：建议多玩两轮 <strong>第 3 站 · 房间找主人</strong>，让孩子亲眼看放错房间时数字变大 10 倍的效果；写纸面作业时先在括号上方悄悄写微型定位字“十 个”。';
      case 'compose':
        return '当前重点巩固项为【几个十和几个一】：建议回到 <strong>第 2 站 · 糖果店接单</strong>，边往房间装糖盒边大声说出“1 盒就是 1 个十，几颗就是几个一”，强化听觉与动手联动。';
      case 'zeroPlace':
        return '当前重点巩固项为【整十数与 0 占位（如 20）】：建议在 <strong>第 1 站</strong> 带孩子连续点出 20，观察右边个位房空空如也时为什么必须派“0”来站岗占位。';
      case 'position':
        return '当前重点巩固项为【中间数与前后位置】：建议在 <strong>第 4 站</strong> 卡壳时点开<strong>魔法透视镜</strong>里的数字小火车，用“小数字排前面，大数字排后面”帮孩子指读理解。';
      default:
        return '建议保持每天 5～10 分钟轻松闯关节奏，重点用“左十右个”和“满十打包”的故事陪孩子复述解题思路。';
    }
  }
};

