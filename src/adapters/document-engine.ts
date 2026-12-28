import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { ApplicationError } from '../application/errors.ts';

import { boundedText, existingPath } from './local-files.ts';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};
const TEXT_EXTS = new Set([
  '.txt', '.md', '.markdown', '.json', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.html', '.css', '.yaml', '.yml', '.xml', '.toml', '.ini', '.sql',
  '.c', '.cpp', '.h', '.hpp', '.java', '.rs', '.go', '.sh', '.ps1', '.log',
]);
const SHEET_EXTS = new Set(['.xlsx', '.xls', '.ods', '.csv']);

export type DocumentKind = 'pdf' | 'docx' | 'sheet' | 'pptx' | 'image' | 'text';

export function detectDocumentKind(filePath: string): DocumentKind | null {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext === '.docx') return 'docx';
  if (SHEET_EXTS.has(ext)) return 'sheet';
  if (ext === '.pptx') return 'pptx';
  if (IMAGE_MIME[ext]) return 'image';
  if (TEXT_EXTS.has(ext)) return 'text';
  return null;
}

interface ParsedPdf {
  kind: 'pdf';
  pages: string[];
  outline: Array<{ title: string; page?: number }>;
  truncated?: boolean;
}
interface ParsedDocx {
  kind: 'docx';
  paragraphs: string[];
  headings: Array<{ index: number; text: string }>;
  truncated?: boolean;
  html: string;
}
interface SheetMerge {
  sr: number;
  sc: number;
  er: number;
  ec: number;
}
interface ParsedSheetData {
  name: string;
  rows: string[][];
  merges: SheetMerge[];
  colWidths: number[];
}
interface ParsedSheet {
  kind: 'sheet';
  sheets: ParsedSheetData[];
}
export interface SlideItem {
  index: number;
  title: string;
  body: string;
  notes: string;
}
interface ParsedPptx {
  kind: 'pptx';
  slides: SlideItem[];
}
interface ParsedText {
  kind: 'text';
  lines: string[];
  headings: Array<{ line: number; text: string }>;
  truncated?: boolean;
}
interface ParsedImage {
  kind: 'image';
  mime: string;
  size: number;
}
type ParsedDocument = ParsedPdf | ParsedDocx | ParsedSheet | ParsedPptx | ParsedText | ParsedImage;

interface CacheEntry {
  key: string;
  doc: ParsedDocument;
}
const cache = new Map<string, CacheEntry>();
const MAX_CACHE = 24;

function getCached(file: string, key: string): ParsedDocument | undefined {
  const hit = cache.get(file);
  if (hit && hit.key === key) {
    cache.delete(file);
    cache.set(file, hit);
    return hit.doc;
  }
  return undefined;
}
function setCached(file: string, key: string, doc: ParsedDocument): void {
  if (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(file, { key, doc });
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function extractXmlTextRuns(xml: string): string[] {
  const paragraphs: string[] = [];
  const pMatches = xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g);
  for (const pm of pMatches) {
    const runs: string[] = [];
    for (const tm of pm[1].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)) {
      runs.push(decodeXmlEntities(tm[1]));
    }
    const line = runs.join('').trim();
    if (line) paragraphs.push(line);
  }
  return paragraphs;
}

async function parsePdf(buf: Buffer): Promise<ParsedPdf> {
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: new Uint8Array(buf) });
  let pages: string[] = [];
  try {
    const result = await parser.getText();
    pages = result.pages.map((p) => p.text ?? '');
  } finally {
    await parser.destroy();
  }
  let truncated = false;
  const outline: Array<{ title: string; page?: number }> = [];
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), useSystemFonts: true, disableFontFace: true }).promise;
    try {
      const rawOutline = await doc.getOutline();
      const flatten = async (items: typeof rawOutline, depth = 0) => {
        if (!items) return;
        for (const item of items) {
          if (outline.length >= 60) { truncated = true; return; }
          let page: number | undefined;
          try {
            const dest = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest;
            if (Array.isArray(dest) && dest[0]) {
              const idx = await doc.getPageIndex(dest[0] as never);
              page = idx + 1;
            }
          } catch { /* ignore unresolvable outline dest */ }
          outline.push({ title: `${'  '.repeat(Math.min(depth, 3))}${item.title}`, ...(page ? { page } : {}) });
          if (item.items?.length) await flatten(item.items, depth + 1);
        }
      };
      await flatten(rawOutline);
    } finally {
      await doc.destroy();
    }
  } catch { /* outline extraction is best-effort */ }
  return { kind: 'pdf', pages, outline, truncated };
}

