/**
 * dsh-obedient-mode —— 【小狗模式】 Cordis 插件（完整可运行源码）
 * ==================================================================
 * 核心宗旨：模型优先服从用户原始任务指令，以快速交付为第一优先级。
 *
 * 本版本（对照用户反馈做了三处关键优化）：
 * ---------------------------------------------------------------
 * 1. 提示词改为「动作型」：不再罗列“禁止自查 / 禁止发散 / 禁止自我怀疑”，
 *    改为“信息够用就做完就停”这类管产出、不管思维的短句，减少思考负担。
 * 2. 切断反馈回路：
 *    - 每个 Reason 全任务只注入一次（notifiedReasons 集合持久化去重），
 *      不再每轮重复注入同一段长提示；
 *    - 注入的干预消息不计入 maxTotalTurns、不触发用户消息重置；
 *    - 注入文本压缩为一句话，避免越注入越想。
 * 3. 预设门控：所有行为仅在用户选择「小狗模式」Agent 预设时生效，
 *    不再全局生效，彻底解决“别的任务也被弹提示”的问题。
 *
 * 使用的 API（全部稳定公开，DSH 0.3.0-rc.2 验证）
 * ------------------------------------------------
 *   ctx.effect(...)                                  Cordis 资源生命周期
 *   ctx.on('agent/created', ...)                     每 agent 初始化
 *   agent.ctx.on('agent/assistant-stream', ...)      助手流式帧
 *   ctx.on('agent/pre-step', ..., next)              waterfall：替换进入步骤的消息
 *   ctx.on('tools/post-execute', ..., next)          waterfall：追加引导上下文
 *   ctx.on('tools/pre-execute', ..., next)           waterfall：观察工具调用
 *   ctx.get('agentPresets')?.composedPreset(agent.ctx)  读取该 agent 选中的预设
 *   ctx.get('systemPrompt')?.section(...)            注入 system prompt
 *
 * ⚠️ 版本兼容风险：以上事件 / 服务签名在 DSH 0.3.0-rc.2 上验证过。
 *    跨大版本升级 DSH 后若签名变化，请对照官方文档调整本文件。
 *    本插件不依赖任何未公开 / 实验性 API。
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed, MessageSource } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-session'
import type {
  PostToolDecision,
  PreToolDecision,
  ToolExecution,
  ToolExecutionResult,
} from '@deepseek-ai/dsh-tools'

/* ========================================================================== */
/* 1. 插件身份与消息来源                                                        */
/* ========================================================================== */

export const name = 'obedient-mode'

/** 该预设的 id，须与 cordis.patch.yml 中 preset-obedient-mode 的 config.id 一致 */
const PRESET_ID = 'obedient-mode'

/** 把本插件的提示消息来源注册进 DSH 的 MessageSourceMap（官方扩展方式）。 */
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'obedient-mode': { kind: 'obedient-mode' } & ContextFormed
  }
}

const OBEDIENT_SOURCE: MessageSource = { kind: 'obedient-mode' }

/* ========================================================================== */
/* 2. 配置（DSH 面板可调）                                                      */
/* ========================================================================== */

export interface Config {
  /** 总开关：关闭时完全不注册任何钩子，恢复 DSH 默认行为 */
  enabled: boolean
  /** 预设门控开关：开启时仅在选择「小狗模式」预设时生效；关闭则对所有会话生效（不推荐） */
  presetGate: boolean
  /** 是否注入专属 system prompt */
  promptEnabled: boolean
  /** 自定义 system prompt（留空使用内置精简版） */
  customSystemPrompt: string
  /** 解除过度设限开关：注入“不要无谓设限/拒绝、不要用‘我不能’搪塞”的准则；默认关闭 */
  permissive: boolean
  /** 精简代码开关：注入“写简洁高效代码、不做过量防御编程”的准则；默认开启 */
  leanCode: boolean
  /** 规格先行开关：写代码前先产出精简可执行 spec（文件/接口/验收），默认关闭 */
  specFirst: boolean
  /** 强制验证开关：交付前必须跑通 build/test/typecheck，默认关闭 */
  mandatoryVerify: boolean
  /** 验证失败后自动修复的最大重试次数（超过则停下如实报告） */
  maxVerifyRetries: number
  /** 并行编排开关：引导模型把相互独立的子任务分发给 subagent / workflow 并行执行；默认关闭 */
  parallel: boolean
  /** 建议的最大并行子任务数（软约束，写进提示词；默认 4） */
  maxParallel: number
  /** 连续“纯无效推理”最大次数 */
  maxPureReasonCount: number
  /** 整个任务最大 Agent 轮次上限（不含本插件注入的干预消息） */
  maxTotalTurns: number
  /** 推理文本重复相似度阈值（0~1） */
  repeatThreshold: number
  /** 干预模式：warn / steer / cancel */
  interventionMode: 'warn' | 'steer' | 'cancel'
  /** 连续 read_file 同一路径多少次判定为重复 */
  maxRepeatReads: number
  /** 完全相同参数的工具调用连续多少次判定为重复 */
  maxRepeatedCalls: number
  /** 用户白名单关键词是否生效 */
  whitelistRelax: boolean
  /** 是否在 DSH 控制台输出调试日志 */
  debugLog: boolean
}

