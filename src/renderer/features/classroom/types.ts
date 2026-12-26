/**
 * 课堂纪律三件套 · 类型再导出（V1.8.2 P1-7）。
 *
 * 契约合并阶段已落地：点名册实体（`Student` / `ClassRoster`）收归 `src/shared/types.ts`，
 * 本文件只做再导出，避免多份同形定义漂移。其余文件仍从 './types' 导入，无需改动。
 */

export type { Student, ClassRoster } from '../../../shared/types';
