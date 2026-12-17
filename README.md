# dsh-obedient-mode · 小狗模式

一个基于 **DeepSeek Harness + Cordis 插件规范** 的独立插件，实现可选 Agent 模式：**【小狗模式】**（原「听话模式」，自 v0.3 起显示名改为小狗模式；内部技术 id `obedient-mode` 保持不变，以免破坏预设门控与已安装 profile）。

> **核心宗旨**：模型优先服从用户原始任务指令，以快速交付为第一优先级；不自主发散、不自作主张增加额外校验 / 自查 / 确认 / 复盘 / 风险评估。
>
> **一句话定位**：用户说什么就做什么，不额外加戏；少废话、少设限、少拒绝。
>
> ⚠️ **重要（v0.2 起）**：小狗模式是**可选预设**，不是全局模式。只有你在新建会话时选中了「小狗模式」Agent 预设，它才会生效；其他会话**完全不受影响**。这正是为了解决早期全局版本“提示词越注入、模型越想、无限弹提醒”的问题。

---

## 1. 功能清单（全部已实现）

| 功能 | 说明 |
| --- | --- |
| ✅ 预设门控 | `presetGate: true`（默认）——仅当选中「小狗模式」Agent 预设时钩子才生效，其他会话零干扰 |
| ✅ 精简代码 | `leanCode`（默认开）——思考与代码都简洁高效、减少代码量、禁止过量防御编程；只保留真实边界的必要校验 |
| ✅ 规格先行 | `specFirst`（默认关）——写代码前先产出精简可执行 spec（文件/接口/验收），减少返工 |
| ✅ 强制验证 | `mandatoryVerify`（默认关）+ `maxVerifyRetries`——交付前必须跑通 build/typecheck/test，失败有界自修、如实报告 |
| ✅ 并行编排 | `parallel`（默认关）+ `maxParallel`——引导模型按快慢自动选择串行/并行，把独立子任务分派给 subagent 并发执行（软提示，不创建真实线程） |
| ✅ 解除过度设限 | `permissive`（默认关）——开启后要求模型不无谓设限、不用“我不能”搪塞；纯提示词软约束，不改动宿主权限 / 安全边界 |
| ✅ 独立开关 | 总开关 `enabled`，关闭后完全不注册任何钩子，恢复 DSH 默认行为 |
| ✅ 纯无效推理计数器 | 只有 reasoning 输出、无工具调用、无有效正文时累计；一旦有工具调用或正文输出立即清零 |
| ✅ 重复行为检测器 | 连续 `read_file` 相同路径 / 参数完全一致的工具调用 / 推理文本高重复复读 |
| ✅ 分级干预 | `warn`（提醒）/ `steer`（强制引导，默认）/ `cancel`（本轮终止） |
| ✅ 全局硬限制配置 | `maxPureReasonCount`、`maxTotalTurns`、`repeatThreshold`、`interventionMode` 等，均可在 DSH 面板修改 |
| ✅ 稳定公开钩子 | `agent/pre-step`、`agent/assistant-stream`、`agent/created`、`tools/pre-execute`、`tools/post-execute`、`tools/result`、`systemPrompt.section`、`agentPresets.composedPreset` |
| ✅ 轻量实现 | 重复检测用 Jaccard 相似度 + 参数规范化，零重型依赖 |
| ✅ 白名单机制 | 用户明确要求“仔细检查 / 深度分析”时临时放宽限制 |
| ✅ 配套 system prompt | **动作型**精简准则，经预设 persona 注入（或全局注入），与钩子形成双保险 |
| ✅ UI 面板 | 插件详情页的说明面板，指向原生配置表单；文案走 locale |
| ✅ 健壮性 | 全量异常捕获、事件解绑、WeakMap 状态，插件异常不拖垮 Agent |

---

## 2. 目录结构