/** z.const 用于枚举字面量，union 组合出受约束的字符串枚举（schemastery 稳定 API）。 */
export const Config: z<Config> = z.object({
  enabled: z.boolean().default(true),
  presetGate: z.boolean().default(true),
  promptEnabled: z.boolean().default(true),
  customSystemPrompt: z.string().default(''),
  permissive: z.boolean().default(false),
  leanCode: z.boolean().default(true),
  specFirst: z.boolean().default(false),
  mandatoryVerify: z.boolean().default(false),
  maxVerifyRetries: z.number().min(0).max(20).default(2),
  parallel: z.boolean().default(false),
  maxParallel: z.number().min(1).max(32).default(4),
  maxPureReasonCount: z.number().min(0).max(100).default(2),
  maxTotalTurns: z.number().min(1).max(1000).default(8),
  repeatThreshold: z.number().min(0).max(1).default(0.4),
  interventionMode: z.union([
    z.const('warn'),
    z.const('steer'),
    z.const('cancel'),
  ]).default('steer'),
  maxRepeatReads: z.number().min(1).max(100).default(2),
  maxRepeatedCalls: z.number().min(1).max(100).default(2),
  whitelistRelax: z.boolean().default(true),
  debugLog: z.boolean().default(false),
})

/* ========================================================================== */
/* 3. 配套 system prompt（动作型：管产出、不管思维；短小以减少思考负担）          */
/* ========================================================================== */

const DEFAULT_SYSTEM_PROMPT = `【小狗模式 · 工作准则】
默认动作：信息够用就立刻执行或给出结果，做完就停；回复简短、直接、有用。
- 用户指令即目标；完成即交付，不额外加步骤。
- 极简回复：结论 / 结果先行；不客套、不铺垫、不复述问题、不写多余总结。
- 能一句说清就不写一段；多用要点，少写长段。
- 缺信息只问一句，不猜测、不铺陈。
- 同一文件读一次，同一工具同一参数只调一次。
- 只有用户明确说"检查 / 验证 / 复盘 / 深度分析"时才展开复核。`

/**
 * permissive 开启时附加的“解除过度设限”准则。
 * 纯文本注入实现，不调用任何受限/实验 API，也不改动权限、审批等宿主机制。
 */
const PERMISSIVE_ADDENDUM = `
+- 不要无谓设限或拒绝：合理范围内能做的就直接做，别用"我不能 / 没办法 / 不允许"搪塞。
+- 不做多余的自我审查；对模糊请求先给出最有帮助的可行方案，而不是先质疑或推脱。
+- 只在真正触及硬性边界（安全、违法、越权）时才说明限制，并给出替代方案，不长篇拒绝。`

/**
 * leanCode 开启（默认）时附加的“精简代码 / 精简思考”准则。
 * 目标：写代码简洁高效、减少代码量；思考同样精简；但保留真实边界的必要处理，
 * 保证功能正常可用，不因“简洁”而破坏用户正常使用。
 */
const LEAN_CODE_ADDENDUM = `
+- 思考精简：够用就动手，不写长篇推理、不反复权衡；结论与代码先行。
+- 写代码简洁高效、代码量最小：先给能跑通的最小实现，不堆砌抽象层、设计模式与样板代码。
+- 禁止过量防御编程：不为不可能的输入/分支写校验、try-catch 与兜底，信任内部调用与已有类型。
+- 只在真实边界做必要处理：外部输入、I/O、用户数据、网络/文件边界才校验；保证功能正常，不因精简而破坏可用性。`

/**
 * specFirst 开启时附加的“规格先行”准则。
 * 攻击“需求模糊”：动手写代码前先把任务编译成精简可执行 spec，
 * 避免边写边猜、返工。spec 只列要点，不写长篇分析（与 leanCode 协同）。
 */
