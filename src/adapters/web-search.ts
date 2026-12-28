import { ApplicationError } from '../application/errors.ts';

export type SearchProvider = 'none' | 'exa' | 'tavily' | 'bocha' | 'searxng';

export interface SearchSettings {
  provider: SearchProvider;
  baseUrl?: string;
}

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
  publishedDate?: string;
}

export interface WebSearchResult {
  provider: Exclude<SearchProvider, 'none'>;
  query: string;
  results: SearchHit[];
}

const PRIVATE_HOST = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|::1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|.*\.local)$/i;

export function validatePublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ApplicationError('INVALID_INPUT', 'URL 格式无效。');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ApplicationError('INVALID_INPUT', '仅支持 http 或 https 链接。');
  }
  if (PRIVATE_HOST.test(url.hostname)) {
    throw new ApplicationError('FORBIDDEN', '禁止抓取本机或内网地址。');
  }
  return url;
}

function httpError(label: string, response: Response): ApplicationError {
  const status = response.status;
  const prefix = label + '失败（HTTP ' + status + '）';
  if (status === 401 || status === 403) {
    return new ApplicationError('FORBIDDEN', prefix + '：鉴权失败，请检查 API Key、访问权限或服务配置后再试。');
  }
  if (status === 404) return new ApplicationError('NOT_FOUND', prefix + '：资源或接口不存在，请核对地址。');
  if (status === 429) {
    const retryAfter = response.headers.get('Retry-After');
    return new ApplicationError('RUNTIME_ERROR', prefix + '：请求受限，建议稍后重试。' + (retryAfter ? ' Retry-After: ' + retryAfter : ''));
  }
  if (status >= 500 || status === 408) return new ApplicationError('RUNTIME_ERROR', prefix + '：上游服务异常或超时，建议稍后重试。');
  return new ApplicationError('INVALID_INPUT', prefix + '：请检查请求参数后再试。');
}

async function webRequest<T>(label: string, url: string | URL, init: RequestInit, timeout: number,
  external: AbortSignal | undefined, read: (response: Response) => Promise<T>): Promise<T> {
  const deadline = AbortSignal.timeout(timeout);
  const signal = external ? AbortSignal.any([external, deadline]) : deadline;
  let reading = false;
  try {
    signal.throwIfAborted();
    const response = await fetch(url, { ...init, signal });
    signal.throwIfAborted();
    if (!response.ok) throw httpError(label, response);
    reading = true;
    const result = await read(response);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    if (external?.aborted) throw new ApplicationError('CLOSED', label + '已取消。');
    if (deadline.aborted || (error instanceof Error && error.name === 'TimeoutError')) {
      throw new ApplicationError('RUNTIME_ERROR', label + '超时，建议稍后重试。');
    }
    if (error instanceof ApplicationError) throw error;
    if (reading) throw parseError(label);
    throw new ApplicationError('RUNTIME_ERROR', label + '网络请求失败，建议检查连接后重试。');
  }
}

function parseError(label: string): ApplicationError {
  return new ApplicationError('RUNTIME_ERROR', label + '响应解析失败，请检查上游服务与接口配置。');
}

type RawHit = Record<string, string | null | undefined> & { url: string };

function searchItems(value: unknown, label: string, fields: string[]): RawHit[] {
  if (!Array.isArray(value) || value.some(item => !item || typeof item.url !== 'string' || !item.url.trim()
    || fields.some(field => item[field] != null && typeof item[field] !== 'string'))) {
    throw parseError(label);
  }
  return value as RawHit[];
}

function formatHit(hit: RawHit, title: string | null | undefined, text: string, publishedDate?: string | null): SearchHit {
  return {
    title: title?.trim() || hit.url,
    url: hit.url,
    snippet: text.replace(/\s+/g, ' ').trim().slice(0, 1200),
    ...(publishedDate ? { publishedDate } : {}),
  };
}