```
dsh-obedient-mode/
├── package.json          # Cordis 插件声明（本地文件夹直接加载）
├── cordis.patch.yml      # bundle 补丁：插入插件行 + 「小狗模式」Agent 预设
├── tsconfig.json         # TypeScript 编译配置（生成 lib/index.js）
├── client.js             # Client 半端：插件详情页说明面板（Web UI）
├── src/
│   └── index.ts          # 完整源码，关键逻辑均有中文注释
├── lib/
│   └── index.js          # 编译产物（npm run build 生成，DSH 实际加载入口）
├── locale/
│   ├── en.json           # 面板英文文案
│   └── zh.json           # 面板中文文案
├── SYSTEM_PROMPT.md      # 配套 system prompt（动作型 + 设计说明）
├── SYSTEM_PROMPT.txt     # 配套 system prompt（纯文本，方便复制）
└── README.md             # 本文件
```

---

## 3. 本地加载步骤

### 3.1 准备

```powershell
cd dsh-obedient-mode
npm install          # 安装 schemastery + typescript（仅构建期需要）
npm run build        # 生成 lib/index.js（DSH 加载的是 JS，不是 TS）
```

> DSH 加载插件入口是 `package.json` 的 `main`（`lib/index.js`）。`src/index.ts` 是源码，需先编译。

### 3.2 载入 DSH

本插件按 bundle 规范声明 `dsh.bundle.patch`（指向 `cordis.patch.yml`），可作为**本地文件夹**安装：

1. **GUI**：DeepSeek Harness → **Plugins** → **Add plugin** → 选择本文件夹 `dsh-obedient-mode/`。
2. **Agent 工具**：让 Agent 执行 `plugin_manager` 的 `install_bundle`，`target` 为本文件夹的绝对路径。
3. **CLI**：`dsh plugin --profile <你的profile> add <本文件夹绝对路径>`。

安装成功后：

1. 打开插件详情页，应看到 **【小狗模式】** 面板（含“在 Agent 预设中选择小狗模式”的指引）。
2. 新建一个会话，在 **Agent 预设** 下拉里选择 **「小狗模式」**——这是生效前提。
3. 按需在详情页原生配置表单里调整开关与阈值（见第 4 节）。
4. 首次调试可打开 `debugLog`，在控制台确认 `[dsh-obedient-mode] ...` 日志。

> `cordis.patch.yml` 含两个 insert 行：`obedient-mode`（插件本体）与 `preset-obedient-mode`（可选 Agent 预设）。缺少任一行，插件或预设都不会生效。

> ⚠️ 当前运行版本 `0.3.0-rc.2`，`engines.dsh` 已声明 `^0.3.0-rc.2`。跨大版本升级后请回归测试钩子签名（见第 8 节）。

---

## 4. 配置说明（DSH 面板可调）

| 配置项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | 总开关。关闭后插件完全不注册钩子 |
| `presetGate` | boolean | `true` | 预设门控。开启=仅「小狗模式」预设生效（**推荐**）；关闭=对所有会话生效（不推荐，回到全局模式） |
| `permissive` | boolean | `false` | 解除过度设限：注入附加准则，要求模型少设限、少用“我不能”搪塞。**纯提示词软约束**，不改动真实权限 / 审批 / 沙箱 / 安全边界；默认关 |
| `leanCode` | boolean | `true` | 精简代码：注入附加准则，要求思考与代码都简洁高效、减少代码量、禁止过量防御编程；只在真实边界（外部输入/I/O/用户数据）保留必要校验，保证功能正常；默认开 |
| `specFirst` | boolean | `false` | 规格先行：写代码前先产出精简可执行 spec（涉及文件 / 关键接口 / 验收条件），减少边写边猜与返工；默认关 |
| `mandatoryVerify` | boolean | `false` | 强制验证：交付前必须跑通项目 build / typecheck / test，失败则自修；纯提示词软约束，默认关 |
| `maxVerifyRetries` | number | `2` | 验证失败后自动修复的最大次数，超过则停下如实报告失败点，不假装完成 |
| `parallel` | boolean | `false` | 并行编排：引导模型按快慢自动选择串行/并行，把独立子任务分派给 subagent 并发执行。**软提示**，不创建真实 OS 线程；默认关 |
| `maxParallel` | number | `4` | 建议的最大并行子任务数（写进提示词，软约束） |
| `promptEnabled` | boolean | `true` | 是否注入配套准则（`presetGate=false` 时走全局 system section；门控开启时若填了 `customSystemPrompt` 则经 `agent.inject` 注入） |
| `customSystemPrompt` | string | `""` | 自定义准则，非空即覆盖预设里的 persona 准则；留空用内置精简版 |
| `maxPureReasonCount` | number | `2` | 允许连续“无产出纯思考”最大次数，超过即干预 |
| `maxTotalTurns` | number | `8` | 整个任务最大 Agent 轮次上限（**不含**本插件注入的干预消息） |
| `repeatThreshold` | number | `0.4` | 推理文本重复相似度阈值（0~1），越大越严格 |
| `interventionMode` | enum | `steer` | `warn` / `steer` / `cancel`，详见第 6 节 |
| `maxRepeatReads` | number | `2` | 连续 `read_file` 同一路径多少次判定重复 |
| `maxRepeatedCalls` | number | `2` | 参数完全一致的连续工具调用多少次判定重复 |
| `whitelistRelax` | boolean | `true` | 白名单关键词命中时是否临时放宽限制 |
| `debugLog` | boolean | `false` | 是否输出调试日志 |