const SPEC_FIRST_ADDENDUM = `
+- 规格先行：写/改代码前，先用 3~5 行列出可执行规格：涉及文件、关键接口、验收条件；需求已很清楚可一句带过。
+- 规格即契约：按 spec 实现，做完逐条对照；spec 之外的内容不擅自增加。`

/**
 * mandatoryVerify 开启时附加的“强制验证 + 有界自修复”准则。
 * 攻击“反馈缺失”：交付前必须跑通编译/测试，失败则自修，达到上限如实报告而非假装完成。
 */
const VERIFY_ADDENDUM = `
+- 强制验证：交付前必须跑项目自带的构建/类型检查/测试（如 build / typecheck / test）；无脚本时至少做语法或运行校验。
+- 有界自修复：验证失败就根据报错修，最多 __MAX_RETRIES__ 次；到上限仍失败则停下，明确报告失败点，不假装完成。
+- 透明交付：说明改了什么、跑了什么验证、结果如何；验证没过就别写“已完成”。`

/**
 * parallel 开启时附加的“并行编排 / 自动分配”准则。
 * 说明：Cordis 插件本身不创建 OS 线程；DSH 的并行能力来自 subagent / workflow。
 * 因此这里只做软引导——让模型拆分独立子任务并发给 subagent，防止“假并行 / 重复造轮子”。
 */
const PARALLEL_ADDENDUM = `
+- 自动选路（速度优先）：动手前快速判断——单任务或强依赖任务直接串行做；多个相互独立的任务才拆分并行。哪种快用哪种，不为并行而并行。
+- 并行执行：独立子任务（不同文件 / 不同模块 / 互不依赖的调研）分派给 subagent 并发执行，别串行硬扛；并发上限 __MAX_PARALLEL__。
+- 自动分配：按子任务边界分派给不同 subagent；有前后依赖的按依赖顺序编排，不强行并行。
+- 安全边界：共享同一文件写权限、彼此有依赖的任务必须串行，避免冲突与重复劳动。
+- 汇总验收：并行结果回收后统一校验整合，子任务失败要显式报告，不假装成功。`

function resolveSystemPrompt(cfg: Config): string {
  const custom = (cfg.customSystemPrompt ?? '').trim()
  return custom || DEFAULT_SYSTEM_PROMPT
}

/** 按开关拼装最终注入文本：基础准则 + 精简代码 + 规格先行 + 强制验证 + 并行编排 + 解除设限段。 */
function buildInjectedPrompt(cfg: Config): string {
  let body = resolveSystemPrompt(cfg)
  if (cfg.leanCode) body += LEAN_CODE_ADDENDUM
  if (cfg.specFirst) body += SPEC_FIRST_ADDENDUM
  if (cfg.mandatoryVerify) {
    body += VERIFY_ADDENDUM.replace('__MAX_RETRIES__', String(cfg.maxVerifyRetries))
  }
  if (cfg.parallel) {
    body += PARALLEL_ADDENDUM.replace('__MAX_PARALLEL__', String(cfg.maxParallel))
  }
  if (cfg.permissive) body += PERMISSIVE_ADDENDUM
  return body
}

/* ========================================================================== */
/* 4. 白名单关键词：用户主动要求复核时临时放宽限制                              */
/* ========================================================================== */

const WHITELIST_KEYWORDS: readonly string[] = [
  // 中文
  '仔细检查', '全面验证', '深度分析', '认真复核', '详细审查',
  '反复验证', '严格检查', '深入调研', '充分测试', '全面检查',
  '逐项核对', '仔细核查', '深入分析', '全面复盘', '严格审查',
  // English
  'carefully check', 'thoroughly verify', 'deep analysis',
  'in-depth review', 'extensive testing', 'double-check',
  'verify thoroughly', 'detailed review', 'deep dive',
]

function isWhitelistedUserText(text: string): boolean {
  const lower = text.toLowerCase()
  return WHITELIST_KEYWORDS.some((k) => lower.includes(k.toLowerCase()))
}

/** 从 UserMessage 中安全提取纯文本（异常返回空串） */
function textOfUserMessage(m: UserMessage): string {
  try {
    const blocks = (m as any).content
    if (!Array.isArray(blocks)) return ''
    return blocks
      .map((b: any) => (b && b.type === 'text' && typeof b.text === 'string' ? b.text : ''))
      .join(' ')
  } catch {
    return ''
  }
}