async function parseDocx(buf: Buffer): Promise<ParsedDocx> {
  const mammoth = await import('mammoth');
  const [rawRes, htmlRes] = await Promise.all([
    mammoth.extractRawText({ buffer: buf }),
    mammoth.convertToHtml({ buffer: buf }),
  ]);
  const paragraphs = rawRes.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const headings: Array<{ index: number; text: string }> = [];
  const headingMatches = htmlRes.value.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi);
  for (const m of headingMatches) {
    const text = decodeXmlEntities(m[2].replace(/<[^>]+>/g, '')).trim();
    if (!text) continue;
    const idx = paragraphs.findIndex((p) => p === text || p.includes(text));
    headings.push({ index: idx >= 0 ? idx + 1 : headings.length + 1, text });
    if (headings.length > 60) break;
  }
  return { kind: 'docx', paragraphs, headings: headings.slice(0, 60), truncated: headings.length > 60, html: htmlRes.value };
}

async function parseSheet(buf: Buffer, ext: string): Promise<ParsedSheet> {
  const XLSX = await import('xlsx');
  const wb = ext === '.csv'
    ? XLSX.read(buf.toString('utf8'), { type: 'string' })
    : XLSX.read(buf, { type: 'buffer' });
  const sheets: ParsedSheetData[] = wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name];
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });
    const rows = aoa.map((row) => Array.isArray(row) ? row.map((cell) => String(cell ?? '')) : []);
    const merges: SheetMerge[] = (ws['!merges'] ?? []).map((m) => ({
      sr: m.s.r, sc: m.s.c, er: m.e.r, ec: m.e.c,
    }));
    const colWidths: number[] = (ws['!cols'] ?? []).map((c) => {
      if (!c) return 0;
      if (typeof c.wpx === 'number') return Math.max(48, Math.min(360, Math.round(c.wpx)));
      if (typeof c.wch === 'number') return Math.max(48, Math.min(360, Math.round(c.wch * 8.5 + 16)));
      return 0;
    });
    return { name, rows, merges, colWidths };
  });
  return { kind: 'sheet', sheets };
}

async function parsePptx(buf: Buffer): Promise<ParsedPptx> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(buf);
  const slideEntries = Object.keys(zip.files)
    .map((name) => ({ name, m: name.match(/^ppt\/slides\/slide(\d+)\.xml$/i) }))
    .filter((x): x is { name: string; m: RegExpMatchArray } => Boolean(x.m))
    .sort((a, b) => Number(a.m[1]) - Number(b.m[1]));

  if (!slideEntries.length) throw new Error('PPTX 无幻灯片。');
  const slides: SlideItem[] = [];
  for (const entry of slideEntries) {
    const num = Number(entry.m[1]);
    const xml = await zip.files[entry.name].async('string');
    const paras = extractXmlTextRuns(xml);
    const title = paras[0] ?? `Slide ${num}`;
    const body = paras.slice(1).join('\n');
    let notes = '';
    const noteFile = zip.files[`ppt/notesSlides/notesSlide${num}.xml`];
    if (noteFile) {
      const noteXml = await noteFile.async('string');
      notes = extractXmlTextRuns(noteXml).filter((l) => !/^\d+$/.test(l)).join('\n');
    }
    slides.push({ index: slides.length + 1, title, body, notes });
  }
  return { kind: 'pptx', slides };
}

