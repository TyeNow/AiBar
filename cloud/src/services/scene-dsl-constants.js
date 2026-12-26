/**
 * scene-dsl-constants.js —— 场景 DSL 的组件名单（云端侧）。
 *
 * 只放「名单」，不放校验逻辑：云端 assessSceneStructure 需要知道哪些 kind 算实体，
 * 但绝不能自己维护一套与桌面端漂移的规则表。基础 8 种与复合 9 种都从
 * 桌面端 src/shared/lab-scene.ts / lab-primitives.ts 抄录，并在测试里做一致性断言。
 */
export const LAB_OBJECT_KINDS = {
  solid: new Set(['box', 'sphere', 'cylinder', 'plane', 'line', 'arrow', 'axes', 'label']),
  /** 9 种跨学科中立的复合构造原语：展开后是多个实体 */
  composite: new Set([
    'polyhedron', 'lattice', 'curve', 'surface', 'field', 'glyph', 'ring', 'arc', 'measure',
  ]),
};