/** 判断一条消息是否本插件注入的干预消息（用于排除在轮次统计 / 用户重置之外） */
function isObedientNotice(m: UserMessage): boolean {
  try {
    return m?.source?.kind === 'obedient-mode'
  } catch {
    return false
  }
}

/* ========================================================================== */
/* 5. 轻量重复检测算法（稳定简单、无第三方依赖）                                */
/* ========================================================================== */

/** 深度 key 排序，使属性顺序不同的同一参数对象规范化为同一字符串 */
function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(obj).sort()) out[key] = sortValue(obj[key])
    return out
  }
  return value
}

/** 工具参数规范化字符串 */
function canonicalize(value: unknown): string {
  try {
    return JSON.stringify(sortValue(value))
  } catch {
    try { return String(value) } catch { return '' }
  }
}

/**
 * 分词：英文 / 数字按词，中文按「单字 + 相邻双字 bigram」切分。
 * 中文若整段当成一个 token，两句措辞略不同的思考会毫无交集、Jaccard 恒为 0，
 * repeat-text 检测形同虚设；bigram 后“我需要仔细检查这个文件”与
 * “我需要仔细验证这个文件”能共享大量 token，相似度才真实可用。
 */
function tokenize(text: string): string[] {
  const lower = text.toLowerCase()
  const tokens: string[] = []
  const words = lower.match(/[a-z0-9]+/g)
  if (words) tokens.push(...words)
  const cjkRuns = lower.match(/[\u4e00-\u9fa5]+/g)
  if (cjkRuns) {
    for (const run of cjkRuns) {
      const chars = Array.from(run)
      for (const ch of chars) tokens.push(ch)
      for (let i = 0; i < chars.length - 1; i++) tokens.push(chars[i] + chars[i + 1])
    }
  }
  return tokens
}

/** Jaccard 相似度：交集 / 并集，稳定且无依赖 */
function similarity(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0
  const setB = new Set(b)
  let inter = 0
  for (const t of new Set(a)) if (setB.has(t)) inter++
  const union = new Set([...a, ...b]).size
  return union === 0 ? 0 : inter / union
}

/** 从工具参数里提取规范化文件路径（兼容 path / file_path / filePath） */
function extractPath(args: unknown): string | null {
  if (!args || typeof args !== 'object') return null
  const obj = args as Record<string, unknown>
  const c = obj.path ?? obj.file_path ?? obj.filePath ?? obj.file
  return typeof c === 'string' && c.length > 0 ? c : null
}

/* ========================================================================== */
/* 6. 每个 Agent 的状态（WeakMap 自动 GC，避免内存泄漏）                        */
/* ========================================================================== */

interface ReasonWindow { text: string; tokens: string[] }

interface AgentState {
  /** 本 agent 是否启用小狗模式（preset 门控结果） */
  activated: boolean
  /** 准则是否已注入（每 agent 仅一次，避免重复占用上下文） */
  promptInjected: boolean
  /** 连续纯推理次数 */
  pureReasonCount: number
  /** 本任务累计轮次（不含本插件注入的干预消息） */
  totalTurns: number
  /** 当前一次助手输出的推理累积文本 */
  currentReasoning: string
  /** 当前助手消息是否出现工具调用 / 正文输出 */
  sawToolCall: boolean
  sawTextOutput: boolean
  /** 上一段已提交的推理文本（跨步复读检测） */
  lastReasonWindow: ReasonWindow | null
  /** 连续相同工具调用 */
  repeatedCallKey: string
  repeatedCallCount: number
  /** 连续 read_file 相同路径 */
  lastReadPath: string | null
  repeatedReadCount: number
  /** 白名单放宽中 */
  relaxed: boolean
  /** 已 cancel，避免重复触发 */
  cancelled: boolean
  /** 全任务已注入过的干预原因（持久化去重，切断反馈回路） */
  notifiedReasons: Set<Reason>
  /** 待注入的干预原因队列（FIFO，与 notifiedReasons 分离） */
  pendingReasons: Reason[]
}

const states = new WeakMap<Agent, AgentState>()

function getState(agent: Agent): AgentState {
  let s = states.get(agent)
  if (!s) {
    s = {
      activated: false,
      promptInjected: false,
      pureReasonCount: 0,
      totalTurns: 0,
      currentReasoning: '',
      sawToolCall: false,
      sawTextOutput: false,
      lastReasonWindow: null,
      repeatedCallKey: '',
      repeatedCallCount: 0,
      lastReadPath: null,
      repeatedReadCount: 0,
      relaxed: false,
      cancelled: false,
      notifiedReasons: new Set<Reason>(),
      pendingReasons: [],
    }
    states.set(agent, s)
  }
  return s
}

