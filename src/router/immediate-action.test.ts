import { describe, it, expect } from 'vitest';
import { isImmediateAction, DIRECT_RETURN_CMDS, SESSION_MUTATING_ACTION_CMDS } from './index.js';

/**
 * Tests for isImmediateAction function (§9.19).
 *
 * This function determines which card actions bypass the serial queue
 * and execute immediately via enqueue({ immediate: true }).
 *
 * Immediate actions (return true):
 * - Control operations that don't spawn Claude（表驱动清单与生产
 *   IMMEDIATE_ACTION_CMDS 一一对应）
 * - help.* wildcard
 *
 * Non-immediate actions (return false):
 * - order.exec: WORK operation that calls forwardToClaude to spawn claude
 *   （message-handlers.ts 在 enqueue 边界拦截，不经本分发器，故不在此断言）
 * - Other regular user messages (non-cardAction)
 */

describe('isImmediateAction (§9.19)', () => {
  describe('control operations that should return true (immediate)', () => {
    // 24 个单行 it 收敛为表驱动（用例名即命令名，语义不变）。
    it.each([
      ['new-session', '§9.19: 只清 sessionId'],
      ['stop', '§9.19: 中止当前运行'],
      ['ls.file', '§9.19: 只发送文件'],
      ['ls.refresh', '列表刷新（只读）'],
      ['ls.browse', '目录浏览（只读）'],
      ['ls.switch', '目录切换（只写 sessionId）'],
      ['ls.page', '分页（control operation）'],
      ['ls.filter', '关键词筛选（只重渲染卡片，control operation）'],
      ['ws.remove', '§9.19: 只删除 workspace 别名'],
      ['resume.use', '§9.19: 只设置 sessionId'],
      ['resume.page', '分页（control operation）'],
      ['ws.use', '§9.6 cwd switch'],
      ['ws.page', 'pagination is a control operation'],
      ['ws.filter', '关键词筛选（只重渲染卡片，control operation）'],
      ['ws.sort', '排序切换（control operation）'],
      ['active.page', '分页操作，只更新卡片，不 spawn agent'],
      ['queue.cancel', '§9.6 queue management'],
      ['queue.immediate', '§9.6 queue management'],
      ['queue.diagnose', '§9.6 queue management'],
      ['queue.edit', '§9.6 queue management'],
      ['queue.input', '§9.6 queue management'],
      ['job.kill', '§9.19: 纯远程 job/kill 请求，不产生 agent 工作；排队会等当前 run 结束才杀任务'],
      [
        'stop.session',
        '§9.6: 恢复卡「终止」取消宿主轮次；排队会等当前 run 结束，队列满时甚至被拒收',
      ],
      ['order.delete', '§9.19: 只删除指令，不涉及 Claude 执行'],
      ['order.page', '分页（control operation）'],
      ['order.aliasEdit', '弹编辑卡（control operation）'],
      ['order.aliasInput', '提交别名（control operation）'],
      ['order.aliasRemove', '删除别名（control operation）'],
      ['order.textEdit', '弹编辑卡（control operation）'],
      ['order.textInput', '提交文本编辑（control operation）'],
      ['config.set', 'config 卡片操作（串行化见 config.save 注释）'],
      ['config.input', 'config 卡片操作'],
      ['config.save', 'config 保存'],
      [
        'approval.respond',
        '审批响应必须即时触达在途 run（串行会死锁，见 IMMEDIATE_ACTION_CMDS 注释）',
      ],
      ['approval.toggle', '权限切换（同审批死锁语义）'],
      ['approval.answer', 'AskUserQuestion 即时响应'],
      ['approval.answerSubmit', 'AskUserQuestion 多选提交'],
      ['approval.answerCustom', 'AskUserQuestion 自定义答案'],
      ['approval.answerNote', 'AskUserQuestion 补充说明'],
      ['approval.planFeedback', '计划审批修改意见即时保存'],
    ])('%s should return true', (cmd) => {
      expect(isImmediateAction(cmd)).toBe(true);
    });

    // help.* wildcard: help 按钮执行只读命令
    it.each(['help.status', 'help.ps', 'help.stop'])(
      '%s should return true (help.* wildcard)',
      (cmd) => {
        expect(isImmediateAction(cmd)).toBe(true);
      },
    );
  });

  describe('搜索/分页同类控制操作不进 DIRECT_RETURN_CMDS', () => {
    // DIRECT_RETURN = 只同步回 toast、不做任何卡片更新。filter/page 都要原地刷卡片，
    // 进错清单会变成「点了搜索框卡片没反应」且无编译错误，只能靠本守卫拦。
    it.each(['ws.filter', 'ls.filter', 'ws.page', 'ls.page'])(
      '%s must not be in DIRECT_RETURN_CMDS',
      (cmd) => {
        expect(DIRECT_RETURN_CMDS.has(cmd)).toBe(false);
      },
    );
  });

  describe('work operations that should return false (enqueue)', () => {
    // Unknown commands should return false (will be enqueued normally)
    it('unknown command should return false', () => {
      expect(isImmediateAction('bogus')).toBe(false);
    });

    it('empty string should return false', () => {
      expect(isImmediateAction('')).toBe(false);
    });
  });
});

/**
 * SESSION_MUTATING_ACTION_CMDS 单源（定序修复）。
 *
 * 这些卡片动作会改写 sessionStore 的 sessionId / cwd / defaultAgent，控制层
 * （message-handlers.ts）执行它们之前必须先 flush 入站装配窗口，否则 700ms 窗口内先到的
 * 文本消息会漂移到动作之后的新状态。每个成员都必须绕过装配器（immediate 或
 * direct-return），否则它根本不在「卡片动作」路径上，列进来是死代码。
 */
describe('SESSION_MUTATING_ACTION_CMDS（会话/cwd/agent 变更卡片动作）', () => {
  it('覆盖全部会话/cwd/agent 变更卡片动作', () => {
    expect([...SESSION_MUTATING_ACTION_CMDS].sort()).toEqual([
      'config.save',
      'ls.switch',
      'new-session',
      'resume.use',
      'ws.use',
    ]);
  });

  it('每个成员都绕过装配器（immediate 或 direct-return）', () => {
    for (const cmd of SESSION_MUTATING_ACTION_CMDS) {
      expect(isImmediateAction(cmd) || DIRECT_RETURN_CMDS.has(cmd)).toBe(true);
    }
  });
});
