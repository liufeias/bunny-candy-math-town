/**
 * =============================================================================
 * 多学科插件统一注册中心（src/modules/registry.ts）
 * 架构扩展说明（未来新增任何一年级/幼小衔接知识板块仅需 2 步，核心引擎零改动）：
 *   第 1 步：在 `src/modules/<新学科目录>/` 下实现 SubjectModulePlugin 接口
 *           （例如：`src/modules/clock/index.ts` 认识钟表、
 *            `src/modules/addition-20/index.ts` 20以内进退位加减法、
 *            `src/modules/rmb-coin/index.ts` 认识人民币）。
 *   第 2 步：在本文件的 `REGISTERED_MODULES` 数组中导入并追加一行即可。
 *           糖果小镇大厅的学科切换栏、关卡入口、家长中心的难度配置与多学科
 *           学情诊断报告都会全自动识别并动态渲染！
 * =============================================================================
 */

import type { StageDescriptor, SubjectModulePlugin } from '../core/types';
import { placeValueModule } from './place-value';

/**
 * 全平台已启用的学科知识插件注册表（按大厅展示先后顺序排列）
 */
const REGISTERED_MODULES: readonly SubjectModulePlugin[] = Object.freeze([
  placeValueModule
  // 未来扩展示例：
  // addition20Module,
  // clockReadingModule,
  // rmbMoneyModule
]);

/**
 * 获取全部已注册的学科插件列表
 */
export function getRegisteredModules(): readonly SubjectModulePlugin[] {
  return REGISTERED_MODULES;
}

/**
 * 按 ID 精确查找学科插件；若未找到或存档 ID 过期，则安全回退至第一个默认学科
 */
export function getModuleById(moduleId: string): SubjectModulePlugin {
  const matched = REGISTERED_MODULES.find((m) => m.id === moduleId);
  return matched ?? REGISTERED_MODULES[0];
}

/**
 * 在指定学科内按关卡 ID 查找关卡元数据描述
 */
export function getStageDescriptor(moduleId: string, stageId: string): StageDescriptor | null {
  const mod = getModuleById(moduleId);
  return mod.stages.find((s) => s.id === stageId) ?? null;
}

