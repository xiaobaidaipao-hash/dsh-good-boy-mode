/**
 * dsh-obedient-mode —— Client 半端（Web UI 面板）
 * =================================================
 * 目标：在插件详情页（plugins.bundle.config，按包名索引）贡献一块说明面板，
 * 告诉用户「小狗模式」只在选中同名 Agent 预设时生效，并可在此页下方的
 * 原生配置项里修改提示词 / 全局开关 / 预设开关 / 干预策略 / 解除过度设限开关。
 *
 * 设计约束（严格遵守 dsh-doc/references/ui-plugin.md + practices.md）：
 * - 只使用已验证的公开 Client API：
 *     window.__ModuleLoader__.load({ id, factory })
 *     require('react')
 *     ctx.slots.inject(key, callback) + ctx.slots.register({ name, key }, Component)
 *     ctx.locale.bind(ns)
 * - 不 require 任何 @deepseek-ai/dsh-client-ui-* 包，组件内联自绘，继承主题 token。
 * - 不做任何 DOM 越界写入，不追加到 document.body。
 * - 工厂内无副作用；订阅 / 样式等资源在 apply 内用 ctx.effect 注册并返回清理函数。
 * - 本面板是纯说明面板：真正的配置写入由宿主为该 bundle 自动生成的原生
 *   配置表单负责（Config schema 已声明全部字段），因此不需要自定义 RPC，
 *   避免依赖未公开接口、保持跨版本稳健。
 */

