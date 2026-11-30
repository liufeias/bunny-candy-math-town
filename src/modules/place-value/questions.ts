/**
 * =============================================================================
 * 十位与个位学科 · 防重教研题库工厂与智能判分引擎（src/modules/place-value/questions.ts）
 * 严格遵循小学一年级数学教研大纲：
 *   1. 区分非整十数（如 14、17）与整十数（如 20）：整十数重点考察“个位上是 0 占位”，
 *      避免出现“20 里面有 2 个十和 0 个一”的争议表述。
 *   2. 近期滑动窗口防重队列：连续多题绝不出现相同目标数字，保持新鲜感。
 *   3. 智能多重集判分：对“这个数在( )和( )的中间”这类无序双空题，允许前后两数
 *      顺序互换（如 16 和 18，或 18 和 16），同时防止两空填同一个数字被误判全对。
 * =============================================================================
 */

import { pickOne, randomFloat } from '../../core/utils';

/** 试卷题干的最小渲染分段（纯文本 / 颜色锚点词 / 填空槽） */
export type Stage4Segment =
  | { kind: 'text'; text: string; anchorClass?: 'anchor-tens' | 'anchor-ones' }
  | { kind: 'blank'; blankIndex: number };

/** 第 4 关“摘掉魔法镜”标准题目模型 */
export interface Stage4Question {
  type:
    | 'place_ones_tens'
    | 'place_tens_ones'
    | 'compose_basic'
    | 'compose_between'
    | 'build_basic'
    | 'build_after'
    | 'compose_reverse';
  /** 对应的家长报告能力诊断维度键名 */
  skillKey: 'compose' | 'placeOrder' | 'zeroPlace' | 'position';
  /** 本题核心目标两位数 */
  targetNumber: number;
  /** 魔法透视镜中是否展示完整目标数字（逆向写数题设为 false，留给孩子自己读出答案） */
  showCombinedInMirror: boolean;
  /** 魔法透视镜中是否附带数字小火车（中间数与前后位置题设为 true） */
  showTrainInMirror: boolean;
  /** 结构化题干分段数组 */
  segments: Stage4Segment[];
  /** 每个空的标准参考答案 */
  answers: string[];
  /** 允许顺序互换的无序填空索引对（例如 [[2, 3]]） */
  unorderedPairs: Array<[number, number]>;
  /** 语音自动读题播报文案 */
  speech: string;
}

/** 判分结果模型 */
export interface Stage4GradeResult {
  blankOk: boolean[];
  allOk: boolean;
}

/**
 * 将难度档位 ID 解析为闭区间 [min, max]
 */
export function parsePlaceValueRange(difficultyId: string): { min: number; max: number } {
  if (difficultyId === '11-50') {
    return { min: 11, max: 50 };
  }
  if (difficultyId === '11-99') {
    return { min: 11, max: 99 };
  }
  return { min: 11, max: 20 };
}

/**
 * 十位与个位题库生成器（支持局部滑动防重窗口）
 */
export class PlaceValueQuestionFactory {
  private readonly recentNumbers: number[] = [];

  /**
   * 抽取一个不与最近 4 题重复的合法目标数字
   * @param difficultyId 难度范围（'11-20' | '11-50' | '11-99'）
   * @param options 教研过滤约束
   */
  public pickSmartNumber(
    difficultyId: string,
    options: { avoidZeroOnes?: boolean; avoidMaxEdge?: boolean } = {}
  ): number {
    const { min, max } = parsePlaceValueRange(difficultyId);
    const pool: number[] = [];

    for (let n = min; n <= max; n += 1) {
      if (options.avoidZeroOnes && n % 10 === 0) continue;
      if (options.avoidMaxEdge && n >= max) continue;
      pool.push(n);
    }

    const fresh = pool.filter((n) => !this.recentNumbers.includes(n));
    const chosen = pickOne(fresh.length > 0 ? fresh : pool);

    this.recentNumbers.push(chosen);
    if (this.recentNumbers.length > 4) {
      this.recentNumbers.shift();
    }
    return chosen;
  }