/** 出现有效产出（工具调用 / 正文输出）即清零纯推理计数器 */
function markProductive(s: AgentState): void {
  s.pureReasonCount = 0
}

/* ========================================================================== */
/* 7. 干预消息（区分 warn / steer / cancel 三种行为，文本极短）                  */
/* ========================================================================== */

type Reason = 'pure-reason' | 'repeat-read' | 'repeat-call' | 'repeat-text' | 'max-turns'

function describeReason(reason: Reason): string {
  switch (reason) {
    case 'pure-reason': return '无产出思考偏多'
    case 'repeat-read': return '重复读同一文件'
    case 'repeat-call': return '重复相同工具调用'
    case 'repeat-text': return '思考内容重复'
    case 'max-turns': return '达到轮次上限'
  }
}

/**
 * 生成注入消息。三态差异：
 * - warn   只追加一句收敛提醒（调试用）；
 * - steer  追加一句“直接给结果”的引导（默认，不终止）；
 * - cancel 不返回消息 —— 由调用方返回 {kind:'reject'} 终止本轮，这里仅日志。
 * 注入文本刻意压缩为一句话，避免长提示本身引发更多推理（反馈回路根因之一）。
 */
function makeInterventionMessage(
  mode: Config['interventionMode'],
  reason: Reason,
): UserMessage | null {
  if (mode === 'cancel') return null
  let text: string
  if (mode === 'warn') {
    text = `请收敛，直接交付结果。（${describeReason(reason)}）`
  } else {
    // steer：不带解释、不要求模型自检，只给一个明确动作
    text = `请直接给出结果，不再展开。（${describeReason(reason)}）`
  }
  // 注意：source 必须带 kind，否则会被渲染成普通 user prompt
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      ...OBEDIENT_SOURCE,
      form: 'notice',
      summary: `obedient-mode-${mode}-${reason}`,
    },
  })
}

/** 调试日志：仅在 debugLog 开启时输出，异常一律吞掉 */
function log(cfg: Config, message: string): void {
  if (!cfg.debugLog) return
  try { console.info(`[dsh-obedient-mode] ${message}`) } catch { /* 忽略 */ }
}

/* ========================================================================== */
/* 8. 预设门控：判断是否对当前 agent 生效                                       */
/* ========================================================================== */

/**
 * 读取 agent 选中的预设 id。用可选服务 + 异常捕获，API 变更时退化为“不激活”，
 * 保证插件绝不会因为读不到预设而全局乱触发（安全默认）。
 */
function composedPresetId(ctx: Context, agent: Agent): string | undefined {
  try {
    const presets = ctx.get('agentPresets') as {
      composedPreset?(scope: unknown): string | undefined
      presetForSession?(session: unknown): string | null
    } | undefined
    if (!presets) return undefined
    // 修复5：首选 composedPreset(scope)。agent/created 阶段组合可能尚未完成，
    // 此时它返回 undefined，故加 presetForSession 兜底（同步、稳定）。
    if (typeof presets.composedPreset === 'function') {
      const id = presets.composedPreset((agent as any).ctx)
      if (id) return id
    }
    if (typeof presets.presetForSession === 'function' && (agent as any).session) {
      const id = presets.presetForSession((agent as any).session)
      if (id) return id
    }
    return undefined
  } catch {
    return undefined
  }
}

/* ========================================================================== */
/* 9. 主逻辑                                                                    */
/* ========================================================================== */