window.__ModuleLoader__.load({
  id: 'dsh-obedient-mode',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** 从 ctx.locale 取文案；词典未加载时回退到内置中英文，保证面板永不空白。 */
    function useT(ctx) {
      return React.useMemo(() => {
        try {
          const t = ctx.locale.bind('dsh-obedient-mode')
          const probe = t('panel.title')
          if (probe && probe !== 'panel.title') return t
        } catch (_) { /*  locale 服务缺失时回退 */ }
        const fallback = {
          'panel.title': '小狗模式',
          'panel.intro': '只在选中「小狗模式」Agent 预设时生效；未选中时完全不干预。',
          'panel.step1': '① 在新建会话的「Agent 预设」中选择「小狗模式」。',
          'panel.step2': '② 在本页下方的原生配置项中修改开关与提示词（无需重启）。',
          'panel.step3': '③ 建议搭配 ptc / minimal 预设风格，不推荐 standard。',
          'panel.configTitle': '可修改的配置项',
          'panel.cfg.enabled': '全局开关 enabled：关闭后插件完全不生效。',
          'panel.cfg.presetGate': '预设门控 presetGate：开启=仅小狗模式预设生效（推荐）。',
          'panel.cfg.promptEnabled': '提示词开关 promptEnabled：是否注入准则。',
          'panel.cfg.customSystemPrompt': '自定义提示词 customSystemPrompt：留空用内置精简版。',
          'panel.cfg.permissive': '解除过度设限 permissive：开启后要求模型不无谓设限、不用“我不能”搪塞（默认关闭；仅软提示）。',
          'panel.cfg.leanCode': '精简代码 leanCode：思考与代码都简洁高效、减少代码量、禁止过量防御编程（默认开启；只保留真实边界的必要处理）。',
          'panel.cfg.specFirst': '规格先行 specFirst：写代码前先产出精简可执行规格（文件/接口/验收），减少返工（默认关闭）。',
          'panel.cfg.mandatoryVerify': '强制验证 mandatoryVerify：交付前必须跑通构建/类型检查/测试，失败则自修（默认关闭）。',
          'panel.cfg.maxVerifyRetries': '验证重试上限 maxVerifyRetries：验证失败后自动修复的最大次数，超过则停下如实报告（默认 2）。',
          'panel.cfg.parallel': '并行编排 parallel：引导模型把独立子任务分派给 subagent 并发执行，自动按快慢选择串行/并行（默认关闭；软提示，不创建真实线程）。',
          'panel.cfg.maxParallel': '并发上限 maxParallel：建议的最大并行子任务数，写进提示词（默认 4）。',
          'panel.cfg.interventionMode': '干预模式 interventionMode：warn / steer / cancel（默认 steer）。',
          'panel.cfg.limits': '阈值：maxPureReasonCount / maxTotalTurns / repeatThreshold。',
          'panel.whitelist.title': '白名单关键词（用户主动要求时放宽限制）',
          'panel.whitelist.body': '仔细检查 / 全面验证 / 深度分析 / 复盘 / 严格审查 / deep analysis / double-check 等。',
          'panel.risk.title': '风险提示',
          'panel.risk.body': 'cancel 模式会直接终止本轮，谨慎开启；permissive 仅为提示词软约束，不绕过真实安全 / 权限边界。',
        }
        return (key) => fallback[key] || key
      }, [ctx])
    }

    /** 面板组件：纯展示，样式继承宿主主题 token。 */
    function ObedientPanel(props) {
      const ctx = props.ctx
      const t = useT(ctx)

      const card = {
        padding: '12px 14px',
        margin: '8px 0 4px',
        borderRadius: 10,
        border: '1px solid var(--dsw-alias-line, rgba(127,127,127,.25))',
        background: 'var(--dsw-alias-surface-container, transparent)',
        color: 'var(--dsw-alias-text, inherit)',
        fontSize: 13,
        lineHeight: 1.6,
      }
      const h3 = { margin: '0 0 6px', fontSize: 15, fontWeight: 600 }
      const h4 = { margin: '10px 0 4px', fontSize: 13, fontWeight: 600 }
      const p = { margin: '2px 0' }
      const code = {
        fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
        background: 'var(--dsw-alias-surface-container-high, rgba(127,127,127,.12))',
        padding: '0 4px', borderRadius: 4,
      }

      return h('section', { 'data-plugin': 'dsh-obedient-mode', style: card },
        h('h3', { style: h3 }, t('panel.title')),
        h('p', { style: p }, t('panel.intro')),
        h('p', { style: p }, t('panel.step1')),
        h('p', { style: p }, t('panel.step2')),
        h('p', { style: p }, t('panel.step3')),
        h('h4', { style: h4 }, t('panel.configTitle')),
        h('p', { style: p }, t('panel.cfg.enabled')),
        h('p', { style: p }, t('panel.cfg.presetGate')),
        h('p', { style: p }, t('panel.cfg.promptEnabled')),
        h('p', { style: p }, t('panel.cfg.customSystemPrompt')),
        h('p', { style: p }, t('panel.cfg.permissive')),
        h('p', { style: p }, t('panel.cfg.leanCode')),
        h('p', { style: p }, t('panel.cfg.specFirst')),
        h('p', { style: p }, t('panel.cfg.mandatoryVerify')),
        h('p', { style: p }, t('panel.cfg.maxVerifyRetries')),
        h('p', { style: p }, t('panel.cfg.parallel')),
        h('p', { style: p }, t('panel.cfg.maxParallel')),
        h('p', { style: p }, t('panel.cfg.interventionMode')),
        h('p', { style: p }, t('panel.cfg.limits')),
        h('h4', { style: h4 }, t('panel.whitelist.title')),
        h('p', { style: p }, t('panel.whitelist.body')),
        h('h4', { style: h4 }, t('panel.risk.title')),
        h('p', { style: p }, t('panel.risk.body')),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        // 把面板注册进插件详情页的 bundle 配置槽（key 必须是包名）。
        // ctx.slots.inject 的回调在槽主声明出现时才执行，槽消失时自动回收。
        const dispose = ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            { name: 'plugins.bundle.config', key: 'dsh-obedient-mode', order: 10 },
            (props) => h(ObedientPanel, { ...props, ctx }),
          ),
        )
        ctx.effect(() => () => {
          try { dispose && dispose() } catch (_) { /* 解绑失败忽略 */ }
        })
      },
    }
  },
})
