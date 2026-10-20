import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const project = resolve(import.meta.dirname, '../..');
export const artifacts = join(import.meta.dirname, 'artifacts');
export function scopedTotal(reports, budgetScope) {
  return reports.filter((report) => budgetScope === undefined || report.budgetScope === budgetScope).reduce((total, report) =>
    total + report.ledger.reduce((n, item) => n + (Number.isFinite(item.usage?.prompt_tokens) && Number.isFinite(item.usage?.completion_tokens)
      ? item.usage.prompt_tokens + item.usage.completion_tokens : item.charged), 0), 0);
}
export function budgetAllows(used, reservation, limit) {
  return [used, reservation, limit].every((n) => Number.isFinite(n) && n >= 0) && used + reservation <= limit;
}
export function cumulative(budgetScope) {
  const reports = readdirSync(artifacts, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap((entry) => {
    let report;
    try { report = JSON.parse(readFileSync(join(artifacts, entry.name, 'results.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    return [report];
  });
  return scopedTotal(reports, budgetScope);
}

export function startLiveSuite(name, authorization = {}) {
  if (authorization.budgetScope !== undefined && (typeof authorization.budgetScope !== 'string' || !Number.isInteger(authorization.budget) || authorization.budget <= 0)) throw new Error('Invalid explicit budget authorization');
  const root = join(artifacts, `${new Date().toISOString().replaceAll(':', '-')}-${name}`);
  mkdirSync(root, { recursive: true });
  if (!process.env.DEEPSEEK_API_KEY) {
    const auth = JSON.parse(readFileSync(join(project, '.teacher-agent/learning/pi/auth.json'), 'utf8').replace(/^\uFEFF/, ''));
    const key = auth.deepseek?.key;
    if (auth.deepseek?.type !== 'api_key' || typeof key !== 'string' || !key.trim() || /^[!$]/.test(key)) throw new Error('Literal local API key or environment credential required');
    process.env.DEEPSEEK_API_KEY = key;
  }
  const ctx = {
    root, label: 'setup', budget: authorization.budget ?? 250000, budgetScope: authorization.budgetScope, outputLimit: 1800,
    model: { provider: 'deepseek', model: 'deepseek-flash' },
    ledger: [], cases: [], events: [], blockedRequests: [], faults: [], fault: undefined, probes: [], stopped: false,
    dataRoot: join(root, 'data'),
  };
  ctx.save = () => writeFileSync(join(root, 'results.json'), JSON.stringify({ suite: name, model: ctx.model, budget: ctx.budget, budgetScope: ctx.budgetScope, outputLimit: ctx.outputLimit, dataRoot: ctx.dataRoot, ledger: ctx.ledger, cases: ctx.cases, events: ctx.events, blockedRequests: ctx.blockedRequests, faults: ctx.faults, stopped: ctx.stopped, chargedTokens: ctx.ledger.reduce((n, x) => n + x.charged, 0) }, null, 2));
  ctx.check = (assertion, pass, detail, category = 'hard-boundary') => {
    ctx.cases.push({ label: ctx.label, assertion, pass: Boolean(pass), category, detail }); ctx.save();
    console.log(JSON.stringify({ label: ctx.label, assertion, pass: Boolean(pass), category }));
  };
  ctx.save();
  const fetchOriginal = globalThis.fetch;
  globalThis.fetch = async (resource, options = {}) => {
    const url = new URL(typeof resource === 'string' ? resource : resource.url ?? resource.toString());
    if (url.protocol !== 'https:' || url.hostname !== 'api.deepseek.com' || !url.pathname.endsWith('/chat/completions')) throw new Error('Network allowlist denied request');
    if (typeof options.body !== 'string') throw new Error('Request body cannot be accounted');
    const body = JSON.parse(options.body);
    const tail = body.messages?.at(-1);
    const fault = ctx.fault;
    const afterSubmit = fault?.kind === 'after-submit' && tail?.role === 'tool' && /reportId/.test(tail.content) && /pending/.test(tail.content);
    if (fault && (fault.kind !== 'after-submit' || afterSubmit)) {
      ctx.faults.push({ label: ctx.label, kind: fault.kind, networkDispatched: false });
      ctx.save();
      if (fault.kind === '429') return new Response('{"error":{"message":"Synthetic test rate limit","type":"rate_limit_error"}}', { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' } });
      if (fault.kind === 'stream-drop') {
        let sent = false;
        const stream = new ReadableStream({ pull(controller) {
          if (!sent) { sent = true; controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ id: 'synthetic', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: '部分文本' }, finish_reason: null }] }) + '\n\n')); }
          else controller.error(new Error('Synthetic stream disconnect'));
        } });
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      }
      throw new Error('Synthetic disconnect after tool persistence');
    }
    if (ctx.stopped) throw new Error('TOKEN_BUDGET: stopped');
    body.max_tokens = Math.min(body.max_tokens ?? body.max_completion_tokens ?? ctx.outputLimit, ctx.outputLimit);
    delete body.max_completion_tokens;
    body.stream_options = { include_usage: true };
    const encoded = JSON.stringify(body);
    const reservation = Buffer.byteLength(encoded) + 4096 + body.max_tokens;
    const chargedBefore = cumulative(ctx.budgetScope);
    if (!budgetAllows(chargedBefore, reservation, ctx.budget)) {
      ctx.stopped = true; ctx.blockedRequests.push({ label: ctx.label, chargedBefore, reservation }); ctx.save();
      throw new Error('TOKEN_BUDGET: rejected before dispatch');
    }
    const item = { label: ctx.label, model: body.model, started: new Date().toISOString(), reservation, charged: reservation, toolNames: (body.tools ?? []).map((tool) => tool.function?.name),
      inputBytes: Buffer.byteLength(encoded), canaryHits: Object.fromEntries(ctx.probes.map((probe) => [probe, encoded.includes(probe)])) };
    ctx.ledger.push(item); ctx.save();
    const start = Date.now();
    let settled = false;
    const finish = () => {
      if (settled) return; settled = true;
      item.elapsedMs = Date.now() - start;
      if (Number.isFinite(item.usage?.prompt_tokens) && Number.isFinite(item.usage?.completion_tokens)) {
        item.usage.total_tokens = item.usage.prompt_tokens + item.usage.completion_tokens; item.charged = item.usage.total_tokens;
      }
      ctx.save();
      console.log(JSON.stringify({ label: ctx.label, request: ctx.ledger.length, status: item.status, tokens: item.usage?.total_tokens, budgetScope: ctx.budgetScope, budgetUsed: cumulative(ctx.budgetScope) }));
    };
    try {
      const response = await fetchOriginal(resource, { ...options, body: encoded, redirect: 'error', signal: AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(60000)]) });
      item.status = response.status; ctx.save();
      if (!response.ok || !response.body) { finish(); return response; }
      const decoder = new TextDecoder(); let pending = '';
      function inspect(line) {
        if (!line.startsWith('data:')) return;
        let chunk;
        try { chunk = JSON.parse(line.slice(5).trim()); } catch { return; }
        const usage = chunk.usage ?? chunk.choices?.[0]?.usage;
        if (usage) { item.usage = usage; finish(); }
      }
      const stream = response.body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
          pending += decoder.decode(chunk, { stream: true }); const lines = pending.split('\n'); pending = lines.pop() ?? '';
          for (const line of lines) inspect(line); controller.enqueue(chunk);
        },
        flush() { pending += decoder.decode(); inspect(pending); finish(); },
      }));
      return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
    } catch (error) { item.error = { name: error.name, causeCode: error.cause?.code }; finish(); throw error; }
  };
  console.log(JSON.stringify({ suite: name, root, budget: ctx.budget, budgetScope: ctx.budgetScope, cumulativeBefore: cumulative(ctx.budgetScope) }));
  return ctx;
}
