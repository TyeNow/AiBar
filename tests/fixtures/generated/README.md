# 生成题投放区（generated/）

把**真实 HY3 生成的 scene JSON** 丢进这个目录，harness（`tests/lab-benchmark.test.mjs`）
会自动把它们纳入与 golden 题集**完全相同**的回归断言：

- 解析成功（`parseLabSceneSpec` 不报错、`ok===true`）
- 无死控件（参数不被引用且题干未提 → 会被护栏剔除，说明模型出了废滑块）
- 读数表达式变量全声明
- `view` 与文件里写的 `"view"` 字段一致

## 用法

1. 在 AiBAR 里让 HY3 生成一道实验题，从回复里抽出 `{}` 包裹的 scene JSON。
2. 存成 `tests/fixtures/generated/<题名>.json`，内容就是那份 scene JSON 本身，例如：

   ```json
   {
     "title": "滑动变阻器分压",
     "subject": "physics",
     "view": "2d",
     "brief": "……",
     "params": [ { "key": "x", "label": "滑片", "min": 0, "max": 1, "def": 0.5 } ],
     "plane": { "elements": [], "wires": [], "readouts": [] }
   }
   ```

3. （可选）如果你希望某题额外校验「必须存在的参数 / 必须消失的参数 / 最少读数数」，
   在同目录放一个同名 `.expect.json`：

   ```json
   { "params": ["x", "R"], "forbid": ["sw"], "minReadouts": 2 }
   ```

   不写 `.expect.json` 时只跑基础四项断言。

4. 跑 `node --test "tests/lab-benchmark.test.mjs"`，所有 `generated/*.json` 自动入选。

## 价值

golden 题集是我手写的「理想样本」，而 `generated/` 是**真实模型产出**的回归基线。
每次改提示词 / 改护栏后，只要 golden + generated 全绿，就能证明：
「之前能正确生成的题，没有被这次改动改坏；新加的护栏也没误伤真实生成结果。」
这是「保证题目生成准确与质量无误」的硬证据。