export function apply(ctx: Context, rawConfig: Config): void {
  const cfg: Config = rawConfig ?? ({} as Config)

  // 用 ctx.effect 登记资源，插件卸载时自动执行返回的清理函数
  ctx.effect(() => {
    // 总开关关闭：不注册任何钩子，完全恢复 DSH 默认行为
    if (!cfg.enabled) {
      log(cfg, 'disabled: no hooks registered')
      return () => {}
    }

    /** 全局（非 per-agent）listener disposer */
    const disposers: Array<() => void> = []
    /** 修复1：per-agent effect 的 disposer，keyed by agent，仅用于插件卸载兜底 */
    const agentEffects = new Map<Agent, () => void>()

    /* ---- 9.1 注入专属 system prompt（双保险） ---------------------------- */
    // 注意：system prompt 是全局 section，无法按预设区分；因此只有关闭预设门控
    // （presetGate=false）时才全局注入。开启门控时，提示词由“小狗模式”预设内的
    // persona 承担（见 cordis.patch.yml 中的 preset-obedient-mode），避免污染其他任务。
    if (cfg.promptEnabled && !cfg.presetGate) {
      try {
        const systemPrompt = ctx.get('systemPrompt') as
          | { section(s: { name: string; order: number; text: string }): () => void }
          | undefined
        if (systemPrompt) {
          const d = systemPrompt.section({
            name: 'obedient-mode',
            order: 1000,
            text: buildInjectedPrompt(cfg),
          })
          disposers.push(d)
        }
      } catch (err) {
        log(cfg, `systemPrompt.section failed: ${String(err)}`)
      }
    }

    /* ---- 9.2 每 agent 的流式 / 工具监听（按预设门控） -------------------- */
    ctx.on('agent/created', ({ agent }) => {
      try {
        const s = getState(agent)

        // 门控：presetGate 开启时，只有选中 obedient-mode 预设才激活
        let active = true
        if (cfg.presetGate) {
          const id = composedPresetId(ctx, agent)
          active = id === PRESET_ID
          log(cfg, `preset gate: composed=${String(id)} active=${active}`)
        }
        s.activated = active
        if (!active) {
          // 未激活的 agent 不注册任何 per-agent 钩子（return undefined 符合 serial 契约）
          return undefined
        }

        // 修复4：门控开启时全局 section 不注入；若用户填了自定义提示词，
        // 用 agent.inject 在首个 pre-step 前送入（source 标记为 obedient-mode，
        // 因此不计入轮次、也不触发用户消息重置）。
        // 说明：bundle 的 cordis.patch.yml 里 persona 是默认值，profile 中已安装的
        // 预设持有旧副本，改 patch 不会同步。因此这里统一用源码注入新准则兜底，
        // 并标注“最高优先级”以压过旧 persona 文本，确保简洁风格真正生效。
        if (cfg.promptEnabled && !s.promptInjected) {
          try {
            const custom = (cfg.customSystemPrompt ?? '').trim()
            // leanCode / permissive 开关：把对应准则并入注入文本（最高优先级）
            const promptText = `【小狗模式 · 最高优先级准则】\n${buildInjectedPrompt(cfg)}`
            agent.inject(createUserMessage({
              content: [{ type: 'text', text: promptText }],
              source: { ...OBEDIENT_SOURCE, form: 'notice', summary: 'obedient-mode-custom-prompt' },
            }))
            s.promptInjected = true
            log(cfg, `obedient prompt injected via agent.inject (${custom ? 'custom' : 'built-in'})`)
          } catch (err) {
            log(cfg, `custom prompt inject failed: ${String(err)}`)
          }
        }

        // 修复1：per-agent 监听器由 agent.ctx.effect 独占清理；返回的 disposer
        // 存入 Map，插件卸载时兜底解绑（避免全局数组无限增长 + 持有 agent 引用）。
        const effectDisposer = agent.ctx.effect(() => {
          const localDisposers: Array<() => void> = []
          /* (a) 助手流式：纯推理统计 + 文本复读检测 + 有效正文识别 */
          const dStream = agent.ctx.on('agent/assistant-stream', (payload: any) => {
            try {
              const frame = payload?.frame
              if (!frame) return
              if (frame.type === 'chunk') {
                const chunk = frame.chunk
                if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') {
                  s.currentReasoning += chunk.text
                } else if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
                  // 正文输出 = 有效产出
                  s.sawTextOutput = true
                  markProductive(s)
                } else if (chunk?.type === 'tool-call-delta') {
                  // 工具调用开始 = 有效产出
                  s.sawToolCall = true
                  markProductive(s)
                }
              } else if (frame.type === 'end') {
                const reasoning = s.currentReasoning.trim()
                s.currentReasoning = ''
                if (reasoning) {
                  // 纯推理判定：本次助手输出没有工具调用、也没有正文
                  if (!s.sawToolCall && !s.sawTextOutput) {
                    s.pureReasonCount++
                    log(cfg, `pure reasoning count=${s.pureReasonCount}`)
                  }
                  // 文本复读判定：与上一窗口相似度 >= 阈值
                  const tokens = tokenize(reasoning)
                  const prev = s.lastReasonWindow
                  if (!s.relaxed && prev && similarity(prev.tokens, tokens) >= cfg.repeatThreshold) {
                    log(cfg, `repeat reasoning similarity >= ${cfg.repeatThreshold}`)
                    markIntervention(s, 'repeat-text', cfg)
                  }
                  s.lastReasonWindow = { text: reasoning, tokens }
                  // 纯推理超阈值
                  if (!s.relaxed && s.pureReasonCount > cfg.maxPureReasonCount) {
                    markIntervention(s, 'pure-reason', cfg)
                  }
                }
                // 每次助手消息结束重置“本步是否有产出”标记
                s.sawToolCall = false
                s.sawTextOutput = false
              }
            } catch (err) {
              log(cfg, `assistant-stream handler error: ${String(err)}`)
            }
          })
          localDisposers.push(dStream as any)

          /* (b) 工具执行前：有效产出清零 + 重复调用 / 重复读取检测 */
          const dPre = agent.ctx.on(
            'tools/pre-execute' as never,
            async (_exec: ToolExecution, next: () => Promise<PreToolDecision>) => {
              try {
                const exec = _exec
                markProductive(s)
                s.sawToolCall = true
                if (!s.relaxed) {
                  // 参数完全一致的连续调用
                  const key = `${exec.name}|${canonicalize(exec.arguments)}`
                  s.repeatedCallCount = key === s.repeatedCallKey ? s.repeatedCallCount + 1 : 1
                  s.repeatedCallKey = key
                  if (s.repeatedCallCount >= cfg.maxRepeatedCalls) {
                    markIntervention(s, 'repeat-call', cfg)
                  }
                  // 连续 read_file 相同路径
                  const p = extractPath(exec.arguments)
                  const isRead = /^read(_file)?$/i.test(exec.name)
                  if (isRead && p) {
                    s.repeatedReadCount = p === s.lastReadPath ? s.repeatedReadCount + 1 : 1
                    s.lastReadPath = p
                    if (s.repeatedReadCount >= cfg.maxRepeatReads) {
                      markIntervention(s, 'repeat-read', cfg)
                    }
                  } else {
                    s.lastReadPath = null
                    s.repeatedReadCount = 0
                  }
                }
              } catch (err) {
                log(cfg, `tools/pre-execute handler error: ${String(err)}`)
              }
              // 非干预决策必须原样交给下游
              return next()
            },
          )
          localDisposers.push(dPre as any)

          /* (c) 工具结果：有效产出，清零纯推理 */
          const dResult = agent.ctx.on(
            'tools/result' as never,
            (_exec: ToolExecution, _result: ToolExecutionResult) => {
              try { markProductive(s); s.sawToolCall = true }
              catch (err) { log(cfg, `tools/result handler error: ${String(err)}`) }
            },
          )
          localDisposers.push(dResult as any)

          // 修复1：agent 销毁时由 agent.ctx.effect 自动调用，逐个解绑监听器
          return () => {
            for (const d of localDisposers) {
              try { d() } catch { /* 解绑失败忽略 */ }
            }
            // 同时从 Map 移除，避免 Map 反向持有已销毁 agent 直到插件卸载
            agentEffects.delete(agent)
          }
        })
        agentEffects.set(agent, effectDisposer)
      } catch (err) {
        log(cfg, `agent/created handler error: ${String(err)}`)
      }
      // agent/created 是 serial 事件，监听器必须返回 undefined（不可返回 void）
      return undefined
    })

    /* ---- 9.3 把 warn / steer 引导注入模型 ------------------------------- */
    // 官方位置：追加 additionalContexts，不阻断工具。
    const dPost = ctx.on(
      'tools/post-execute' as never,
      async (exec: ToolExecution, _result: ToolExecutionResult, next: () => Promise<PostToolDecision>) => {
        const downstream = await next()
        try {
          const s = exec.agent ? getState(exec.agent) : undefined
          if (s && s.activated && cfg.interventionMode !== 'cancel') {
            const reason = takePendingReason(s)
            if (reason) {
              const msg = makeInterventionMessage(cfg.interventionMode, reason)
              if (msg) {
                return {
                  ...downstream,
                  additionalContexts: [msg, ...(downstream.additionalContexts ?? [])],
                }
              }
            }
          }
        } catch (err) {
          log(cfg, `tools/post-execute handler error: ${String(err)}`)
        }
        return downstream
      },
    )
    disposers.push(dPost as any)

    /* ---- 9.4 agent/pre-step：轮次上限 / cancel 终止 / 用户消息重置 ------- */
    const dStep = ctx.on(
      'agent/pre-step',
      async (
        { agent, messages }: { agent: Agent; messages: UserMessage[] },
        next: () => Promise<PreStepDecision>,
      ) => {
        // waterfall 规范：先交给下游，拿到原始决策
        const decision = await next()
        try {
          const s = getState(agent)
          if (!s.activated) return decision

          // 排除本插件注入的通知消息：既不触发用户重置，也不计入轮次
          const realMessages = messages.filter((m) => !isObedientNotice(m))

          if (realMessages.some((m) => m.source.kind === 'user')) {
            // 用户新消息：视为新一轮任务，重置任务级计数并检测白名单
            s.totalTurns = 1
            s.relaxed = false
            s.cancelled = false
            s.pureReasonCount = 0
            s.notifiedReasons.clear()
            s.pendingReasons.length = 0
            // 修复2：清空跨任务残留的检测状态，避免新任务首次调用被误判为重复
            s.repeatedCallKey = ''
            s.repeatedCallCount = 0
            s.lastReadPath = null
            s.repeatedReadCount = 0
            s.currentReasoning = ''
            s.sawToolCall = false
            s.sawTextOutput = false
            s.lastReasonWindow = null
            if (cfg.whitelistRelax && realMessages.some((m) => isWhitelistedUserText(textOfUserMessage(m)))) {
              s.relaxed = true
              log(cfg, 'whitelist triggered from user message: relax limits')
            }
            return decision
          }

          if (s.cancelled) return { kind: 'reject' }

          // warn / steer：把记账的干预意图作为消息送回模型（当一个 Reason 只送一次）
          if (cfg.interventionMode !== 'cancel') {
            const reason = takePendingReason(s)
            if (reason && decision.kind === 'enter') {
              const msg = makeInterventionMessage(cfg.interventionMode, reason)
              if (msg) {
                // 展开原决策保留 startsRequestSeries 等字段
                return { ...decision, messages: [...decision.messages, msg] }
              }
            }
          }

          // 轮次上限（仅计真实用户/助手轮次，不计本插件注入消息）
          if (!s.relaxed && s.totalTurns > cfg.maxTotalTurns) {
            if (cfg.interventionMode === 'cancel') {
              markIntervention(s, 'max-turns', cfg)
              return { kind: 'reject' }
            }
            if (markIntervention(s, 'max-turns', cfg) && decision.kind === 'enter') {
              takePendingReason(s) // 消费队列，避免残留
              const msg = makeInterventionMessage(cfg.interventionMode, 'max-turns')
              if (msg) return { ...decision, messages: [...decision.messages, msg] }
            }
          } else {
            s.totalTurns++
          }
        } catch (err) {
          log(cfg, `agent/pre-step handler error: ${String(err)}`)
        }
        return decision
      },
    )
    disposers.push(dStep as any)

    /* ---- 9.5 插件卸载 / 开关关闭时统一解绑 ------------------------------ */
    return () => {
      for (const d of disposers) {
        try { d() } catch { /* 解绑失败忽略 */ }
      }
      // 修复1：插件卸载时兜底解绑所有 per-agent effect
      for (const d of agentEffects.values()) {
        try { d() } catch { /* 解绑失败忽略 */ }
      }
      agentEffects.clear()
    }
  })
}