async function loadDocument(file: string): Promise<{ doc: ParsedDocument; size: number }> {
  const st = await stat(await existingPath(file));
  if (!st.isFile() || st.size > MAX_FILE_BYTES) {
    throw new ApplicationError('NOT_SUPPORTED', '仅支持 20MB 以内的单个普通文件。');
  }
  const kind = detectDocumentKind(file);
  if (!kind) {
    throw new ApplicationError('NOT_SUPPORTED', `暂不支持解析此文件类型：${extname(file) || basename(file)}`);
  }
  const key = `${st.mtimeMs}:${st.size}`;
  const cached = getCached(file, key);
  if (cached) return { doc: cached, size: st.size };

  let doc: ParsedDocument;
  if (kind === 'image') {
    doc = { kind: 'image', mime: IMAGE_MIME[extname(file).toLowerCase()], size: st.size };
  } else {
    const buf = await readFile(file);
    try {
      if (kind === 'pdf') doc = await parsePdf(buf);
      else if (kind === 'docx') doc = await parseDocx(buf);
      else if (kind === 'sheet') doc = await parseSheet(buf, extname(file).toLowerCase());
      else if (kind === 'pptx') doc = await parsePptx(buf);
      else {
        if (buf.includes(0)) throw new ApplicationError('NOT_SUPPORTED', '检测到二进制数据，无法按文本读取。');
        const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
        const lines = text.split(/\r?\n/);
        const headings: Array<{ line: number; text: string }> = [];
        let truncated = false;
        for (let i = 0; i < lines.length; i++) {
          const t = lines[i].trim();
          if (/^#{1,6}\s+/.test(t) || /^(export\s+)?(async\s+)?(function|class|interface|type|def)\s+\w+/.test(t)) {
            if (headings.length === 50) { truncated = true; break; }
            if (t.length > 120) truncated = true;
            headings.push({ line: i + 1, text: t.slice(0, 120) });
          }
        }
        doc = { kind: 'text', lines, headings, truncated };
      }
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw new ApplicationError('INVALID_INPUT', '文档格式解析失败（' + kind + '）：' + file);
    }
  }
  setCached(file, key, doc);
  return { doc, size: st.size };
}

function rangeError(field: string, requested: unknown, total: number): never {
  const valid = total ? '1–' + total : '无（文档为空）';
  throw new ApplicationError('INVALID_INPUT', field + ' 请求范围 ' + JSON.stringify(requested) + ' 无效；有效范围 ' + valid + '。');
}

function readIndices(field: string, spec: string | undefined, total: number, defaultCount: number, maxCount: number) {
  if (spec === undefined) {
    return { indices: Array.from({ length: Math.min(total, defaultCount) }, (_, i) => i + 1), truncated: total > defaultCount };
  }
  if (typeof spec !== 'string') rangeError(field, spec, total);
  const indices = new Set<number>();
  for (const part of spec.split(',')) {
    const match = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!match) rangeError(field, spec, total);
    const start = Number(match[1]), end = Number(match[2] ?? match[1]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > total) {
      rangeError(field, spec, total);
    }
    for (let i = start; i <= end && indices.size <= maxCount; i++) indices.add(i);
  }
  return { indices: [...indices].sort((x, y) => x - y).slice(0, maxCount), truncated: indices.size > maxCount };
}

function readRange(field: string, first: number | undefined, last: number | undefined, total: number, defaultCount: number, maxCount: number) {
  const start = first ?? 1;
  const requestedEnd = last ?? Math.min(total, start + defaultCount - 1);
  const requested = [first ?? '默认起点', last ?? '默认终点'];
  if (!(total === 0 && first === undefined && last === undefined) &&
    (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || start < 1 || start > requestedEnd || requestedEnd > total)) {
    rangeError(field, requested, total);
  }
  const end = Math.min(requestedEnd, start + maxCount - 1);
  return { start, end, truncated: end < requestedEnd || (last === undefined && end < total) };
}

function makeSnippet(text: string, query: string): string {
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return text.slice(0, 160);
  const start = Math.max(0, idx - 60);
  const end = Math.min(text.length, idx + query.length + 100);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ')}${end < text.length ? '…' : ''}`;
}

export async function documentInfo(file: string): Promise<Record<string, unknown>> {
  const { doc, size } = await loadDocument(file);
  const base = { path: file, name: basename(file), kind: doc.kind, size };
  switch (doc.kind) {
    case 'pdf': {
      const hasText = doc.pages.some((p) => p.trim().length > 0);
      return { ...base, totalPages: doc.pages.length, hasExtractableText: hasText, outline: doc.outline, ...(doc.truncated ? { truncated: true } : {}) };
    }
    case 'docx':
      return { ...base, totalParagraphs: doc.paragraphs.length, headings: doc.headings, ...(doc.truncated ? { truncated: true } : {}) };
    case 'sheet':
      return {
        ...base,
        ...(doc.sheets.some(s => (s.rows[0]?.length ?? 0) > 20) ? { truncated: true } : {}),
        sheets: doc.sheets.map((s) => ({
          name: s.name,
          totalRows: s.rows.length,
          totalCols: s.rows.reduce((m, r) => Math.max(m, r.length), 0),
          headers: (s.rows[0] ?? []).slice(0, 20),
        })),
      };
    case 'pptx':
      return {
        ...base,
        totalSlides: doc.slides.length,
        slides: doc.slides.map((s) => ({ slide: s.index, title: s.title.slice(0, 100) })),
        ...(doc.slides.some(slide => slide.title.length > 100) ? { truncated: true } : {}),
      };
    case 'image':
      return { ...base, mime: doc.mime, hint: '图片文件请使用 document_view 查看图像内容。' };
    case 'text':
      return { ...base, totalLines: doc.lines.length, outline: doc.headings, ...(doc.truncated ? { truncated: true } : {}) };
  }
}

