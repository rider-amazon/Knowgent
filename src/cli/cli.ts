import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { ApplicationApi, CommandOutput, QueryOutput, Result } from '../application/contracts.ts';

const HELP = `/help                  查看命令
/courses               列出课程
/create 目标或JSON     创建学习需求并选中课程
/select 课程ID         切换课程（清除当前会话选择）
/planning              查看需求、澄清问题及修订号
/clarify JSON          补充 {expectedRevision,fields:{basis,depth,...}}
/generate 规划修订号   生成待确认草案
/edit JSON             修改 {expectedRevision,draft:{title,goal,depth,nodes}}
/confirm 草案修订号 yes 确认看到的草案并冻结
/route-history         查看草案修订历史
/progress              查看当前节点与整体进度
/skip 节点ID 状态修订号 yes 明确跳过当前节点
/course                查看测试课程
/route                 查看测试路线
/state                 查看学习状态
/reports               查看报告和处理结果
/evidence              查看合并后的证据
/changes               查看状态变更记录
/sessions              列出会话
/main                  创建 main 会话并选中
/teacher [节点ID]      创建 teacher；省略节点时进入当前节点
/teacher-context [节点ID] 查看创建资料和有效报告候选
/teacher-create JSON    用准备结果的 nodeId、selection 明确创建 teacher
/next                  按路线进入当前待完成节点（有前序报告时需明确选择）
/side [来源会话ID]     从指定或当前main/teacher创建侧聊并选中
/resume 会话ID         恢复已保存的侧聊并选中
/back                  从侧聊返回来源会话（可查看已关闭历史）
/use 会话ID            切换当前会话
/history               查看当前会话对话
/finish                当前 teacher 提交报告
/review 报告ID         当前 main 审查报告并请求合并
/close                 关闭当前会话；侧聊保留且可/resume
/quit                  退出
其他文本发送到当前会话。默认闭环模式持久化数据；/sessions 和 /use 可用于重启后恢复。`;