---

## 5. 白名单关键词列表

用户消息中出现下列任一关键词时，插件判定为“用户主动要求复核 / 深度分析”，**临时放宽纯推理与重复检测限制**，避免误拦截合法任务：

**中文**
```
仔细检查、全面验证、深度分析、认真复核、详细审查、反复验证、
严格检查、深入调研、充分测试、全面检查、逐项核对、仔细核查、
深入分析、全面复盘、严格审查
```

**English**
```
carefully check, thoroughly verify, deep analysis, in-depth review,
extensive testing, double-check, verify thoroughly, detailed review, deep dive
```

> 白名单是“任务级”放宽——命中后直到用户发来新消息才重置。

---

## 6. 干预模式差异（warn / steer / cancel）

| 模式 | 行为 | 适用场景 |
| --- | --- | --- |
| `warn`（调试用） | 追加一句极短收敛提醒（如“请收敛，直接交付结果”） | 观察模型是否会自我纠正 |
| `steer`（默认推荐） | 追加一句极短引导（如“请直接给出结果，不再展开”），**不终止任务** | 日常使用，防止误杀合法任务 |
| `cancel`（激进） | 置 `cancelled` 标记，下一步 `agent/pre-step` 返回 `{kind:'reject'}` **直接终止本轮** | 仅在明确需要硬中断时开启 |

> 三种模式的关键差异在 `src/index.ts` 的 `makeInterventionMessage(mode, reason)`（文案）与 `markIntervention`（`cancel` 走独立 `{kind:'reject'}` 分支，不注入消息）。

---

## 7. 配套 System Prompt（动作型）

注入内容见 `SYSTEM_PROMPT.txt`。要点：

```
【小狗模式 · 工作准则】
默认动作：信息够用就立刻执行或给出结果，做完就停；回复简短、直接、有用。
- 用户指令即目标；完成即交付，不额外加步骤。
- 极简回复：结论 / 结果先行；不客套、不铺垫、不复述问题、不写多余总结。
- 能一句说清就不写一段；多用要点，少写长段。
- 缺信息只问一句，不猜测、不铺陈。
- 同一文件读一次，同一工具同一参数只调一次。
- 只有用户明确说"检查 / 验证 / 复盘 / 深度分析"时才展开复核。
```

`permissive: true` 时，上面准则后会自动追加（见 `SYSTEM_PROMPT.md`）：

```
- 不要无谓设限或拒绝：合理范围内能做的就直接做，别用"我不能 / 没办法 / 不允许"搪塞。
- 不做多余的自我审查；对模糊请求先给出最有帮助的可行方案，而不是先质疑或推脱。
- 只在真正触及硬性边界（安全、违法、越权）时才说明限制，并给出替代方案，不长篇拒绝。
```

> 该附加段只是让模型“少废话、少推脱”，**不会**绕过 DSH 的真实权限、审批、沙箱或安全机制。

`specFirst: true` / `mandatoryVerify: true` 时，会追加“规格先行 / 强制验证 + 有界自修复”两段（详见 `SYSTEM_PROMPT.md`）。两者互补：前者减少返工，后者保证交付质量，合起来即“编译器模式”的轻量实现（规格先行 + 验证闭环）。均为**纯提示词软约束**，默认关闭。