export async function documentSearch(file: string, query: string, maxHits = 20): Promise<Record<string, unknown>> {
  const q = query.trim();
  if (!q) throw new ApplicationError('INVALID_INPUT', '检索关键词不能为空。');
  const limit = Math.max(1, Math.min(50, maxHits));
  const { doc } = await loadDocument(file);
  const needle = q.toLowerCase();
  const hits: Array<Record<string, unknown>> = [];

  switch (doc.kind) {
    case 'pdf':
      for (let i = 0; i < doc.pages.length && hits.length <= limit; i++) {
        if (doc.pages[i].toLowerCase().includes(needle)) {
          hits.push({ page: i + 1, snippet: makeSnippet(doc.pages[i], q) });
        }
      }
      break;
    case 'docx':
      for (let i = 0; i < doc.paragraphs.length && hits.length <= limit; i++) {
        if (doc.paragraphs[i].toLowerCase().includes(needle)) {
          hits.push({ paragraph: i + 1, snippet: makeSnippet(doc.paragraphs[i], q) });
        }
      }
      break;
    case 'sheet':
      for (const s of doc.sheets) {
        if (hits.length > limit) break;
        for (let r = 0; r < s.rows.length && hits.length <= limit; r++) {
          const line = s.rows[r].join(' | ');
          if (line.toLowerCase().includes(needle)) {
            hits.push({ sheet: s.name, row: r + 1, snippet: makeSnippet(line, q) });
          }
        }
      }
      break;
    case 'pptx':
      for (const s of doc.slides) {
        if (hits.length > limit) break;
        const combined = `${s.title}\n${s.body}\n${s.notes}`;
        if (combined.toLowerCase().includes(needle)) {
          hits.push({ slide: s.index, title: s.title, snippet: makeSnippet(combined, q) });
        }
      }
      break;
    case 'text':
      for (let i = 0; i < doc.lines.length && hits.length <= limit; i++) {
        if (doc.lines[i].toLowerCase().includes(needle)) {
          hits.push({ line: i + 1, snippet: makeSnippet(doc.lines[i], q) });
        }
      }
      break;
    case 'image':
      return { path: file, kind: 'image', query: q, hits: [], note: '图片文件不支持文本检索，请使用 document_view 直接查看。' };
  }
  return { path: file, kind: doc.kind, query: q, totalHits: Math.min(hits.length, limit), hits: hits.slice(0, limit), ...(hits.length > limit ? { truncated: true } : {}) };
}

export interface DocumentReadOptions {
  pages?: string;
  slides?: string;
  sheet?: string;
  startRow?: number;
  endRow?: number;
  startLine?: number;
  endLine?: number;
  startParagraph?: number;
  endParagraph?: number;
}

function rowsToMarkdownTable(rows: string[][], startRowIndex: number): string {
  if (!rows.length) return '（空表）';
  const colCount = Math.min(20, rows.reduce((m, r) => Math.max(m, r.length), 0));
  if (!colCount) return '（空表）';
  const esc = (v: string) => v.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').slice(0, 120);
  const lines: string[] = [];
  const header = Array.from({ length: colCount }, (_, c) => esc(rows[0][c] ?? '') || `Col${c + 1}`);
  lines.push(`| 行号 | ${header.join(' | ')} |`);
  lines.push(`| --- | ${header.map(() => '---').join(' | ')} |`);
  for (let i = 1; i < rows.length; i++) {
    const cells = Array.from({ length: colCount }, (_, c) => esc(rows[i][c] ?? ''));
    lines.push(`| ${startRowIndex + i} | ${cells.join(' | ')} |`);
  }
  return lines.join('\n');
}

