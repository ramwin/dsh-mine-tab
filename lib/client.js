// dsh-mine-tab — browser half.
//
// Adds a "Mine" ("我的") tab to the Conversation view tab row, to the right of
// Chat and Trajectory. The view lists only what the user sent or chose in this
// session — direct user messages, ask_user_question answers, approval
// decisions, slash commands, and action-card decisions — in chronological
// order. AI output is never shown, so a long session stays easy to recall.
//
// The data comes from the Session event window through the standard
// Conversation Definition / view-target machinery:
//   - Definitions match the few durable user-action event types and build
//     normalized "mine item" nodes for the `mine` target.
//   - MineSnapshotBuilder sorts those nodes by their anchor sequence and
//     publishes an immutable item list the view renders.
//   - A `mineTab` Session source (useMineTab hook) exposes the target snapshot
//     to the view component; the first subscription activates the target.
//
// No client-to-host RPC is needed: everything is derived from the loaded log.

window.__ModuleLoader__.load({
  id: 'dsh-mine-tab',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;

    const NS = 'dsh-mine-tab';
    const TARGET = 'mine';
    const VIEW_ID = 'mine';
    const VIEW_ORDER = 20;
    const HOOK_NAME = 'mineTab';
    const CSS_ID = 'dsh-mine-tab/client.css';
    /** Mine items loaded automatically when the tab opens (or until history runs out). */
    const AUTO_LOAD_ITEMS = 20;
    /** Bounded work when jumping to a message that is not loaded yet. */
    const JUMP_MAX_PAGES = 12;
    const JUMP_TIMEOUT_MS = 5000;
    const JUMP_INITIAL_WAIT_MS = 300;
    const JUMP_PAGE_WAIT_MS = 350;
    const JUMP_POLL_MS = 40;
    const JUMP_HIGHLIGHT_MS = 1500;
    const JUMP_SCROLL_MARGIN = 16;
    const JUMP_HIGHLIGHT_CLASS = 'dsh-mine-jump-highlight';
    /** Chat node DOM contract (DSH 0.3.0-rc.4): scrollport and node-keyed rows. */
    const CHAT_SCROLL_SELECTOR = '[data-conversation-scroll]';
    const CHAT_NODE_ATTRIBUTE = 'data-chat-node-key';
    const CONVERSATION_SESSION_SELECTOR = '[data-conversation-session]';
    const CONVERSATION_TABS_SELECTOR = '[data-conversation-tabs] [role="tab"]';

    /** Per-session reading position remembered while switching tabs. */
    const scrollMemory = new Map();
    /** Per-session inline jump hint; survives MineView unmounting while Chat is shown. */
    const jumpHints = new Map();
    const jumpHintListeners = new Set();
    const PHASE_KEYS = new Set([
      'dismissed', 'kept', 'enabled', 'already-enabled', 'installed', 'creating',
      'installing', 'interrupted', 'cancelled', 'failed', 'unconfirmed', 'removed',
      'done', 'replaced',
    ]);

    const ZH = {
      'view.mine': '我的',
      summary: '已载入 {count} 条 · 只显示我的输入与选择',
      loadEarlier: '加载更早的记录',
      loadingOlder: '正在加载',
      retryOlder: '重新加载',
      loadingHistory: '载入历史…',
      loadError: '历史加载失败：{message}（{code}）',
      'empty.title': '暂无你的输入与选择',
      'empty.hint': '这里只显示你在本会话发送的消息、问答选择、审批决定、命令和动作卡片选择，不显示 AI 输出。',
      'badge.user': '我',
      'badge.choice': '选择',
      'badge.approval': '审批',
      'badge.command': '命令',
      'badge.card': '卡片',
      'answer.skipped': '已跳过',
      'answer.customLine': '其他：{text}',
      'approval.allowedTool': '已允许：{tool}',
      'approval.rejectedTool': '已拒绝：{tool}',
      'approval.allowed': '已允许',
      'approval.rejected': '已拒绝',
      'approval.reason': '原因：{reason}',
      'card.details': '字段：{text}',
      'card.phase.dismissed': '已关闭',
      'card.phase.kept': '已保留',
      'card.phase.enabled': '已启用',
      'card.phase.already-enabled': '已启用',
      'card.phase.installed': '已安装',
      'card.phase.creating': '创建中',
      'card.phase.installing': '安装中',
      'card.phase.interrupted': '已中断',
      'card.phase.cancelled': '已取消',
      'card.phase.failed': '失败',
      'card.phase.unconfirmed': '未确认',
      'card.phase.removed': '已移除',
      'card.phase.done': '已完成',
      'card.phase.replaced': '已替换',
      'card.phase.recorded': '已记录决定',
      'attach.images': '图片 ×{count}',
      'attach.files': '文件：{names}',
      expand: '展开全部',
      collapse: '收起',
      'jump.action': '在对话中定位这条消息',
      'jump.missing': '没有在对话中找到对应消息，它可能还没有载入。',
    };

    const EN = {
      'view.mine': 'Mine',
      summary: '{count} loaded · only your inputs and choices',
      loadEarlier: 'Load earlier',
      loadingOlder: 'Loading earlier',
      retryOlder: 'Retry loading',
      loadingHistory: 'Loading history…',
      loadError: 'Failed to load history: {message} ({code})',
      'empty.title': 'No inputs or choices yet',
      'empty.hint': 'Only what you sent or chose in this session appears here — messages, question answers, approvals, commands, and action-card choices. AI output is omitted.',
      'badge.user': 'Me',
      'badge.choice': 'Choice',
      'badge.approval': 'Approval',
      'badge.command': 'Command',
      'badge.card': 'Card',
      'answer.skipped': 'Skipped',
      'answer.customLine': 'Other: {text}',
      'approval.allowedTool': 'Allowed: {tool}',
      'approval.rejectedTool': 'Rejected: {tool}',
      'approval.allowed': 'Allowed',
      'approval.rejected': 'Rejected',
      'approval.reason': 'Reason: {reason}',
      'card.details': 'Fields: {text}',
      'card.phase.dismissed': 'Dismissed',
      'card.phase.kept': 'Kept',
      'card.phase.enabled': 'Enabled',
      'card.phase.already-enabled': 'Already enabled',
      'card.phase.installed': 'Installed',
      'card.phase.creating': 'Creating',
      'card.phase.installing': 'Installing',
      'card.phase.interrupted': 'Interrupted',
      'card.phase.cancelled': 'Cancelled',
      'card.phase.failed': 'Failed',
      'card.phase.unconfirmed': 'Unconfirmed',
      'card.phase.removed': 'Removed',
      'card.phase.done': 'Done',
      'card.phase.replaced': 'Replaced',
      'card.phase.recorded': 'Decision recorded',
      'attach.images': 'Image ×{count}',
      'attach.files': 'Files: {names}',
      expand: 'Show all',
      collapse: 'Collapse',
      'jump.action': 'Locate this message in chat',
      'jump.missing': 'Could not find that message in chat; it may not be loaded yet.',
    };

    const CSS = [
      '.dsh-mine-root{box-sizing:border-box;width:100%;padding:16px calc(var(--dsh-composer-side-clearance, 16px) + 16px) 48px;color:var(--dsw-alias-label-primary)}',
      '.dsh-mine-root:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.dsh-mine-column{box-sizing:border-box;width:100%;max-width:var(--dsh-chat-content-width, 860px);margin:0 auto}',
      '.dsh-mine-top{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:0 0 4px}',
      '.dsh-mine-summary{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.dsh-mine-load-btn{appearance:none;display:inline-flex;align-items:center;min-height:32px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;padding:4px 12px;cursor:pointer}',
      '.dsh-mine-load-btn:disabled{opacity:.6;cursor:default}',
      '@media (hover:hover){.dsh-mine-load-btn:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}',
      '.dsh-mine-load-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.dsh-mine-list{display:flex;flex-direction:column;margin:0;padding:0;list-style:none}',
      '.dsh-mine-item{padding:14px 0;border-bottom:.5px solid var(--dsw-alias-border-l3)}',
      '.dsh-mine-item:last-child{border-bottom:none}',
      '.dsh-mine-item.is-locatable{cursor:pointer;padding-left:8px;padding-right:8px;margin-left:-8px;margin-right:-8px;border-radius:var(--dsw-radius-md)}',
      '@media (hover:hover){.dsh-mine-item.is-locatable:hover{background:var(--dsw-alias-interactive-bg-hover)}}',
      '.dsh-mine-item.is-locatable:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.dsh-mine-jump-hint{margin:8px 0 0;padding:6px 10px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      '.dsh-mine-jump-highlight{border-radius:var(--dsw-radius-md);animation:dsh-mine-jump-flash 1.5s ease-out}',
      '@keyframes dsh-mine-jump-flash{0%{background-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 20%,transparent);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary) 26%,transparent)}100%{background-color:transparent;box-shadow:0 0 0 2px transparent}}',
      '@media (prefers-reduced-motion:reduce){.dsh-mine-jump-highlight{animation:none;background-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 16%,transparent);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary) 20%,transparent)}}',
      '.dsh-mine-item-head{display:flex;align-items:center;gap:8px;min-height:18px;margin-bottom:6px}',
      '.dsh-mine-badge{display:inline-flex;align-items:center;flex:none;padding:1px 7px;border-radius:5px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:600;line-height:16px}',
      '.dsh-mine-badge[data-tone="accent"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent);color:var(--dsw-alias-state-business-primary)}',
      '.dsh-mine-time{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-caption);font-variant-numeric:tabular-nums}',
      '.dsh-mine-text{font-size:var(--dsh-content-font-size, 14px);line-height:calc(24px + var(--dsh-content-font-delta, 0px));color:var(--dsw-alias-label-primary);white-space:pre-wrap;overflow-wrap:anywhere}',
      '.dsh-mine-text.is-clamped{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:7;line-clamp:7;overflow:hidden}',
      '.dsh-mine-toggle{appearance:none;display:inline-flex;align-items:center;min-height:32px;border:0;background:transparent;padding:4px 4px;margin:0 0 0 -4px;color:var(--dsw-alias-state-business-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}',
      '@media (hover:hover){.dsh-mine-toggle:hover{text-decoration:underline}}',
      '.dsh-mine-toggle:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:0;border-radius:3px}',
      '.dsh-mine-attach{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}',
      '.dsh-mine-chip{display:inline-flex;align-items:center;max-width:100%;padding:1px 7px;border-radius:5px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:17px;overflow-wrap:anywhere}',
      '.dsh-mine-pair+.dsh-mine-pair{margin-top:10px}',
      '.dsh-mine-question{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px;margin-bottom:6px;font-size:var(--dsh-content-font-size-secondary, 13px);line-height:calc(20px + var(--dsh-content-font-delta-secondary, 0px));color:var(--dsw-alias-label-secondary)}',
      '.dsh-mine-qhead{flex:none;padding:1px 6px;border-radius:4px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary);font-size:11px;font-weight:600;line-height:16px}',
      '.dsh-mine-qtext{min-width:0;overflow-wrap:anywhere}',
      '.dsh-mine-answers{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
      '.dsh-mine-choice{display:inline-flex;align-items:center;max-width:100%;padding:2px 8px;border-radius:6px;background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,transparent);color:var(--dsw-alias-state-business-primary);font-size:var(--dsh-content-font-size-secondary, 13px);line-height:calc(20px + var(--dsh-content-font-delta-secondary, 0px));overflow-wrap:anywhere}',
      '.dsh-mine-custom{margin-top:5px;font-size:var(--dsh-content-font-size-secondary, 13px);line-height:calc(20px + var(--dsh-content-font-delta-secondary, 0px));color:var(--dsw-alias-label-primary);white-space:pre-wrap;overflow-wrap:anywhere}',
      '.dsh-mine-skipped{font-size:var(--dsh-content-font-size-secondary, 13px);line-height:calc(20px + var(--dsh-content-font-delta-secondary, 0px));color:var(--dsw-alias-label-tertiary)}',
      '.dsh-mine-outcome{font-size:var(--dsh-content-font-size, 14px);line-height:calc(24px + var(--dsh-content-font-delta, 0px));overflow-wrap:anywhere}',
      '.dsh-mine-outcome[data-outcome="allowed-once"]{color:var(--dsw-alias-state-success-primary)}',
      '.dsh-mine-outcome[data-outcome="rejected"]{color:var(--dsw-alias-state-error-primary)}',
      '.dsh-mine-sub{margin-top:4px;font-size:var(--dsh-content-font-size-secondary, 13px);line-height:calc(18px + var(--dsh-content-font-delta-secondary, 0px));color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}',
      '.dsh-mine-command{display:inline-block;box-sizing:border-box;max-width:100%;padding:4px 8px;border-radius:6px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:var(--dsh-content-font-size-secondary, 13px);line-height:calc(20px + var(--dsh-content-font-delta-secondary, 0px));white-space:pre-wrap;overflow-wrap:anywhere}',
      '.dsh-mine-status{padding:48px 0 24px;text-align:center;font-size:var(--dsh-content-font-size-secondary, 13px);line-height:calc(20px + var(--dsh-content-font-delta-secondary, 0px));color:var(--dsw-alias-label-tertiary)}',
      '.dsh-mine-status.is-error{color:var(--dsw-alias-state-error-primary)}',
      '.dsh-mine-empty{padding:48px 0 24px;text-align:center}',
      '.dsh-mine-empty-title{margin:0 0 6px;font-size:var(--dsh-content-font-size-secondary, 13px);line-height:calc(20px + var(--dsh-content-font-delta-secondary, 0px));color:var(--dsw-alias-label-secondary)}',
      '.dsh-mine-empty-hint{margin:0;font-size:12px;line-height:19px;color:var(--dsw-alias-label-tertiary)}',
    ].join('\n');

    // ---------------------------------------------------------------------
    // Pure parsing helpers
    // ---------------------------------------------------------------------

    /** Whether a value is a non-null, non-array object. */
    function isRecord(value) {
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    }

    /** Parse JSON text without throwing. */
    function parseJson(text) {
      if (typeof text !== 'string') return null;
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    }

    /** Read the first text block from a content array. */
    function firstText(content) {
      if (!Array.isArray(content)) return '';
      for (const block of content) {
        if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') return block.text;
      }
      return '';
    }

    /** Join every text block from a content array. */
    function joinText(content) {
      if (!Array.isArray(content)) return '';
      const parts = [];
      for (const block of content) {
        if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
      }
      return parts.join('\n').trim();
    }

    /** Extract display fields from a user message content array. */
    function extractUserContent(content) {
      const text = joinText(content);
      const imageNames = [];
      let imageCount = 0;
      const files = [];
      if (Array.isArray(content)) {
        for (const block of content) {
          if (!isRecord(block)) continue;
          if (block.type === 'image') {
            imageCount += 1;
            if (isRecord(block.attachment) && typeof block.attachment.name === 'string' && block.attachment.name !== '') {
              imageNames.push(block.attachment.name);
            }
          } else if (block.type === 'file') {
            const attachment = isRecord(block.attachment) ? block.attachment : undefined;
            const name = attachment !== undefined && typeof attachment.name === 'string' && attachment.name !== ''
              ? attachment.name
              : 'file';
            files.push(name);
          }
        }
      }
      return { text, imageCount, imageNames, files };
    }

    /** Normalize a question list from ask_user_question arguments or a reply payload. */
    function parseQuestions(raw) {
      const value = typeof raw === 'string' ? parseJson(raw) : raw;
      if (!isRecord(value) || !Array.isArray(value.questions)) return [];
      const questions = [];
      const seen = new Set();
      for (const item of value.questions) {
        if (!isRecord(item) || typeof item.id !== 'string' || seen.has(item.id)) continue;
        seen.add(item.id);
        questions.push({
          id: item.id,
          question: typeof item.question === 'string' ? item.question : '',
          header: typeof item.header === 'string' && item.header !== '' ? item.header : undefined,
        });
      }
      return questions;
    }

    /** Normalize an answers array from a parsed answer payload. */
    function parseAnswersValue(value) {
      if (!isRecord(value) || !Array.isArray(value.answers) || value.answers.length === 0) return null;
      const answers = [];
      for (const item of value.answers) {
        if (!isRecord(item) || typeof item.id !== 'string') continue;
        if (!Array.isArray(item.selected) || !item.selected.every(entry => typeof entry === 'string')) continue;
        const answer = { id: item.id, selected: item.selected.slice() };
        if (typeof item.custom === 'string' && item.custom !== '') answer.custom = item.custom;
        answers.push(answer);
      }
      return answers.length === 0 ? null : answers;
    }

    /** Parse a late user-question-reply message payload. */
    function parseReplyMessage(event) {
      if (!isRecord(event.data)) return null;
      const value = parseJson(firstText(event.data.content));
      if (!isRecord(value)) return null;
      const answers = parseAnswersValue(value);
      if (answers === null) return null;
      return { questions: parseQuestions(value), answers };
    }

    /** Parse the answer payload of a native tool result or a PTC sub-dispatch. */
    function parseQuestionResultEvent(event) {
      if (!isRecord(event.data)) return null;
      if (event.type === 'tool/result') {
        const message = event.data.message;
        if (!isRecord(message) || message.isError === true) return null;
        let callId;
        if (typeof message.toolCallId === 'string') callId = message.toolCallId;
        else if (isRecord(message.source) && typeof message.source.callId === 'string') callId = message.source.callId;
        if (typeof callId !== 'string') return null;
        const text = firstText(message.content);
        // Most tool results are not JSON; skip parsing them outright.
        if (!text.includes('"answers"')) return null;
        const answers = parseAnswersValue(parseJson(text));
        if (answers === null) return null;
        return { callId, answers };
      }
      if (event.type === 'tool/ptc-dispatch') {
        if (event.data.isError === true || typeof event.data.subCallId !== 'string') return null;
        const text = firstText(event.data.content);
        if (!text.includes('"answers"')) return null;
        const answers = parseAnswersValue(parseJson(text));
        if (answers === null) return null;
        return { callId: event.data.subCallId, answers };
      }
      return null;
    }

    /** Build the normalized pair list for one answered question batch. */
    function buildPairs(questions, answers) {
      const byId = new Map(answers.map(answer => [answer.id, answer]));
      const used = new Set();
      const pairs = [];
      const addPair = (question, answer) => {
        if (answer !== undefined) used.add(answer.id);
        const selected = answer === undefined ? [] : answer.selected.slice();
        const custom = answer !== undefined && typeof answer.custom === 'string' && answer.custom.trim() !== ''
          ? answer.custom
          : undefined;
        pairs.push({
          id: question.id,
          question: question.question,
          header: question.header,
          selected,
          custom,
        });
      };
      for (const question of questions) addPair(question, byId.get(question.id));
      for (const answer of answers) {
        if (!used.has(answer.id)) addPair({ id: answer.id, question: '', header: undefined }, answer);
      }
      return pairs;
    }

    /**
     * Normalized question item data, or null while unanswered or without the
     * questions themselves. Requiring the questions keeps an unrelated tool
     * result that merely looks like `{ answers: [...] }` from becoming a choice.
     */
    function questionData(state) {
      if (state.answers === null || state.questions.length === 0) return null;
      return {
        kind: 'question',
        seq: state.answeredSeq,
        time: state.answeredTime,
        callId: state.callId,
        pairs: buildPairs(state.questions, state.answers),
      };
    }

    /** Normalized approval item data, or null when no user decision was recorded. */
    function approvalData(state) {
      if (state.outcome !== 'allowed-once' && state.outcome !== 'rejected') return null;
      return {
        kind: 'approval',
        seq: state.decidedSeq,
        time: state.decidedTime,
        toolName: state.toolName,
        reason: state.reason,
        outcome: state.outcome,
      };
    }

    /** Chat node key for a question lifecycle event, or null when unknown. */
    function questionChatKey(event) {
      if (!isRecord(event) || !isRecord(event.data)) return null;
      if (event.type === 'user/message') {
        const id = event.data.id;
        if (typeof id !== 'string' && typeof id !== 'number') return null;
        return conversationContextKey('input-message', String(id));
      }
      if (event.type === 'tool/call') {
        return typeof event.data.callId === 'string' && event.data.callId !== ''
          ? conversationContextKey('tool-call', event.data.callId)
          : null;
      }
      if (event.type === 'tool/result') {
        const parsed = parseQuestionResultEvent(event);
        return parsed === null ? null : conversationContextKey('tool-call', parsed.callId);
      }
      if (event.type === 'tool/ptc-dispatch-start' || event.type === 'tool/ptc-dispatch') {
        const rootCallId = event.data.rootCallId;
        return typeof rootCallId === 'string' && rootCallId !== ''
          ? conversationContextKey('tool-call', rootCallId)
          : null;
      }
      return null;
    }

    // ---------------------------------------------------------------------
    // Conversation Definitions (one per user-action family)
    // ---------------------------------------------------------------------

    /** Direct human prompts: user/message events whose source is the user. */
    const userDefinition = {
      kind: 'mine-tab/user',
      target: TARGET,
      match: {
        'user/message': (event) => {
          if (event.surfaceOp !== 'append') return null;
          const data = event.data;
          if (!isRecord(data) || !isRecord(data.source) || data.source.kind !== 'user') return null;
          if (typeof data.id !== 'string' && typeof data.id !== 'number') return null;
          return { id: String(data.id), role: 'start' };
        },
      },
      start: (context, match) => {
        const event = match.event;
        const content = extractUserContent(event.data.content);
        const data = content.text === '' && content.imageCount === 0 && content.files.length === 0
          ? null
          : {
            kind: 'user',
            seq: event.seq,
            time: event.time,
            text: content.text,
            imageCount: content.imageCount,
            imageNames: content.imageNames,
            files: content.files,
          };
        return { seq: event.seq, data };
      },
      update: context => context.state,
      buildViewNode: (context) => {
        const state = context.state;
        if (!state || state.data === null) return null;
        return {
          key: context.key,
          kind: 'mine-item',
          id: context.id,
          target: TARGET,
          anchorSeq: state.seq,
          data: state.data,
        };
      },
    };

    /** ask_user_question answers, including PTC sub-calls and late replies. */
    const questionDefinition = {
      kind: 'mine-tab/question',
      target: TARGET,
      match: {
        'tool/call': (event) => {
          const data = event.data;
          if (!isRecord(data) || data.name !== 'ask_user_question' || typeof data.callId !== 'string') return null;
          return { id: data.callId, role: 'start' };
        },
        'tool/ptc-dispatch-start': (event) => {
          const data = event.data;
          if (!isRecord(data) || data.name !== 'ask_user_question' || typeof data.subCallId !== 'string') return null;
          return { id: data.subCallId, role: 'start' };
        },
        'tool/ptc-dispatch': (event) => {
          const data = event.data;
          if (!isRecord(data) || data.name !== 'ask_user_question' || typeof data.subCallId !== 'string') return null;
          if (parseQuestionResultEvent(event) === null) return null;
          return { id: data.subCallId, role: 'start' };
        },
        'tool/result': (event) => {
          if (event.surfaceOp !== 'append') return null;
          const parsed = parseQuestionResultEvent(event);
          if (parsed === null) return null;
          return { id: parsed.callId, role: 'start' };
        },
        'user/message': (event) => {
          if (event.surfaceOp !== 'append') return null;
          const data = event.data;
          if (!isRecord(data) || !isRecord(data.source)) return null;
          if (data.source.kind !== 'user-question-reply' || typeof data.source.callId !== 'string') return null;
          if (parseReplyMessage(event) === null) return null;
          return { id: data.source.callId, role: 'start' };
        },
      },
      start: (context, match) => {
        const event = match.event;
        const base = {
          callId: context.id,
          questions: [],
          answers: null,
          answeredSeq: null,
          answeredTime: null,
          chatKey: questionChatKey(event),
          data: null,
        };
        if (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') {
          base.questions = parseQuestions(event.data.arguments);
          return base;
        }
        if (event.type === 'tool/result' || event.type === 'tool/ptc-dispatch') {
          const parsed = parseQuestionResultEvent(event);
          if (parsed === null) return base;
          base.answers = parsed.answers;
          base.answeredSeq = event.seq;
          base.answeredTime = event.time;
          base.data = questionData(base);
          return base;
        }
        if (event.type === 'user/message') {
          const parsed = parseReplyMessage(event);
          if (parsed === null) return base;
          base.questions = parsed.questions;
          base.answers = parsed.answers;
          base.answeredSeq = event.seq;
          base.answeredTime = event.time;
          base.data = questionData(base);
          return base;
        }
        return base;
      },
      update: (context, match) => {
        const previous = context.state;
        if (previous === undefined) return previous;
        const event = match.event;
        if (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') {
          if (previous.questions.length > 0) return previous;
          const questions = parseQuestions(event.data.arguments);
          if (questions.length === 0) return previous;
          const next = { ...previous, questions, chatKey: previous.chatKey ?? questionChatKey(event) };
          next.data = questionData(next);
          return next;
        }
        if (event.type === 'tool/result' || event.type === 'tool/ptc-dispatch') {
          if (previous.answers !== null) return previous;
          const parsed = parseQuestionResultEvent(event);
          if (parsed === null) return previous;
          const next = {
            ...previous,
            answers: parsed.answers,
            answeredSeq: event.seq,
            answeredTime: event.time,
            chatKey: previous.chatKey ?? questionChatKey(event),
          };
          next.data = questionData(next);
          return next;
        }
        if (event.type === 'user/message') {
          const parsed = parseReplyMessage(event);
          if (parsed === null) return previous;
          const next = {
            ...previous,
            questions: previous.questions.length > 0 ? previous.questions : parsed.questions,
            answers: parsed.answers,
            answeredSeq: event.seq,
            answeredTime: event.time,
            chatKey: questionChatKey(event) ?? previous.chatKey,
          };
          next.data = questionData(next);
          return next;
        }
        return previous;
      },
      buildViewNode: (context) => {
        const state = context.state;
        if (!state || state.data === null) return null;
        const node = {
          key: context.key,
          kind: 'mine-item',
          id: context.id,
          target: TARGET,
          anchorSeq: state.answeredSeq,
          data: state.data,
        };
        if (typeof state.chatKey === 'string' && state.chatKey !== '') node.chatKey = state.chatKey;
        return node;
      },
    };

    /** Approval ask/decision audit events: only allowed-once and rejected are user choices. */
    const approvalDefinition = {
      kind: 'mine-tab/approval',
      target: TARGET,
      match: {
        'approval/asked': (event) => {
          const data = event.data;
          if (!isRecord(data) || typeof data.id !== 'string') return null;
          return { id: data.id, role: 'start' };
        },
        'approval/decided': (event) => {
          const data = event.data;
          if (!isRecord(data) || typeof data.id !== 'string') return null;
          return { id: data.id, role: 'start' };
        },
      },
      start: (context, match) => {
        const event = match.event;
        const base = {
          toolName: null,
          reason: null,
          outcome: null,
          decidedSeq: null,
          decidedTime: null,
          data: null,
        };
        if (event.type === 'approval/asked') {
          base.toolName = typeof event.data.toolName === 'string' ? event.data.toolName : null;
          base.reason = typeof event.data.reason === 'string' && event.data.reason !== '' ? event.data.reason : null;
        } else if (event.type === 'approval/decided') {
          base.outcome = typeof event.data.outcome === 'string' ? event.data.outcome : null;
          base.decidedSeq = event.seq;
          base.decidedTime = event.time;
          base.data = approvalData(base);
        }
        return base;
      },
      update: (context, match) => {
        const previous = context.state;
        if (previous === undefined) return previous;
        const event = match.event;
        if (event.type === 'approval/asked') {
          const toolName = typeof event.data.toolName === 'string' ? event.data.toolName : previous.toolName;
          const reason = typeof event.data.reason === 'string' && event.data.reason !== '' ? event.data.reason : previous.reason;
          if (toolName === previous.toolName && reason === previous.reason) return previous;
          const next = { ...previous, toolName, reason };
          next.data = approvalData(next);
          return next;
        }
        if (event.type === 'approval/decided') {
          if (previous.outcome !== null) return previous;
          const next = {
            ...previous,
            outcome: typeof event.data.outcome === 'string' ? event.data.outcome : null,
            decidedSeq: event.seq,
            decidedTime: event.time,
          };
          next.data = approvalData(next);
          return next;
        }
        return previous;
      },
      buildViewNode: (context) => {
        const state = context.state;
        if (!state || state.data === null) return null;
        return {
          key: context.key,
          kind: 'mine-item',
          id: context.id,
          target: TARGET,
          anchorSeq: state.decidedSeq,
          data: state.data,
        };
      },
    };

    /** Slash commands the user ran (the command line is the user's input). */
    const commandDefinition = {
      kind: 'mine-tab/command',
      target: TARGET,
      match: {
        'command/run': (event) => {
          const data = event.data;
          if (!isRecord(data) || typeof data.commandId !== 'string' || typeof data.name !== 'string') return null;
          return { id: data.commandId, role: 'start' };
        },
      },
      start: (context, match) => {
        const event = match.event;
        return {
          seq: event.seq,
          data: {
            kind: 'command',
            seq: event.seq,
            time: event.time,
            name: event.data.name,
            args: typeof event.data.args === 'string' && event.data.args !== '' ? event.data.args : undefined,
          },
        };
      },
      update: context => context.state,
      buildViewNode: (context) => {
        const state = context.state;
        if (!state) return null;
        return {
          key: context.key,
          kind: 'mine-item',
          id: context.id,
          target: TARGET,
          anchorSeq: state.seq,
          data: state.data,
        };
      },
    };

    /** Action-card decisions recorded as ignorable plugin records. */
    const cardDefinition = {
      kind: 'mine-tab/card',
      target: TARGET,
      match: {
        'plugin:action-cards/decision': (event) => {
          if (event.ignorable !== true) return null;
          const data = event.data;
          if (!isRecord(data) || typeof data.callId !== 'string' || typeof data.action !== 'string') return null;
          if (typeof data.phase !== 'string' || data.phase === '') return null;
          return { id: data.callId, role: 'start' };
        },
      },
      start: (context, match) => {
        const event = match.event;
        const data = event.data;
        return {
          seq: event.seq,
          data: {
            kind: 'card',
            seq: event.seq,
            time: event.time,
            callId: data.callId,
            action: data.action,
            phase: data.phase,
            fields: isRecord(data.data) ? data.data : undefined,
          },
        };
      },
      update: context => context.state,
      buildViewNode: (context) => {
        const state = context.state;
        if (!state) return null;
        return {
          key: context.key,
          kind: 'mine-item',
          id: context.id,
          target: TARGET,
          anchorSeq: state.seq,
          data: state.data,
        };
      },
    };

    // ---------------------------------------------------------------------
    // View target snapshot builder
    // ---------------------------------------------------------------------

    const EMPTY_MINE_SNAPSHOT = Object.freeze({ items: Object.freeze([]) });

    /**
     * Whether the view should pull one more older history page to reach the
     * default item count. While loading, or after a failed load, wait instead
     * of piling requests on top of the host's state machine.
     */
    function shouldAutoLoadOlder(state) {
      if (!(state.itemCount < AUTO_LOAD_ITEMS)) return false;
      if (state.hasMore !== true) return false;
      if (state.openState === 'cold' || state.openState === 'loading' || state.openState === 'error') return false;
      if (state.snapshotReady !== true) return false;
      if (state.olderBusy === true) return false;
      if (state.historyLoadStatus === 'error') return false;
      return true;
    }

    // ---------------------------------------------------------------------
    // Jump-to-chat pure helpers
    // ---------------------------------------------------------------------

    /** Same key format the Conversation assembler gives a Definition context. */
    function conversationContextKey(kind, id) {
      return `${String(kind).length}:${kind}${id}`;
    }

    /** Recover the Definition-local business id from a context key. */
    function definitionLocalId(key, kind) {
      if (typeof key !== 'string') return null;
      const prefix = conversationContextKey(kind, '');
      if (!key.startsWith(prefix)) return null;
      const id = key.slice(prefix.length);
      return id === '' ? null : id;
    }

    /** Mine Definition kinds mapped to the Chat Definition kind that owns the same entity. */
    const CHAT_NODE_KIND = {
      'mine-tab/user': 'input-message',
      'mine-tab/question': 'tool-call',
      'mine-tab/command': 'command',
    };

    /**
     * Chat node key for one Mine item, or null when the item has no Chat row.
     * Question items carry an explicit `chatKey` (late reply vs. tool call; PTC
     * sub-calls anchor at their root tool call). User and command items derive
     * it from their own context key, since both Definitions use the same id.
     */
    function resolveChatNodeKey(item) {
      if (!isRecord(item)) return null;
      if (typeof item.chatKey === 'string' && item.chatKey !== '') return item.chatKey;
      let mineKind = null;
      if (item.kind === 'user') mineKind = 'mine-tab/user';
      else if (item.kind === 'question') mineKind = 'mine-tab/question';
      else if (item.kind === 'command') mineKind = 'mine-tab/command';
      if (mineKind === null) return null;
      const id = definitionLocalId(item.key, mineKind);
      const chatKind = CHAT_NODE_KIND[mineKind];
      if (id === null || chatKind === undefined) return null;
      return conversationContextKey(chatKind, id);
    }

    /** Escape one value for a double-quoted CSS attribute selector. */
    function escapeCssAttributeValue(value) {
      return String(value).replace(/[\0-\x1f\x7f"\\]/g, (char) => {
        if (char === '\n') return '\\a ';
        if (char === '\r') return '\\d ';
        if (char === '\f') return '\\c ';
        if (char === '\\') return '\\\\';
        if (char === '"') return '\\"';
        return `\\${char.codePointAt(0).toString(16)} `;
      });
    }

    /** Attribute selector for one Chat node key, or null for an invalid key. */
    function chatNodeSelector(key) {
      if (typeof key !== 'string' || key === '') return null;
      return `[${CHAT_NODE_ATTRIBUTE}="${escapeCssAttributeValue(key)}"]`;
    }

    /** Whether a bounded jump may request one more older history page. */
    function shouldRequestJumpOlder(state) {
      if (state.hasMore !== true) return false;
      if (state.busy === true) return false;
      const maxPages = typeof state.maxPages === 'number' ? state.maxPages : JUMP_MAX_PAGES;
      const maxMs = typeof state.maxMs === 'number' ? state.maxMs : JUMP_TIMEOUT_MS;
      return state.pages < maxPages && state.elapsedMs < maxMs;
    }

    function setJumpHint(sessionId, message) {
      if (typeof message === 'string' && message !== '') jumpHints.set(sessionId, message);
      else jumpHints.delete(sessionId);
      for (const listener of jumpHintListeners) {
        try {
          listener();
        } catch {
          // A stale listener must never break the jump.
        }
      }
    }

    function getJumpHint(sessionId) {
      return jumpHints.get(sessionId) ?? null;
    }

    function subscribeJumpHints(listener) {
      jumpHintListeners.add(listener);
      return () => {
        jumpHintListeners.delete(listener);
      };
    }

    /** Sort nodes by anchor and publish their data as the view item list. */
    function buildMineSnapshot(nodes) {
      const ordered = [...nodes.values()].sort((left, right) => {
        const diff = (left.anchorSeq || 0) - (right.anchorSeq || 0);
        return diff !== 0 ? diff : String(left.key).localeCompare(String(right.key));
      });
      return {
        items: ordered.map((node) => {
          const item = { key: node.key };
          if (typeof node.chatKey === 'string' && node.chatKey !== '') item.chatKey = node.chatKey;
          return { ...item, ...node.data };
        }),
      };
    }

    /** Incremental builder for the `mine` Conversation view target. */
    class MineSnapshotBuilder {
      constructor() {
        this.nodes = new Map();
        this.snapshot = EMPTY_MINE_SNAPSHOT;
      }

      replace(input) {
        this.nodes.clear();
        for (const node of Array.isArray(input.nodes) ? input.nodes : []) this.nodes.set(node.key, node);
        this.snapshot = buildMineSnapshot(this.nodes);
        return this.snapshot;
      }

      apply(input) {
        let changed = false;
        for (const node of Array.isArray(input.upserts) ? input.upserts : []) {
          const previous = this.nodes.get(node.key);
          if (previous !== undefined && previous.data === node.data && previous.anchorSeq === node.anchorSeq) continue;
          this.nodes.set(node.key, node);
          changed = true;
        }
        if (!changed) return this.snapshot;
        this.snapshot = buildMineSnapshot(this.nodes);
        return this.snapshot;
      }
    }

    // ---------------------------------------------------------------------
    // React view
    // ---------------------------------------------------------------------

    /** Local MM-DD HH:mm (with year when it differs from this year). */
    function formatTime(time, now) {
      if (typeof time !== 'number' || !Number.isFinite(time)) return '';
      const date = new Date(time);
      if (Number.isNaN(date.getTime())) return '';
      const current = new Date(typeof now === 'number' ? now : Date.now());
      const pad = value => String(value).padStart(2, '0');
      const monthDay = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
      const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
      return date.getFullYear() === current.getFullYear()
        ? `${monthDay} ${clock}`
        : `${date.getFullYear()}-${monthDay} ${clock}`;
    }

    // ---------------------------------------------------------------------
    // Jump-to-chat DOM orchestration
    // ---------------------------------------------------------------------

    function nowMs() {
      if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
      return Date.now();
    }

    function prefersReducedMotion() {
      try {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true;
      } catch {
        return false;
      }
    }

    function isVisibleChatNode(node) {
      if (node === null || node === undefined) return false;
      if (node.hidden === true) return false;
      if (typeof node.getBoundingClientRect === 'function') {
        try {
          const rect = node.getBoundingClientRect();
          if (rect !== null && rect !== undefined && rect.width === 0 && rect.height === 0) return false;
        } catch {
          return true;
        }
      }
      return true;
    }

    function queryVisibleChatNode(scroller, selector) {
      if (scroller === null || scroller === undefined || typeof scroller.querySelector !== 'function') return null;
      try {
        const node = scroller.querySelector(selector);
        if (node === null || node === undefined) return null;
        return isVisibleChatNode(node) ? node : null;
      } catch {
        return null;
      }
    }

    /** Poll for a visible Chat row until it appears or the bounded wait ends. */
    function waitForChatNode(scroller, selector, timeoutMs, pollMs) {
      const immediate = queryVisibleChatNode(scroller, selector);
      if (immediate !== null) return Promise.resolve(immediate);
      if (!(typeof timeoutMs === 'number' && timeoutMs > 0)) return Promise.resolve(null);
      const interval = typeof pollMs === 'number' && pollMs > 0 ? pollMs : JUMP_POLL_MS;
      return new Promise((resolve) => {
        const deadline = nowMs() + timeoutMs;
        let timer = null;
        let settled = false;
        const finish = (node) => {
          if (settled) return;
          settled = true;
          if (timer !== null) clearTimeout(timer);
          resolve(node);
        };
        const poll = () => {
          if (settled) return;
          const node = queryVisibleChatNode(scroller, selector);
          if (node !== null) {
            finish(node);
            return;
          }
          if (nowMs() >= deadline) {
            finish(null);
            return;
          }
          timer = setTimeout(poll, interval);
        };
        timer = setTimeout(poll, Math.min(interval, timeoutMs));
      });
    }

    /**
     * Chat is the fixed first tab in the View tab row. The tab row lives in the
     * conversation header, a sibling of the content tree, so walk up from the
     * Mine root until the enclosing conversation shell exposes its tabs.
     */
    function findChatTabButton(start) {
      let current = start;
      let depth = 0;
      while (current !== null && current !== undefined && depth < 64) {
        depth += 1;
        if (typeof current.querySelectorAll === 'function') {
          try {
            const tabs = current.querySelectorAll(CONVERSATION_TABS_SELECTOR);
            if (tabs !== null && tabs !== undefined && typeof tabs.length === 'number' && tabs.length > 0) {
              return tabs[0] ?? null;
            }
          } catch {
            // Try the next ancestor.
          }
        }
        current = current.parentNode ?? null;
      }
      return null;
    }

    function switchToChatView(options) {
      const { openView, completeViewRequest, sessionRoot, itemKey } = options;
      if (typeof openView === 'function') {
        try {
          openView('chat', { kind: 'mine-jump', key: itemKey });
        } catch {
          // Fall through to the tab click below.
        }
      }
      // Chat consumes no custom focus in DSH 0.3.0-rc.4; clear the one-shot
      // persisted request right away so it can never re-trigger on reload.
      if (typeof completeViewRequest === 'function') {
        try {
          completeViewRequest();
        } catch {
          // Clearing an already-empty request is not fatal.
        }
      }
      // openView ignores focus kinds the target does not accept, and Chat
      // declares no accepts list, so select Chat through its tab button.
      const tab = findChatTabButton(sessionRoot);
      if (tab !== null && typeof tab.click === 'function') {
        try {
          tab.click();
        } catch {
          // Nothing else to fall back to; the jump will report a missing node.
        }
      }
    }

    function scrollNodeToTop(scroller, node, reducedMotion) {
      if (scroller === null || scroller === undefined || node === null || node === undefined) return;
      let top;
      try {
        const scrollerRect = typeof scroller.getBoundingClientRect === 'function' ? scroller.getBoundingClientRect() : null;
        const nodeRect = typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null;
        if (scrollerRect !== null && scrollerRect !== undefined && nodeRect !== null && nodeRect !== undefined) {
          const base = typeof scroller.scrollTop === 'number' ? scroller.scrollTop : 0;
          top = Math.max(0, base + (nodeRect.top - scrollerRect.top) - JUMP_SCROLL_MARGIN);
        }
      } catch {
        top = undefined;
      }
      const behavior = reducedMotion ? 'auto' : 'smooth';
      try {
        if (typeof top === 'number') {
          if (typeof scroller.scrollTo === 'function') {
            scroller.scrollTo({ top, behavior });
            return;
          }
          scroller.scrollTop = top;
          return;
        }
        if (typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'start', behavior });
      } catch {
        try {
          if (typeof node.scrollIntoView === 'function') node.scrollIntoView();
        } catch {
          // Ignore a container that refuses programmatic scrolling.
        }
      }
    }

    function highlightChatNode(node, durationMs) {
      if (node === null || node === undefined || node.classList === null || typeof node.classList !== 'object') return;
      if (typeof node.classList.add !== 'function') return;
      try {
        node.classList.add(JUMP_HIGHLIGHT_CLASS);
      } catch {
        return;
      }
      const duration = typeof durationMs === 'number' && durationMs > 0 ? durationMs : JUMP_HIGHLIGHT_MS;
      setTimeout(() => {
        try {
          if (typeof node.classList.remove === 'function') node.classList.remove(JUMP_HIGHLIGHT_CLASS);
        } catch {
          // The row may have been replaced while highlighted.
        }
      }, duration);
    }

    /**
     * Switch to Chat, find one node by key, loading bounded older pages when
     * needed, then scroll it to the top and flash a short highlight.
     */
    async function performJump(options) {
      const {
        sessionId, itemKey, key, scroller, sessionRoot,
        openView, completeViewRequest, loadOlder,
        hasMore, missingMessage,
      } = options;
      const maxPages = typeof options.maxPages === 'number' ? options.maxPages : JUMP_MAX_PAGES;
      const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : JUMP_TIMEOUT_MS;
      const initialWaitMs = typeof options.initialWaitMs === 'number' ? options.initialWaitMs : JUMP_INITIAL_WAIT_MS;
      const pageWaitMs = typeof options.pageWaitMs === 'number' ? options.pageWaitMs : JUMP_PAGE_WAIT_MS;
      const pollMs = typeof options.pollMs === 'number' ? options.pollMs : JUMP_POLL_MS;
      const highlightMs = typeof options.highlightMs === 'number' ? options.highlightMs : JUMP_HIGHLIGHT_MS;
      const selector = chatNodeSelector(key);
      if (selector === null) {
        setJumpHint(sessionId, missingMessage);
        return false;
      }
      try {
        switchToChatView({ openView, completeViewRequest, sessionRoot, itemKey });
        const started = nowMs();
        const deadline = started + timeoutMs;
        let node = await waitForChatNode(
          scroller,
          selector,
          Math.min(initialWaitMs, Math.max(0, deadline - started)),
          pollMs,
        );
        let pages = 0;
        while (node === null) {
          const elapsedMs = nowMs() - started;
          if (!shouldRequestJumpOlder({ pages, elapsedMs, hasMore, busy: false, maxPages, maxMs: timeoutMs })) break;
          let changed = false;
          if (typeof loadOlder === 'function') {
            try {
              changed = await loadOlder();
            } catch {
              changed = false;
            }
          }
          pages += 1;
          if (changed === false) break;
          const remaining = deadline - nowMs();
          if (remaining <= 0) break;
          node = await waitForChatNode(scroller, selector, Math.min(pageWaitMs, remaining), pollMs);
        }
        if (node === null) {
          setJumpHint(sessionId, missingMessage);
          return false;
        }
        scrollNodeToTop(scroller, node, prefersReducedMotion());
        highlightChatNode(node, highlightMs);
        setJumpHint(sessionId, null);
        return true;
      } catch {
        setJumpHint(sessionId, missingMessage);
        return false;
      }
    }

    const CLAMP_CHARS = 600;
    const CLAMP_LINES = 7;

    /** Long user input: collapsed by default with a localized expand toggle. */
    function CollapsibleText(props) {
      const { text, t } = props;
      const [expanded, setExpanded] = React.useState(false);
      const [canCollapse, setCanCollapse] = React.useState(() => {
        const lines = (text.match(/\n/g) || []).length + 1;
        // Apply the clamp first, then measure: short-looking text can still
        // wrap past seven lines on a narrow column.
        return text.length > 80 || lines > 3;
      });
      const textRef = React.useRef(null);
      const textId = React.useId();
      React.useLayoutEffect(() => {
        const element = textRef.current;
        if (element === null || element === undefined || expanded) return;
        if (typeof element.scrollHeight !== 'number' || typeof element.clientHeight !== 'number') return;
        if (element.clientHeight === 0) return;
        setCanCollapse(element.scrollHeight > element.clientHeight + 1);
      }, [text, expanded]);
      const clamped = canCollapse && !expanded;
      return h('div', null,
        h('div', {
          ref: textRef,
          id: textId,
          className: `dsh-mine-text${clamped ? ' is-clamped' : ''}`,
        }, text),
        canCollapse
          ? h('button', {
            type: 'button',
            className: 'dsh-mine-toggle',
            'aria-expanded': expanded,
            ...(textId !== undefined ? { 'aria-controls': textId } : {}),
            onClick: (event) => {
              if (event !== null && event !== undefined && typeof event.stopPropagation === 'function') event.stopPropagation();
              setExpanded(value => !value);
            },
          }, expanded ? t('collapse') : t('expand'))
          : null,
      );
    }

    /** Render one question/answer pair. */
    function QuestionPair(props) {
      const { pair, t } = props;
      const hasSelection = pair.selected.length > 0;
      const hasCustom = typeof pair.custom === 'string' && pair.custom !== '';
      const answers = [];
      for (const value of pair.selected) {
        answers.push(h('span', { key: `s:${value}`, className: 'dsh-mine-choice' }, value));
      }
      if (!hasSelection && !hasCustom) {
        answers.push(h('span', { key: 'skipped', className: 'dsh-mine-skipped' }, t('answer.skipped')));
      }
      return h('div', { className: 'dsh-mine-pair' },
        pair.question !== ''
          ? h('div', { className: 'dsh-mine-question' },
            pair.header !== undefined ? h('span', { className: 'dsh-mine-qhead' }, pair.header) : null,
            h('span', { className: 'dsh-mine-qtext' }, pair.question))
          : null,
        answers.length > 0 ? h('div', { className: 'dsh-mine-answers' }, answers) : null,
        hasCustom
          ? h('div', { className: 'dsh-mine-custom' }, t('answer.customLine', { text: pair.custom }))
          : null,
      );
    }

    /** Clip a scalar display value for the compact details line. */
    function clipValue(value) {
      return value.length > 80 ? `${value.slice(0, 79)}…` : value;
    }

    /** Render a card decision's scalar fields as a short "key: value · ..." line. */
    function describeFields(fields) {
      if (!isRecord(fields)) return '';
      const parts = [];
      for (const [key, value] of Object.entries(fields)) {
        if (typeof value === 'string') {
          if (value !== '') parts.push(`${key}: ${clipValue(value)}`);
        } else if (typeof value === 'number' || typeof value === 'boolean') {
          parts.push(`${key}: ${String(value)}`);
        } else if (Array.isArray(value) && value.every(entry => typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean')) {
          if (value.length > 0) parts.push(`${key}: ${clipValue(value.join(', '))}`);
        }
        if (parts.length >= 4) break;
      }
      return parts.join(' · ');
    }

    /** Localize a recorded action-card phase, falling back to a generic label. */
    function localizedPhase(phase, t) {
      if (typeof phase === 'string' && PHASE_KEYS.has(phase)) return t(`card.phase.${phase}`);
      return t('card.phase.recorded');
    }

    function UserBody(props) {
      const { item, t } = props;
      const chips = [];
      if (item.imageCount > 0) {
        chips.push(h('span', {
          key: 'images',
          className: 'dsh-mine-chip',
          title: item.imageNames.length > 0 ? item.imageNames.join(', ') : undefined,
        }, t('attach.images', { count: item.imageCount })));
      }
      if (item.files.length > 0) {
        chips.push(h('span', { key: 'files', className: 'dsh-mine-chip' },
          t('attach.files', { names: item.files.join(', ') })));
      }
      return h('div', null,
        item.text !== '' ? h(CollapsibleText, { text: item.text, t }) : null,
        chips.length > 0 ? h('div', { className: 'dsh-mine-attach' }, chips) : null,
      );
    }

    function QuestionBody(props) {
      const { item, t } = props;
      return h('div', null, item.pairs.map((pair, index) => (
        h(QuestionPair, { key: `${pair.id}:${index}`, pair, t })
      )));
    }

    function ApprovalBody(props) {
      const { item, t } = props;
      const allowed = item.outcome === 'allowed-once';
      const toolName = typeof item.toolName === 'string' && item.toolName !== '' ? item.toolName : undefined;
      const text = toolName !== undefined
        ? t(allowed ? 'approval.allowedTool' : 'approval.rejectedTool', { tool: toolName })
        : t(allowed ? 'approval.allowed' : 'approval.rejected');
      return h('div', null,
        h('div', { className: 'dsh-mine-outcome', 'data-outcome': item.outcome }, text),
        item.reason !== null && item.reason !== undefined && item.reason !== ''
          ? h('div', { className: 'dsh-mine-sub' }, t('approval.reason', { reason: item.reason }))
          : null,
      );
    }

    function CommandBody(props) {
      const { item } = props;
      const line = `/${item.name}${item.args !== undefined ? ` ${item.args}` : ''}`;
      return h('div', null, h('span', { className: 'dsh-mine-command' }, line));
    }

    function CardBody(props) {
      const { item, t, cards } = props;
      const proposals = isRecord(cards) && isRecord(cards.proposals) ? cards.proposals : undefined;
      const proposal = proposals !== undefined && isRecord(proposals[item.callId]) ? proposals[item.callId] : undefined;
      const title = proposal !== undefined && typeof proposal.title === 'string' && proposal.title !== ''
        ? proposal.title
        : item.action;
      const phase = localizedPhase(item.phase, t);
      const details = describeFields(item.fields);
      return h('div', null,
        h('div', { className: 'dsh-mine-text', title: item.phase }, `${title} · ${phase}`),
        details !== ''
          ? h('div', { className: 'dsh-mine-sub' }, t('card.details', { text: details }))
          : null,
      );
    }

    /** One item row: badge and time above the body for its kind. */
    function MineItem(props) {
      const { item, t, cards, onJump } = props;
      let badge = 'badge.user';
      let tone = 'accent';
      if (item.kind === 'question') badge = 'badge.choice';
      else if (item.kind === 'approval') {
        badge = 'badge.approval';
        tone = 'plain';
      } else if (item.kind === 'command') {
        badge = 'badge.command';
        tone = 'plain';
      } else if (item.kind === 'card') {
        badge = 'badge.card';
        tone = 'plain';
      }
      let body;
      if (item.kind === 'user') body = h(UserBody, { item, t });
      else if (item.kind === 'question') body = h(QuestionBody, { item, t });
      else if (item.kind === 'approval') body = h(ApprovalBody, { item, t });
      else if (item.kind === 'command') body = h(CommandBody, { item, t });
      else body = h(CardBody, { item, t, cards });
      const timeText = formatTime(item.time);
      let iso;
      if (typeof item.time === 'number' && Number.isFinite(item.time)) {
        const date = new Date(item.time);
        if (!Number.isNaN(date.getTime())) iso = date.toISOString();
      }
      const locatable = typeof onJump === 'function' && resolveChatNodeKey(item) !== null;
      const itemProps = {
        className: `dsh-mine-item${locatable ? ' is-locatable' : ''}`,
        'data-kind': item.kind,
      };
      if (locatable) {
        itemProps.role = 'button';
        itemProps.tabIndex = 0;
        itemProps.title = t('jump.action');
        itemProps.onClick = (event) => {
          const target = event !== null && event !== undefined ? event.target : null;
          if (target !== null && target !== undefined && typeof target.closest === 'function'
            && target.closest('button, a, input, select, textarea') !== null) return;
          onJump(item);
        };
        itemProps.onKeyDown = (event) => {
          if (event === null || event === undefined) return;
          if (event.target !== undefined && event.currentTarget !== undefined && event.target !== event.currentTarget) return;
          if (event.key !== 'Enter' && event.key !== ' ') return;
          if (typeof event.preventDefault === 'function') event.preventDefault();
          onJump(item);
        };
      }
      return h('li', itemProps,
        h('div', { className: 'dsh-mine-item-head' },
          h('span', { className: 'dsh-mine-badge', 'data-tone': tone }, t(badge)),
          timeText !== '' ? h('time', { className: 'dsh-mine-time', dateTime: iso }, timeText) : null,
        ),
        h('div', { className: 'dsh-mine-body' }, body),
      );
    }

    /** The "我的" Conversation View. */
    function MineView(props) {
      const { sessionId, useMineTab, useSession, useProjection, loadOlder, openView, completeViewRequest, t } = props;
      const snapshot = useMineTab(value => value);
      const hasMore = useSession(state => state.hasMore);
      const openState = useSession(state => state.openState);
      const openError = useSession(state => state.openError);
      const loadingOlder = useSession(state => state.loadingOlder);
      const historyLoadStatus = useSession(state => state.historyLoadStatus);
      const cards = useProjection('actionCards');
      const snapshotReady = snapshot !== undefined && snapshot !== null;
      const items = snapshotReady && Array.isArray(snapshot.items) ? snapshot.items : [];
      const firstKey = items.length > 0 ? items[0].key : null;
      const itemCount = items.length;
      const rootRef = React.useRef(null);
      const initializedFor = React.useRef(null);
      const pendingPrepend = React.useRef(null);
      const restoreRef = React.useRef(null);
      const followTailRef = React.useRef(true);
      const previousCount = React.useRef(0);
      const autoTickState = React.useState(0);
      const autoTick = autoTickState[0];
      const setAutoTick = autoTickState[1];
      const autoInFlight = React.useRef(false);
      const autoStalled = React.useRef(null);
      const mountedRef = React.useRef(true);
      const jumpBusyRef = React.useRef(false);
      const jumpHintState = React.useState(0);
      const setJumpHintVersion = jumpHintState[1];

      React.useEffect(() => {
        mountedRef.current = true;
        return () => {
          mountedRef.current = false;
        };
      }, []);

      React.useEffect(() => subscribeJumpHints(() => {
        if (mountedRef.current) setJumpHintVersion(value => value + 1);
      }), []);

      const jumpHint = jumpHints.get(sessionId) ?? null;

      const findScroller = () => {
        const root = rootRef.current;
        if (root === null || root === undefined || typeof root.closest !== 'function') return null;
        return root.closest('[data-conversation-scroll]');
      };

      // Remember the reading position while this view is unmounted on another tab.
      React.useEffect(() => {
        const element = findScroller();
        if (element === null || element === undefined) return undefined;
        const onScroll = () => {
          const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
          const atBottom = distance <= 24;
          followTailRef.current = atBottom;
          scrollMemory.set(sessionId, { top: element.scrollTop, atBottom });
        };
        onScroll();
        element.addEventListener('scroll', onScroll, { passive: true });
        return () => {
          onScroll();
          element.removeEventListener('scroll', onScroll);
        };
      }, [sessionId]);

      // First open follows the latest item; older-history prepends keep the
      // reading position; live appends follow the tail only while at the bottom.
      React.useLayoutEffect(() => {
        const element = findScroller();
        if (element === null || element === undefined) return;
        if (initializedFor.current !== sessionId) {
          initializedFor.current = sessionId;
          const saved = scrollMemory.get(sessionId);
          restoreRef.current = saved !== undefined ? saved : { atBottom: true };
          followTailRef.current = restoreRef.current.atBottom;
          pendingPrepend.current = null;
          previousCount.current = itemCount;
          if (itemCount > 0) {
            const restore = restoreRef.current;
            restoreRef.current = null;
            element.scrollTop = restore.atBottom ? element.scrollHeight : Math.min(restore.top, element.scrollHeight);
          }
          return;
        }
        if (restoreRef.current !== null && itemCount > 0) {
          const restore = restoreRef.current;
          restoreRef.current = null;
          element.scrollTop = restore.atBottom ? element.scrollHeight : Math.min(restore.top, element.scrollHeight);
          previousCount.current = itemCount;
          return;
        }
        const pending = pendingPrepend.current;
        if (pending !== null) {
          if (firstKey !== pending.firstKey) {
            pendingPrepend.current = null;
            element.scrollTop = pending.top + Math.max(0, element.scrollHeight - pending.height);
            previousCount.current = itemCount;
            return;
          }
          if (!loadingOlder) {
            pendingPrepend.current = null;
            if (itemCount > previousCount.current && followTailRef.current) {
              element.scrollTop = element.scrollHeight;
            }
            previousCount.current = itemCount;
            return;
          }
          return;
        }
        if (itemCount > previousCount.current && followTailRef.current) {
          element.scrollTop = element.scrollHeight;
        }
        previousCount.current = itemCount;
      }, [sessionId, itemCount, firstKey, loadingOlder]);

      const olderBusy = loadingOlder === true
        || historyLoadStatus === 'loading'
        || historyLoadStatus === 'pendingConsumption';

      const requestOlder = () => {
        if (olderBusy) return Promise.resolve(false);
        const element = findScroller();
        if (element !== null && element !== undefined) {
          pendingPrepend.current = { height: element.scrollHeight, top: element.scrollTop, firstKey };
        }
        return Promise.resolve()
          .then(() => loadOlder())
          .catch(() => false)
          .then((changed) => {
            if (changed === false) {
              pendingPrepend.current = null;
              autoStalled.current = `${sessionId}:${itemCount}:${firstKey}`;
              return false;
            }
            if (mountedRef.current) setAutoTick(value => value + 1);
            return true;
          });
      };

      // Load enough older pages to reach the default item count. This runs
      // while the tab is open, independent of the host's initial page window.
      React.useEffect(() => {
        if (!shouldAutoLoadOlder({ itemCount, hasMore, openState, olderBusy, historyLoadStatus, snapshotReady })) return;
        const stallKey = `${sessionId}:${itemCount}:${firstKey}`;
        if (autoStalled.current === stallKey) return;
        if (autoInFlight.current) return;
        autoInFlight.current = true;
        Promise.resolve()
          .then(() => requestOlder())
          .catch(() => false)
          .then((changed) => {
            autoInFlight.current = false;
            if (changed === false) return;
          });
      }, [autoTick, itemCount, firstKey, hasMore, openState, loadingOlder, historyLoadStatus, snapshotReady, sessionId]);

      const onLoadOlder = () => {
        void requestOlder();
      };

      const onJump = (item) => {
        if (jumpBusyRef.current) return;
        const key = resolveChatNodeKey(item);
        if (key === null) return;
        const root = rootRef.current;
        const scroller = root !== null && root !== undefined && typeof root.closest === 'function'
          ? root.closest(CHAT_SCROLL_SELECTOR)
          : null;
        const sessionRoot = root !== null && root !== undefined && typeof root.closest === 'function'
          ? root.closest(CONVERSATION_SESSION_SELECTOR)
          : null;
        const missingMessage = t('jump.missing');
        jumpBusyRef.current = true;
        setJumpHint(sessionId, null);
        Promise.resolve()
          .then(() => performJump({
            sessionId,
            itemKey: item.key,
            key,
            scroller,
            sessionRoot,
            openView,
            completeViewRequest,
            loadOlder,
            hasMore: hasMore === true,
            missingMessage,
          }))
          .catch(() => false)
          .then(() => {
            jumpBusyRef.current = false;
          });
      };

      const loadingHistory = openState === 'cold' || openState === 'loading'
        || (openState === 'open' && !snapshotReady);
      const loadFailed = openState === 'error';
      let olderLabel = t('loadEarlier');
      if (loadingOlder === true || historyLoadStatus === 'loading' || historyLoadStatus === 'pendingConsumption') {
        olderLabel = t('loadingOlder');
      } else if (historyLoadStatus === 'error') {
        olderLabel = t('retryOlder');
      }

      let statusNode = null;
      if (items.length === 0 && loadingHistory) {
        statusNode = h('div', { className: 'dsh-mine-status', role: 'status' }, t('loadingHistory'));
      } else if (items.length === 0 && loadFailed && openError !== null && openError !== undefined) {
        const message = typeof openError.message === 'string' ? openError.message : '';
        const code = typeof openError.code === 'string' ? openError.code : '';
        statusNode = h('div', { className: 'dsh-mine-status is-error', role: 'alert' },
          t('loadError', { message, code }));
      } else if (items.length === 0) {
        statusNode = h('div', { className: 'dsh-mine-empty' },
          h('p', { className: 'dsh-mine-empty-title' }, t('empty.title')),
          h('p', { className: 'dsh-mine-empty-hint' }, t('empty.hint')));
      }

      return h('div', {
        ref: rootRef,
        className: 'dsh-mine-root',
        role: 'region',
        'aria-label': t('view.mine'),
        tabIndex: 0,
      },
        h('div', { className: 'dsh-mine-column' },
          items.length > 0 || hasMore
            ? h('div', { className: 'dsh-mine-top' },
              h('span', { className: 'dsh-mine-summary' }, t('summary', { count: items.length })),
              hasMore
                ? h('button', {
                  type: 'button',
                  className: 'dsh-mine-load-btn',
                  disabled: olderBusy,
                  onClick: onLoadOlder,
                }, olderLabel)
                : null)
            : null,
          jumpHint !== null
            ? h('div', { className: 'dsh-mine-jump-hint', role: 'status' }, jumpHint)
            : null,
          items.length > 0
            ? h('ul', { className: 'dsh-mine-list' }, items.map(item => (
              h(MineItem, { key: item.key, item, t, cards, onJump })
            )))
            : statusNode,
        ),
      );
    }

    // ---------------------------------------------------------------------
    // Client plugin
    // ---------------------------------------------------------------------

    function apply(ctx) {
      const t = ctx.locale.bind(NS);

      ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'dsh-mine-tab: dictionaries');

      ctx.effect(() => {
        if (typeof document === 'undefined' || document.head === null) return undefined;
        const old = document.querySelector(`style[data-plugin-css="${CSS_ID}"]`);
        if (old !== null && old !== undefined && typeof old.remove === 'function') old.remove();
        const tag = document.createElement('style');
        tag.dataset.plugin = NS;
        tag.dataset.pluginCss = CSS_ID;
        tag.textContent = CSS;
        document.head.appendChild(tag);
        return () => {
          if (tag.parentNode !== null && tag.parentNode !== undefined) tag.parentNode.removeChild(tag);
        };
      }, 'dsh-mine-tab: styles');

      ctx.uiConversation.events.register(userDefinition);
      ctx.uiConversation.events.register(questionDefinition);
      ctx.uiConversation.events.register(approvalDefinition);
      ctx.uiConversation.events.register(commandDefinition);
      ctx.uiConversation.events.register(cardDefinition);
      ctx.uiConversation.views.register({
        target: TARGET,
        create: () => new MineSnapshotBuilder(),
      });

      const mineSources = new WeakMap();
      const mineSource = (binding) => {
        let source = mineSources.get(binding);
        if (source === undefined) {
          const target = ctx.uiConversation.binding(binding).target(TARGET);
          source = {
            getSnapshot: () => target.getSnapshot(),
            subscribe: listener => target.subscribe(listener),
          };
          mineSources.set(binding, source);
        }
        return source;
      };
      ctx.uiSession.provide({
        hooks: [HOOK_NAME],
        resolve: binding => ({ hooks: { [HOOK_NAME]: mineSource(binding) } }),
      });

      ctx.slots.inject('conversation.view', () => ctx.slots.register({
        name: 'conversation.view',
        id: VIEW_ID,
        order: VIEW_ORDER,
        locale: NS,
        label: () => t('view.mine'),
        inject: (sessionId) => {
          const binding = ctx.sessions.binding(sessionId);
          if (binding === undefined) throw new Error(`dsh-mine-tab: session "${sessionId}" is unavailable`);
          return {
            loadOlder: async () => {
              const before = binding.eventSource.getSnapshot().revision;
              await binding.session.loadOlder();
              return binding.eventSource.getSnapshot().revision !== before;
            },
          };
        },
      }, MineView));
    }

    const api = {
      name: NS,
      inject: ['slots', 'sessions', 'uiConversation', 'uiSession', 'locale'],
      apply,
    };
    // Pure helpers and definitions for tests and diagnostics; not used by the host.
    api.__test = {
      ZH,
      EN,
      CSS,
      userDefinition,
      questionDefinition,
      approvalDefinition,
      commandDefinition,
      cardDefinition,
      MineSnapshotBuilder,
      EMPTY_MINE_SNAPSHOT,
      parseQuestions,
      parseAnswersValue,
      parseReplyMessage,
      parseQuestionResultEvent,
      buildPairs,
      extractUserContent,
      formatTime,
      buildMineSnapshot,
      describeFields,
      localizedPhase,
      MineView,
      MineItem,
      CollapsibleText,
      AUTO_LOAD_ITEMS,
      shouldAutoLoadOlder,
      JUMP_MAX_PAGES,
      JUMP_TIMEOUT_MS,
      JUMP_HIGHLIGHT_MS,
      JUMP_SCROLL_MARGIN,
      JUMP_HIGHLIGHT_CLASS,
      conversationContextKey,
      definitionLocalId,
      resolveChatNodeKey,
      escapeCssAttributeValue,
      chatNodeSelector,
      shouldRequestJumpOlder,
      questionChatKey,
      setJumpHint,
      getJumpHint,
      subscribeJumpHints,
      performJump,
    };
    return api;
  },
});