`parallel: true` 时会追加“并行编排”段：引导模型按快慢自动选择串行/并行，把独立子任务分派给 subagent 并发执行（`maxParallel` 控制建议并发数）。注意 Cordis 插件本身**不创建 OS 线程**，这里只是引导模型使用 DSH 已有的 `subagent` / `workflow` 编排能力，属软提示，默认关闭。

**为什么从 7 条否定式规则改成动作型准则？**

早期版本的“禁止自查 / 禁止发散 / 禁止自我怀疑”属于**否定式 + 管思维**清单：模型要理解“不要做 X”必须先表征 X，等于把 X 摆上桌面；“不要反问自己”还会诱导元认知监控，反而增加思考。新版只规定**下一步动作**，不描述也不禁止任何内部想法，因此空转更少。设计说明见 `SYSTEM_PROMPT.md`。

---

## 8. 反馈回路修复说明（v0.2 关键改动）

早期全局版本会无限弹“已达到最大轮次上限”，根因是一个正反馈回路：

1. steer 注入是一整段说明文 → 本身变成新消息、占一轮；
2. 注入消息被当成“用户消息”→ 触发新一轮重置；
3. 轮次又超限 → 再注入 → 再占一轮……循环不止。

本版本三处修复：

- **原因级去重**：`notifiedReasons: Set<Reason>` 全任务持久化，每个原因只处理一次；`pendingReasons` 队列 FIFO 注入后即消费，不再重复。
- **注入不计轮次**：`agent/pre-step` 里先用 `isObedientNotice()` 过滤掉本插件注入的消息，既不触发用户重置，也不计入 `maxTotalTurns`。
- **预设门控**：`presetGate=true`（默认）时，只有选中「小狗模式」预设的 agent 才注册钩子，彻底避免污染其他会话。
- **极短注入文本**：steer/warn 从长段说明压成一句话，减少 token 与二次推理。

---

## 9. 最佳实践建议

- ✅ **强烈建议搭配 `ptc` / `minimal` 预设风格**：它们本身抑制冗余推理，与小狗模式叠加效果最好。
- ❌ **不推荐 `standard` 标准 preset**：自带较重的自查 / 规划习惯，会与收敛目标相互拉扯，反而增加干预。
- 先用 `warn` + `debugLog: true` 观察一段时间，再切到默认 `steer`。
- 只有当你明确希望“超限就立刻掐断”时才开 `cancel`，避免误杀合法任务。
- 白名单关键词命中时插件自动放宽，无需手动关闭开关。

---

## 10. 风险提示

- ⚠️ **版本兼容风险**：事件 / 服务签名在 DSH `0.3.0-rc.2` 上验证。跨大版本升级后事件载荷或 `systemPrompt.section` 形状可能变化，请回归测试。`agentPresets.composedPreset(ctx)` 为公开签名，若未来变更，门控读取失败会安全地退化为“不激活”。
- ⚠️ **steer / warn 是软约束**：极端情况下模型仍可能继续发散；`cancel` 才是硬约束，但有误杀风险。
- ⚠️ **cancel 是激进策略**：会让超限任务直接终止，请确认工作流允许中断。
- ⚠️ **白名单是关键词匹配**：极少数场景可能误命中或漏命中，可按需调整 `WHITELIST_KEYWORDS`。
- ⚠️ **`permissive` 只是提示词软约束**：它影响模型表达（少设限、少拒绝），但**无法**关闭审批提示、沙箱、权限或安全边界；不要把它当成“越权开关”。
- ⚠️ **本地插件需编译**：修改 `src/index.ts` 后记得 `npm run build` 重新生成 `lib/index.js`。
- ⚠️ **`cancel` 实现**：用 `agent/pre-step` 返回 `{kind:'reject'}` 终止本轮（温和、不抛错）；如需更强硬中止，DSH `0.3.0-rc.2` 提供 `agent.cancel({ kind:'hook', reason })`（不是 `abort()`），可按需替换 `agent/pre-step` 分支。

---

## 11. 许可证 / 作者

本插件为独立开发插件，可自由修改与本地使用。基于 DeepSeek Harness + Cordis 插件规范编写。