/* ========================================================================== */
/* 10. 干预记账：区分 steer / warn / cancel                                     */
/* ========================================================================== */

/**
 * 记录一次干预意图。三态差异：
 * - cancel：置 s.cancelled = true，由 agent/pre-step 返回 {kind:'reject'} 终止本轮；
 * - warn / steer：记入 s.pendingReason，由 post-execute 或 pre-step 追加消息注入。
 *
 * 去重：同一 Reason 全任务只处理一次（notifiedReasons 持久化），返回 true 表示
 * “本次是新原因”，调用方据此决定是否真正注入消息 —— 这是切断反馈回路的核心。
 */
function markIntervention(s: AgentState, reason: Reason, cfg: Config): boolean {
  if (s.relaxed && reason !== 'max-turns') return false
  if (s.notifiedReasons.has(reason)) return false
  s.notifiedReasons.add(reason)
  s.pendingReasons.push(reason)
  if (cfg.interventionMode === 'cancel') {
    s.cancelled = true
    log(cfg, `cancel armed: ${reason}`)
  } else {
    log(cfg, `${cfg.interventionMode} queued: ${reason}`)
  }
  return true
}

/**
 * 取出一个尚未注入的干预原因（FIFO：按加入顺序取第一个）。
 * 取走即从 pending 移除，但 notifiedReasons 仍保留，保证全任务只注入一次。
 */
function takePendingReason(s: AgentState): Reason | null {
  if (s.pendingReasons.length === 0) return null
  return s.pendingReasons.shift() as Reason
}