export async function runWebSearch(
  provider: Exclude<SearchProvider, 'none'>,
  query: string,
  options: { apiKey?: string; baseUrl?: string; count?: number; signal?: AbortSignal } = {},
): Promise<WebSearchResult> {
  const q = query.trim();
  if (!q) throw new ApplicationError('INVALID_INPUT', '搜索关键词不能为空。');
  const count = Math.max(1, Math.min(10, options.count ?? 5));
  const label = { exa: 'Exa 搜索', tavily: 'Tavily 搜索', bocha: '博查搜索', searxng: 'SearXNG 搜索' }[provider];
  const json = (url: URL | string, init: RequestInit) => webRequest(label, url, init, 20000, options.signal, res => res.json());
  const post = (url: string, body: object, headers?: Record<string, string>) => json(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  let results: SearchHit[];

  if (provider === 'searxng') {
    const base = options.baseUrl?.trim();
    if (!base) throw new ApplicationError('MODEL_NOT_CONFIGURED', '未配置 SearXNG 服务地址，请在设置页填写。');
    let url: URL;
    try { url = new URL('/search', base); }
    catch { throw new ApplicationError('INVALID_INPUT', 'SearXNG 服务地址格式无效。'); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ApplicationError('INVALID_INPUT', 'SearXNG 仅支持 http 或 https 地址。');
    url.searchParams.set('q', q);
    url.searchParams.set('format', 'json');
    const data = await json(url, { headers: { Accept: 'application/json' } }) as { results?: unknown } | null;
    results = searchItems(data?.results, label, ['title', 'content', 'publishedDate']).slice(0, count)
      .map(hit => formatHit(hit, hit.title, hit.content ?? '', hit.publishedDate));
  } else {
    const key = options.apiKey?.trim();
    if (!key) throw new ApplicationError('MODEL_NOT_CONFIGURED', '未配置 ' + label + ' API Key，请在设置页填写。');
    const base = { exa: 'https://api.exa.ai', tavily: 'https://api.tavily.com', bocha: 'https://api.bochaai.com' }[provider];
    const endpoint = (options.baseUrl?.trim() || base).replace(/\/+$/, '');
    if (provider === 'exa') {
      const data = await post(endpoint + '/search', {
        query: q, numResults: count, type: 'auto', contents: { text: { maxCharacters: 1500 } },
      }, { 'x-api-key': key }) as { results?: unknown } | null;
      results = searchItems(data?.results, label, ['title', 'text', 'publishedDate']).slice(0, count)
        .map(hit => formatHit(hit, hit.title, hit.text ?? '', hit.publishedDate));
    } else if (provider === 'tavily') {
      const data = await post(endpoint + '/search', {
        api_key: key, query: q, max_results: count, search_depth: 'basic', include_answer: false,
      }) as { results?: unknown } | null;
      results = searchItems(data?.results, label, ['title', 'content', 'published_date']).slice(0, count)
        .map(hit => formatHit(hit, hit.title, hit.content ?? '', hit.published_date));
    } else {
      const data = await post(endpoint + '/v1/web-search', {
        query: q, count, summary: true,
      }, { Authorization: 'Bearer ' + key }) as { data?: { webPages?: { value?: unknown } } } | null;
      results = searchItems(data?.data?.webPages?.value, label, ['name', 'summary', 'snippet', 'datePublished']).slice(0, count)
        .map(hit => formatHit(hit, hit.name, hit.summary || hit.snippet || '', hit.datePublished));
    }
  }
  return { provider, query: q, results };
}

function htmlToReadableText(html: string): { title: string; content: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';
  const cleaned = html
    .replace(/<(script|style|noscript|svg|nav|footer|aside|iframe)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/tr|\/blockquote)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return { title, content: cleaned.slice(0, 24000) };
}

export async function runWebFetch(rawUrl: string, signal?: AbortSignal): Promise<{ url: string; title: string; content: string }> {
  const url = validatePublicUrl(rawUrl);
  return webRequest('网页抓取', url, {
    headers: { 'User-Agent': 'Knowgent/0.1 (+https://github.com/rider-amazon/Knowgent)', Accept: 'text/html,text/plain,application/json;q=0.9' },
    redirect: 'follow',
  }, 15000, signal, async response => {
    const contentType = response.headers.get('content-type') ?? '';
    if (!/^(text\/|application\/json|application\/xml|application\/xhtml)/i.test(contentType)) {
      throw new ApplicationError('NOT_SUPPORTED', '不支持抓取此内容类型：' + (contentType || 'unknown'));
    }
    const text = await response.text();
    if (/^application\/json/i.test(contentType)) JSON.parse(text);
    const address = response.url || url.toString();
    if (/text\/html|application\/xhtml/i.test(contentType)) {
      return { url: address, ...htmlToReadableText(text.slice(0, 1024 * 1024)) };
    }
    return { url: address, title: '', content: text.slice(0, 24000) };
  });
}