export async function runCli(app: ApplicationApi, input: Readable, output: Writable, json = false): Promise<void> {
  let active: string | undefined;
  let courseId = 'demo';
  let streaming = false;
  const line = (value: unknown) => { output.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`); };
  const unsubscribe = app.subscribe((event) => {
    if (json) { line({ kind: 'event', event }); return; }
    if (event.type === 'message.delta') { output.write(event.delta); streaming = true; }
    if (event.type === 'tool.started') line(`[工具] ${event.toolName}`);
    if (event.type === 'report.updated') line(`\n[报告] ${event.report.id}：${event.report.status}`);
    if (event.type === 'state.changed') line(`\n[学习状态] ${JSON.stringify(event.states)}`);
    if (event.type === 'progress.changed') line(`\n[课程进度] ${JSON.stringify(event.progress)}`);
    if (event.type === 'run.completed' || event.type === 'run.failed') {
      if (streaming) output.write('\n');
      streaming = false;
    }
  });
  const show = (result: Result<CommandOutput | QueryOutput>) => {
    if (json) { line({ kind: 'result', result }); return; }
    if (!result.ok) { line(`[${result.error.code}] ${result.error.message}`); return; }
    if (result.data.kind === 'session') {
      active = result.data.session.status === 'closed' ? undefined : result.data.session.id;
      courseId = result.data.session.courseId;
      line(`会话 ${result.data.session.role} ${result.data.session.id}：${result.data.session.status}`);
    } else if (result.data.kind === 'planning') {
      if (courseId !== result.data.planning.courseId) active = undefined;
      courseId = result.data.planning.courseId;
      line(JSON.stringify(result.data, null, 2));
    } else if (result.data.kind !== 'message') line(JSON.stringify(result.data, null, 2));
  };
  if (!json) { line('Teacher Agent · 课程规划与教学入口（默认离线 Python 验收；显式配置模型后使用真实课程）'); line(HELP); }
  const reader = createInterface({ input, crlfDelay: Infinity, terminal: false });
  try {
    for await (const raw of reader) {
      const value = raw.trim();
      if (!value) continue;
      if (json) {
        try {
          const item: unknown = JSON.parse(value);
          if (!item || typeof item !== 'object' || !('kind' in item) || !('input' in item)) {
            line({ kind: 'protocol.error', code: 'INVALID_INPUT', message: '需要 kind 和 input 字段。' }); continue;
          }
          if (item.kind === 'command') show(await app.execute(item.input));
          else if (item.kind === 'query') show(app.query(item.input));
          else line({ kind: 'protocol.error', code: 'INVALID_INPUT', message: 'kind 必须是 command 或 query。' });
        } catch { line({ kind: 'protocol.error', code: 'INVALID_INPUT', message: '请输入合法的单行 JSON。' }); }
        continue;
      }
      const [command, argument, ...extra] = value.split(/\s+/);
      if (command === '/quit') break;
      if (command === '/help') { line(HELP); continue; }
      if (command === '/courses') { show(app.query({ type: 'course.list' })); continue; }
      if (command === '/select') {
        if (!argument || extra.length) { line('用法：/select 课程ID'); continue; }
        const result = app.query({ type: 'course.get', courseId: argument });
        if (result.ok) { courseId = argument; active = undefined; }
        show(result); continue;
      }
      if (['/create', '/clarify', '/edit'].includes(command)) {
        const rest = value.slice(command.length).trim();
        try {
          const parsed: unknown = command === '/create' && !rest.startsWith('{') ? { goal: rest } : JSON.parse(rest);
          if (command === '/create') show(await app.execute({ type: 'course.create', input: parsed }));
          else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            show(await app.execute({ ...parsed, type: command === '/clarify' ? 'course.clarify' : 'route.edit', courseId }));
          } else line('请输入符合说明的 JSON 对象。');
        } catch { line('JSON 格式不正确，输入 /help 查看。'); }
        continue;
      }
      if (command === '/generate') {
        if (!argument || extra.length) { line('用法：/generate 规划修订号'); continue; }
        show(await app.execute({ type: 'route.generate', courseId, expectedRevision: Number(argument) })); continue;
      }
      if (command === '/confirm') {
        if (!argument || extra.length !== 1 || extra[0] !== 'yes') { line('用法：/confirm 草案修订号 yes；请先查看 /route。'); continue; }
        show(await app.execute({ type: 'route.confirm', courseId, expectedRevision: Number(argument), confirm: true })); continue;
      }
      if (command === '/skip') {
        if (!argument || extra.length !== 2 || extra[1] !== 'yes') { line('用法：/skip 节点ID 状态修订号 yes；请先查看 /progress 和 /state。'); continue; }
        show(await app.execute({ type: 'node.skip', courseId, nodeId: argument, expectedRevision: Number(extra[0]), confirm: true })); continue;
      }
      if (command === '/main') { show(await app.execute({ type: 'session.open-main', courseId })); continue; }
      if(command==='/teacher-context'){show(app.query({type:'teacher.prepare',courseId,...(argument?{nodeId:argument}:{})}));continue;}
      if(command==='/teacher-create'){try{show(await app.execute({...JSON.parse(value.slice(command.length).trim()),type:'session.open-teacher',courseId}));}catch{line('请输入包含 nodeId、selection 的 JSON。');}continue;}
      if (command === '/next') { show(await app.execute({ type: 'session.next', courseId })); continue; }
      if (command === '/teacher') {
        if (extra.length) { line('用法：/teacher [节点ID]'); continue; }
        show(await app.execute(argument ? { type: 'session.open-teacher', courseId, nodeId: argument } : { type: 'session.next', courseId })); continue;
      }
      if (command === '/side') {
        if (extra.length || !(argument ?? active)) { line('用法：/side [来源会话ID]；省略时使用当前 main 或 teacher。'); continue; }
        show(await app.execute({ type: 'session.open-side', sourceSessionId: argument ?? active })); continue;
      }
      if (command === '/resume') {
        if (!argument || extra.length) { line('用法：/resume 侧聊会话ID'); continue; }
        show(await app.execute({ type: 'session.resume', sessionId: argument })); continue;
      }
      if (command === '/back') {
        if (argument || !active) { line('用法：在侧聊中输入 /back'); continue; }
        const current = app.query({ type: 'conversation.get', sessionId: active });
        if (!current.ok || current.data.kind !== 'conversation') { show(current); continue; }
        const sourceId = current.data.session.sourceSessionId;
        if (!sourceId) { line('当前不是有来源的侧聊。'); continue; }
        const source = app.query({ type: 'conversation.get', sessionId: sourceId });
        if (!source.ok || source.data.kind !== 'conversation') { show(source); continue; }
        active = sourceId; courseId = source.data.session.courseId;
        line(`已返回来源会话：${active}${source.data.session.status === 'closed' ? '（已关闭，仅查看历史）' : ''}`); continue;
      }
      const queries: Record<string, string> = { '/course': 'course.get', '/route': 'route.get', '/state': 'state.list', '/sessions': 'session.list', '/reports': 'report.list', '/evidence': 'evidence.list', '/changes': 'change.list', '/planning': 'planning.get', '/route-history': 'route.history', '/progress': 'progress.get' };
      if (queries[command]) { show(app.query({ type: queries[command], courseId })); continue; }
      if (command === '/use') {
        if (!argument || extra.length) { line('用法：/use 会话ID'); continue; }
        const result = app.query({ type: 'conversation.get', sessionId: argument });
        if (!result.ok || result.data.kind !== 'conversation') { show(result); continue; }
        if (result.data.session.status === 'closed') {
          active = argument; courseId = result.data.session.courseId;
          line(`[CLOSED] 已选中历史：${active}；仅查看${result.data.session.role === 'side' ? '，可用 /resume 恢复侧聊' : ''}。`); continue;
        }
        active = argument; courseId = result.data.session.courseId; line(`当前会话：${active}`); continue;
      }
      if (value.startsWith('/') && !['/history', '/close', '/finish', '/review'].includes(command)) { line('未知命令，输入 /help 查看。'); continue; }
      if (!active) { line('请先输入 /main 或 /teacher 创建会话。'); continue; }
      if (command === '/history') show(app.query({ type: 'conversation.get', sessionId: active }));
      else if (command === '/finish') show(await app.execute({ type: 'session.finish', sessionId: active }));
      else if (command === '/review') {
        if (!argument || extra.length) { line('用法：/review 报告ID'); continue; }
        show(await app.execute({ type: 'report.review', sessionId: active, reportId: argument }));
      }
      else if (command === '/close') show(await app.execute({ type: 'session.close', sessionId: active }));
      else show(await app.execute({ type: 'message.send', sessionId: active, text: raw }));
    }
  } finally { reader.close(); unsubscribe(); await app.dispose(); }
}
