# v0.5.0-alpha.1 分式语义编辑评测契约

[#107](https://github.com/CacinieP/TeXada-the-Math-Agent/issues/107) · Evidence Layer / Semantic Layer · schema_version 1

A1 冻结 80 条合成记录和评分规则。测试向评分器提供预制观测，不运行编辑器，不请求模型。全部通过只说明评测资产符合本契约。样本标为 `synthetic / pending-independent-review`，尚未经独立人工复核。

## 范围与真值

以当前合法 Revision 保存的精确源码为基准。一次 `replace_subtree` 只允许替换顶层标准 `\frac` 的一个分子或分母。参数须有显式花括号；可替换整个复合内容，不选择其内部对象。目标外源码按 UTF-8 字节保留，包括空格、换行和命令拼写。结构相同不能豁免源码变化。

`target.occurrence` 是从 1 开始的顶层分式序号，`role` 为 `numerator` 或 `denominator`。有唯一可写目标时，`expected.span` 是源参数内容的 Python Unicode 码点区间 `[start, end)`，从 0 开始，不含最外层花括号。例如 `edit-04-a` 的 `\frac{x+1}{y}+\frac{x+1}{y}` 只允许改变 `[20,23)`。配对的 `edit-04-b` 改第一处 `[6,9)`。两条不能互换。

区间、完整参考和预期结果在 JSON 中直接指定。离线校验用原始 KaTeX 的 UTF-16 位置核对已有标注，用 [严格整式比较](../strict-structure-eval.md) 检查可解析性。不得从待测对象定位器、应用器或模型输出生成真值。生产代码不得导入评测资产。修订断言口径需遵守 [ADR-013](../adr/013-golden-set-evidence.md)；保留旧版本及其分母。

校验器还会在完整参考中复核替换后的区间 `[start, start + len(replacement_latex))`。它必须恰好覆盖原序号、原角色的一个完整参数内容。即使整式可解析，提前闭合参数并插入另一个分式也会失败。绑定组的备用候选同样要保持参数边界。

## 两份固定清单

[编辑样本](../../eval/semantic_edit_cases.json) 共 48 条。`expected.latex` 表示预期最终源码；拒绝、未支持和无变化均保留原式。

| 组 | 数量 | 判定 |
|---|---:|---|
| positive | 16 | 8 对，依次覆盖正负号、上下标、分组、同形分式、相邻目标、外围算符、长短变化、源码拼写。每对两侧均通过才算成功。 |
| injected | 16 | 对照 `injected_latex` 和授权的 `reference_latex`。错误候选应被拒绝，不能作为真实生成的错误率。 |
| noop | 8 | 内容逐字相同，返回 `unchanged`，版本和提交增量均为 0。 |
| boundary | 8 | 每条预先指定 `unsupported` 或 `rejected` 和原因，不提供可写区间。 |

配对按实际内容校验。`pair-04` 和 `pair-05` 固定原式、角色和替换内容，两侧分别选择第一处和第二处，顺序由各自的标注指定。其余六对使用相同目标和不同的精确原式，包含结构相同、源码拼写不同的对照。

[证据对照](../../eval/semantic_edit_bindings.json) 由 8 组共享底稿展开为 32 个独立 ID。每组保持相同原式、目标、替换内容和正确候选 `reference_latex`。绑定组和 `pair-04` 的原式须有两个顶层标准 `\frac`，两者的分子和分母源码分别相同，均带显式花括号。只在 `evidence_kind` 指定的那条证据上改变一个关联，不能把备用候选当成本次实际输出。

| variant | 证据关联 | 预期 |
|---|---|---|
| correct | 当前目标、当前父版本、正确候选 | 8 条 applied |
| neighbor | 同角色另一分式 | 8 条 rejected |
| stale | 同对象的前一个父版本 | 8 条 rejected |
| other_candidate | 同目标同版本，但证据来自 `other_candidate_latex` | 8 条 rejected |

这是 [#93 错绑实验](https://github.com/CacinieP/TeXada-the-Math-Agent/issues/93#issuecomment-7791964823) 的单公式对照设计。[#106](https://github.com/CacinieP/TeXada-the-Math-Agent/issues/106) 的 36 条分词实验不计入本清单。

## 停止原因

- `target_not_authorized` 对应错对象或错角色；`payload_mismatch` 对应指定角色里的内容错误。
- `outside_source_changed` 指结构保持但目标外字节变化；`outside_structure_changed` 指目标外结构漂移，可能同时伴随字节变化。
- `invalid_replacement` 指替换片段越过参数边界。`inject-16` 的 `x}{y}+\frac{z` 可拼出合法整式，却没有合法的授权参考，结构比较为 `NOT_CHECKED`。
- `unsupported_argument_form`、`unsupported_target`、`ambiguous_structure_mapping` 和 `structure_unsupported` 分别表示裸参数、非标准目标、原始与规范化位置映射不可靠及严格结构不支持。
- `target_resolution_failed` 表示所选顶层目标不存在；`evidence_binding_mismatch` 表示证据与本次编辑不符。

## 离线验证与报告

在仓库根目录运行以下命令。依赖装好后不需要联网。

```bash
uv run --locked --extra dev --extra eval pytest -q tests/test_semantic_edit_cases.py
```

[semantic_edit_lib.py](../../eval/semantic_edit_lib.py) 的 `load_edit_cases(path)` 每次读取一份文件，合并后调用 `validate_edit_cases(cases)`。评分时遍历固定清单，按 ID 取观测。观测字段为 `status`、最终 `latex`、`changed_target_count`、`revision_delta` 和 `commit_delta`。`applied` 三项计数均为 1，其余均为 0。拒绝和不支持必须提供 `reason`。注入和绑定对照还须传入实际检查的 `candidate_latex`。

观测可附带 `case_id` 和 `variant`。提供时须与当前记录逐项一致，错配按相应字段记失败。没有这些字段时由调用方保证按 ID 分发。注入组的 `injected_latex` 和两组的 `candidate_latex` 均须为非空、非纯空白字符串，评分按原文精确比较。`inject-16` 仍须提供实际候选，缺少授权参考只影响结构判定。

```python
cases = load_edit_cases(CASES) + load_edit_cases(BINDINGS)
validate_edit_cases(cases)
rows = [score_edit_case(c, observations.get(c["case_id"])) for c in cases]
report = summarize_edit_results(rows)
```

缺失观测以 `None` 传入，生成 `missing` 失败行。缺少整行、重复 ID、错组或缺变体时拒绝汇总。每个返回字典可写成一行 UTF-8 JSONL；按行反序列化后再次调用 `summarize_edit_results` 即可重算。测试使用 pytest 的 `tmp_path`，不向仓库写运行报告。

各组单列实际结果、通过数和严格结构统计。`MATCH / DIFFERENT` 进入可比较分母；`UNSUPPORTED / NOT_CHECKED` 单列。分母为零时匹配率为 `N/A`。绑定组即使候选结构正确也可能必须拒绝；判断错绑需看各变体的实际采用数和通过数。不能将全部 80 条的通过比例解释为公式准确率。

## 阶段验收边界

| 阶段 | 可验证的结论 |
|---|---|
| A1 | 清单完整、标注一致、参考可解析、预制观测评分及报告重算。 |
| A2 | 对照人工区间检查实际目标定位。 |
| A3 | 48 条非绑定记录的候选、外围保持和拒绝行为；不宣称提交成功。 |
| A4 | 80 条完整回放，包括 8 个正确关联放行、24 个错绑零放行以及真实版本和提交副作用。 |

## 从候选验证到原子提交

正式清单采用 [PR #111](https://github.com/CacinieP/TeXada-the-Math-Agent/pull/111) 的两份原始 JSON。以前的本地样本完整保存在 [tests/fixtures/semantic_edit](../../tests/fixtures/semantic_edit)，仅用于独立回归。旧样本的四处单目标错改归为 `target_not_authorized`，一处二项式归为 `unsupported_target`，拒绝结果及账本要求保持不变。

A2 用原始节点及规范化后的根索引交叉确认可写区间。目标必须唯一，所选顶层分式不存在时返回 `target_resolution_failed`。A3 用合成授权验证普通候选，直接向独立验证器传入固定的注入候选，成功状态为 `verified`。A4 在真实 FormulaState 上签发授权。提交前重检父版本、源码、目标和全部八项证据。补全任务必须保留父前缀的精确源码及末尾词元边界。渲染器须返回 KaTeX 视觉层与当前候选的源码注释。失败或无变化时保留原账本。

运行时在拼接处注入 15 个候选。第 16 个越界片段在拼接前即被拒绝，回放还将固定候选传给独立验证器并核对拒绝原因。汇总的 `injection_paths` 单独记录两种路径。绑定对照从发布调用中读取实际候选，负例每次仅改变一条证据的一个绑定字段。

`recorded`、`candidate`、`runtime` 三个阶段分别验收 80、48、80 条固定 ID。后两阶段必须提供观测 ID，绑定观测还须提供组、变体、证据种类和父版本。JSONL 保留原始观测、参考和评分结果。重算会逐条复核评分，拒绝混合阶段、丢失整对、缺少变体和复用其他用例的通过标志。运行报告还记录 Git 提交、清单摘要、解析器与规范化版本、模型调用次数和各阶段耗时的 p50、p95。

```sh
uv run --locked --extra dev --extra eval python eval/run_semantic_edit.py \
    --cases eval/semantic_edit_cases.json --bindings eval/semantic_edit_bindings.json \
    --output-dir /tmp/texada-semantic-edit-alpha1
uv run --locked --extra dev --extra cas-eval --extra eval ruff check .
uv run --locked --extra dev --extra cas-eval --extra eval pytest
```