  /**
   * 为第 4 关“摘掉魔法镜”生成一道完全对齐学校作业纸格式的题目
   */
  public createStage4Question(difficultyId: string): Stage4Question {
    // 权重偏向孩子最易混淆的“先个位后十位”“数的组成”“由数位逆向写数”
    const weightedTypes: ReadonlyArray<Stage4Question['type']> = [
      'place_ones_tens',
      'place_ones_tens',
      'compose_basic',
      'compose_basic',
      'build_basic',
      'build_basic',
      'place_tens_ones',
      'compose_between',
      'build_after',
      'compose_reverse'
    ];

    const type = pickOne(weightedTypes);

    switch (type) {
      case 'place_ones_tens': {
        const n = this.pickSmartNumber(difficultyId);
        const tens = Math.floor(n / 10);
        const ones = n % 10;
        return {
          type,
          skillKey: 'placeOrder',
          targetNumber: n,
          showCombinedInMirror: true,
          showTrainInMirror: false,
          segments: [
            { kind: 'text', text: `${n}的` },
            { kind: 'text', text: '个位', anchorClass: 'anchor-ones' },
            { kind: 'text', text: '上是' },
            { kind: 'blank', blankIndex: 0 },
            { kind: 'text', text: '，' },
            { kind: 'text', text: '十位', anchorClass: 'anchor-tens' },
            { kind: 'text', text: '上是' },
            { kind: 'blank', blankIndex: 1 },
            { kind: 'text', text: '。' }
          ],
          answers: [String(ones), String(tens)],
          unorderedPairs: [],
          speech: `${n}的个位上是几，十位上是几？注意先填右边个位，再填左边十位哦！`
        };
      }

      case 'place_tens_ones': {
        const n = this.pickSmartNumber(difficultyId);
        const tens = Math.floor(n / 10);
        const ones = n % 10;
        return {
          type,
          skillKey: 'placeOrder',
          targetNumber: n,
          showCombinedInMirror: true,
          showTrainInMirror: false,
          segments: [
            { kind: 'text', text: `${n}的` },
            { kind: 'text', text: '十位', anchorClass: 'anchor-tens' },
            { kind: 'text', text: '上是' },
            { kind: 'blank', blankIndex: 0 },
            { kind: 'text', text: '，' },
            { kind: 'text', text: '个位', anchorClass: 'anchor-ones' },
            { kind: 'text', text: '上是' },
            { kind: 'blank', blankIndex: 1 },
            { kind: 'text', text: '。' }
          ],
          answers: [String(tens), String(ones)],
          unorderedPairs: [],
          speech: `${n}的十位上是几，个位上是几？`
        };
      }

      case 'compose_basic': {
        const n = this.pickSmartNumber(difficultyId, { avoidZeroOnes: true });
        const tens = Math.floor(n / 10);
        const ones = n % 10;
        return {
          type,
          skillKey: 'compose',
          targetNumber: n,
          showCombinedInMirror: true,
          showTrainInMirror: false,
          segments: [
            { kind: 'text', text: `${n}里面有` },
            { kind: 'blank', blankIndex: 0 },
            { kind: 'text', text: '个十', anchorClass: 'anchor-tens' },
            { kind: 'text', text: '和' },
            { kind: 'blank', blankIndex: 1 },
            { kind: 'text', text: '个一', anchorClass: 'anchor-ones' },
            { kind: 'text', text: '。' }
          ],
          answers: [String(tens), String(ones)],
          unorderedPairs: [],
          speech: `${n}里面有几个十和几个一？`
        };
      }

      case 'compose_between': {
        const n = this.pickSmartNumber(difficultyId, { avoidZeroOnes: true, avoidMaxEdge: true });
        const tens = Math.floor(n / 10);
        const ones = n % 10;
        return {
          type,
          skillKey: 'position',
          targetNumber: n,
          showCombinedInMirror: true,
          showTrainInMirror: true,
          segments: [
            { kind: 'text', text: `${n}里面有` },
            { kind: 'blank', blankIndex: 0 },
            { kind: 'text', text: '个十', anchorClass: 'anchor-tens' },
            { kind: 'text', text: '和' },
            { kind: 'blank', blankIndex: 1 },
            { kind: 'text', text: '个一', anchorClass: 'anchor-ones' },
            { kind: 'text', text: '，这个数在' },
            { kind: 'blank', blankIndex: 2 },
            { kind: 'text', text: '和' },
            { kind: 'blank', blankIndex: 3 },
            { kind: 'text', text: '的中间。' }
          ],
          answers: [String(tens), String(ones), String(n - 1), String(n + 1)],
          unorderedPairs: [[2, 3]],
          speech: `${n}里面有几个十和几个一？这个数在谁和谁的中间？`
        };
      }

      case 'build_basic': {
        const n = this.pickSmartNumber(difficultyId);
        const tens = Math.floor(n / 10);
        const ones = n % 10;
        return {
          type,
          skillKey: ones === 0 ? 'zeroPlace' : 'placeOrder',
          targetNumber: n,
          showCombinedInMirror: false,
          showTrainInMirror: false,
          segments: [
            { kind: 'text', text: '一个数' },
            { kind: 'text', text: '个位', anchorClass: 'anchor-ones' },
            { kind: 'text', text: `上是${ones}，` },
            { kind: 'text', text: '十位', anchorClass: 'anchor-tens' },
            { kind: 'text', text: `上是${tens}，这个数是` },
            { kind: 'blank', blankIndex: 0 },
            { kind: 'text', text: '。' }
          ],
          answers: [String(n)],
          unorderedPairs: [],
          speech: `一个数个位上是${ones}，十位上是${tens}，这个数是多少？想想左边是十位，右边是个位哦！`
        };
      }

      case 'build_after': {
        // 11-20 阶段重点提升 20 的出场权重，巩固“个位 0 占位”与“20 在 19 后面”
        const useTwenty = difficultyId === '11-20' && randomFloat() < 0.4;
        const n = useTwenty ? 20 : this.pickSmartNumber(difficultyId);
        const tens = Math.floor(n / 10);
        const ones = n % 10;
        return {
          type,
          skillKey: ones === 0 ? 'zeroPlace' : 'position',
          targetNumber: n,
          showCombinedInMirror: false,
          showTrainInMirror: true,
          segments: [
            { kind: 'text', text: '一个数' },
            { kind: 'text', text: '个位', anchorClass: 'anchor-ones' },
            { kind: 'text', text: `上是${ones}，` },
            { kind: 'text', text: '十位', anchorClass: 'anchor-tens' },
            { kind: 'text', text: `上是${tens}，这个数是` },
            { kind: 'blank', blankIndex: 0 },
            { kind: 'text', text: '，它在' },
            { kind: 'blank', blankIndex: 1 },
            { kind: 'text', text: '的后面。' }
          ],
          answers: [String(n), String(n - 1)],
          unorderedPairs: [],
          speech: `一个数个位上是${ones}，十位上是${tens}，这个数是多少？它排在谁的后面？`
        };
      }

      case 'compose_reverse':
      default: {
        const n = this.pickSmartNumber(difficultyId, { avoidZeroOnes: true });
        const tens = Math.floor(n / 10);
        const ones = n % 10;
        return {
          type: 'compose_reverse',
          skillKey: 'compose',
          targetNumber: n,
          showCombinedInMirror: false,
          showTrainInMirror: false,
          segments: [
            { kind: 'text', text: `${tens}` },
            { kind: 'text', text: '个十', anchorClass: 'anchor-tens' },
            { kind: 'text', text: `和${ones}` },
            { kind: 'text', text: '个一', anchorClass: 'anchor-ones' },
            { kind: 'text', text: '合起来是' },
            { kind: 'blank', blankIndex: 0 },
            { kind: 'text', text: '。' }
          ],
          answers: [String(n)],
          unorderedPairs: [],
          speech: `${tens}个十和${ones}个一，合起来是多少？`
        };
      }
    }
  }

  /**
   * 精确多重集判分器（支持无序双空顺序互换，防重复填同一数字误判）
   */
  public gradeStage4(question: Stage4Question, userInputs: readonly string[]): Stage4GradeResult {
    const total = question.answers.length;
    const blankOk = new Array<boolean>(total).fill(false);
    const handled = new Set<number>();

    for (const [idxA, idxB] of question.unorderedPairs) {
      handled.add(idxA);
      handled.add(idxB);

      const expectedPool = [question.answers[idxA], question.answers[idxB]];
      const valA = String(userInputs[idxA] ?? '').trim();
      const valB = String(userInputs[idxB] ?? '').trim();

      const posA = expectedPool.indexOf(valA);
      if (posA !== -1) {
        blankOk[idxA] = true;
        expectedPool.splice(posA, 1);
      }

      const posB = expectedPool.indexOf(valB);
      if (posB !== -1) {
        blankOk[idxB] = true;
        expectedPool.splice(posB, 1);
      }
    }

    for (let i = 0; i < total; i += 1) {
      if (handled.has(i)) continue;
      blankOk[i] = String(userInputs[i] ?? '').trim() === question.answers[i];
    }

    return {
      blankOk,
      allOk: blankOk.every(Boolean)
    };
  }
}