const readFields: Record<DocumentKind, readonly string[]> = {
  pdf: ['pages'], pptx: ['slides', 'pages'], sheet: ['sheet', 'startRow', 'endRow'],
  docx: ['startParagraph', 'endParagraph'], text: ['startLine', 'endLine'], image: [],
};

export async function documentRead(file: string, opts: DocumentReadOptions = {}): Promise<Record<string, unknown>> {
  const { doc } = await loadDocument(file);
  for (const [field, value] of Object.entries(opts)) {
    if (value !== undefined && !readFields[doc.kind].includes(field)) {
      throw new ApplicationError('INVALID_INPUT', `${doc.kind} 不支持范围参数 ${field}=${JSON.stringify(value)}；可用参数：${readFields[doc.kind].join(', ') || '无'}。`);
    }
  }
  switch (doc.kind) {
    case 'pdf': {
      const { indices, truncated } = readIndices('pages', opts.pages, doc.pages.length, 5, 15);
      const allEmpty = indices.every(page => !doc.pages[page - 1].trim());
      const content = allEmpty ? '（所选页面无可提取正文。扫描件请提供页面截图或经 OCR 的文本。）'
        : indices.map(page => `[Page ${page}/${doc.pages.length}]\n${doc.pages[page - 1]}`).join('\n\n');
      return { path: file, kind: 'pdf', totalPages: doc.pages.length, pages: indices, ...boundedText(content, 80000, truncated) };
    }
    case 'docx': {
      const { start, end, truncated } = readRange('段落', opts.startParagraph, opts.endParagraph, doc.paragraphs.length, 120, 250);
      const content = doc.paragraphs.slice(start - 1, end).map((p, i) => `[P${start + i}] ${p}`).join('\n');
      return { path: file, kind: 'docx', totalParagraphs: doc.paragraphs.length, range: `${start}-${end}`, ...boundedText(content, 80000, truncated) };
    }
    case 'sheet': {
      const target = opts.sheet === undefined ? doc.sheets[0] : doc.sheets.find(s => s.name === opts.sheet);
      if (!target) throw new ApplicationError('NOT_FOUND', `未找到工作表 ${JSON.stringify(opts.sheet)}；有效工作表：${doc.sheets.map(sheet => sheet.name).join(', ') || '无'}。`);
      const { start, end, truncated } = readRange('行号', opts.startRow, opts.endRow, target.rows.length, 100, 200);
      const rows = target.rows.slice(start - 1, end);
      const body = start === 1 ? rows : [target.rows[0] ?? [], ...rows];
      const content = rowsToMarkdownTable(body, start === 1 ? 1 : start - 1);
      const cellTruncated = body.some(row => row.length > 20 || row.some(cell => cell.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').length > 120));
      return { path: file, kind: 'sheet', sheet: target.name, totalRows: target.rows.length, range: `${start}-${end}`, ...boundedText(content, 80000, truncated || cellTruncated) };
    }
    case 'pptx': {
      if (opts.pages !== undefined && opts.slides !== undefined) {
        throw new ApplicationError('INVALID_INPUT', `同时指定 pages=${opts.pages} 与 slides=${opts.slides}；请选择一个参数，有效范围 1–${doc.slides.length}。`);
      }
      const { indices, truncated } = readIndices(opts.slides === undefined && opts.pages !== undefined ? 'pages' : 'slides', opts.slides ?? opts.pages, doc.slides.length, 10, 25);
      const content = indices.map(index => {
        const slide = doc.slides[index - 1];
        return `[Slide ${index}/${doc.slides.length}] ${slide.title}${slide.body ? `\n${slide.body}` : ''}${slide.notes ? `\n[备注] ${slide.notes}` : ''}`;
      }).join('\n\n');
      return { path: file, kind: 'pptx', totalSlides: doc.slides.length, slides: indices, ...boundedText(content, 80000, truncated) };
    }
    case 'text': {
      const { start, end, truncated } = readRange('行号', opts.startLine, opts.endLine, doc.lines.length, 300, 500);
      const content = doc.lines.slice(start - 1, end).map((line, i) => `${start + i}: ${line}`).join('\n');
      return { path: file, kind: 'text', totalLines: doc.lines.length, range: `${start}-${end}`, ...boundedText(content, 80000, truncated) };
    }
    case 'image':
      return { path: file, kind: 'image', hint: '图片请使用 document_view 直接查看视觉内容。' };
  }
}

export async function documentView(file: string, opts: { page?: number; slide?: number } = {}): Promise<{ text: string; image?: { data: string; mimeType: string } }> {
  const { doc } = await loadDocument(file);
  if (doc.kind === 'pdf') {
    if (opts.slide !== undefined) rangeError('PDF 仅支持 page；slide', opts.slide, doc.pages.length);
    const page = opts.page ?? 1;
    if (!Number.isInteger(page) || page < 1 || page > doc.pages.length) rangeError('page', page, doc.pages.length);
    const content = doc.pages[page - 1];
    return { text: JSON.stringify({
      path: file, kind: 'pdf', page, totalPages: doc.pages.length,
      note: content.trim() ? '此处提供 PDF 文本。' : '该页无可提取正文。扫描件请提供页面截图或经 OCR 的文本。',
      ...boundedText(content, 30000),
    }) };
  }

  if (doc.kind === 'pptx') {
    if (opts.page !== undefined && opts.slide !== undefined) rangeError('请只指定 page 或 slide', [opts.page, opts.slide], doc.slides.length);
    const page = opts.slide ?? opts.page ?? 1;
    if (!Number.isInteger(page) || page < 1 || page > doc.slides.length) rangeError('slide', page, doc.slides.length);
    const { title, body, notes } = doc.slides[page - 1];
    const { content: clippedBody, truncated: bodyTruncated } = boundedText(body, 30000);
    const { content: clippedNotes, truncated: notesTruncated } = boundedText(notes, 30000 - clippedBody.length);
    return { text: JSON.stringify({ path: file, kind: 'pptx', slide: page, totalSlides: doc.slides.length,
      title, body: clippedBody, notes: clippedNotes, ...(bodyTruncated || notesTruncated ? { truncated: true } : {}) }) };
  }

  if (opts.page !== undefined || opts.slide !== undefined) {
    throw new ApplicationError('INVALID_INPUT', `${doc.kind} 没有可查看的页或幻灯片；请求参数 ${JSON.stringify(opts)}。`);
  }
  if (doc.kind === 'image') {
    const buf = await readFile(file);
    return {
      text: JSON.stringify({ path: file, kind: 'image', mimeType: doc.mime, size: doc.size }),
      image: { data: buf.toString('base64'), mimeType: doc.mime },
    };
  }
  return { text: JSON.stringify(await documentRead(file)) };
}

export async function previewDocument(file: string): Promise<Record<string, unknown>> {
  const st = await stat(file);
  if (!st.isFile() || st.size > MAX_FILE_BYTES) {
    throw new ApplicationError('NOT_SUPPORTED', '文件过大或不是普通文件。');
  }
  const kind = detectDocumentKind(file);
  if (!kind) throw new ApplicationError('NOT_SUPPORTED', '此类型暂不支持预览。');
  const ext = extname(file).toLowerCase();

  if (kind === 'image') {
    return { path: file, kind: 'image', mime: IMAGE_MIME[ext], base64: (await readFile(file)).toString('base64') };
  }
  if (kind === 'pdf') {
    return { path: file, kind: 'pdf', mime: 'application/pdf', base64: (await readFile(file)).toString('base64') };
  }
  if (kind === 'text') {
    return { path: file, kind: 'text', mime: 'text/plain', base64: (await readFile(file)).toString('base64') };
  }
  if (kind === 'docx') {
    return { path: file, kind: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', base64: (await readFile(file)).toString('base64') };
  }
  const { doc } = await loadDocument(file);
  if (doc.kind === 'sheet') {
    return {
      path: file,
      kind: 'sheet',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sheets: doc.sheets.map((s) => ({
        name: s.name,
        totalRows: s.rows.length,
        rows: s.rows.slice(0, 500).map((r) => r.slice(0, 50)),
        merges: s.merges.filter((m) => m.sr < 500 && m.sc < 50),
        colWidths: s.colWidths.slice(0, 50),
      })),
    };
  }
  if (doc.kind === 'pptx') {
    return {
      path: file,
      kind: 'slides',
      mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      base64: (await readFile(file)).toString('base64'),
      slides: doc.slides,
    };
  }
  throw new ApplicationError('NOT_SUPPORTED', '此类型暂不支持预览。');
}
