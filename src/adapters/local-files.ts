import { realpath, stat, readFile, readdir } from 'node:fs/promises';
import { resolve, relative, isAbsolute, extname, join } from 'node:path';
import { ApplicationError } from '../application/errors.ts';

export const inside=(root:string,file:string)=>{const rel=relative(root,file);return rel===''||(!rel.startsWith('..')&&!isAbsolute(rel));};
export async function existingPath(path: string, label = path): Promise<string> {
  try { return await realpath(path); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new ApplicationError('NOT_FOUND', '路径不存在：' + label);
    if (code === 'EACCES' || code === 'EPERM') throw new ApplicationError('FORBIDDEN', '系统拒绝访问路径：' + label);
    throw error;
  }
}
export async function resolvedFile(path: string, workspace: string): Promise<string> {
  return existingPath(isAbsolute(path) ? path : resolve(workspace, path), path);
}

export function boundedText(text: string, maxLength: number, truncated = false): { content: string; truncated?: true } {
  return { content: text.slice(0, maxLength), ...(truncated || text.length > maxLength ? { truncated: true } : {}) };
}
const textTypes=new Set(['.txt','.md','.json','.ts','.js','.py','.csv','.html','.css','.yaml','.yml','.xml','.toml','.ini','.sql','.mjs','.c','.cpp','.h','.java','.rs','.sh','.ps1','.log']);
export async function extract(file: string): Promise<{ text: string; path: string; truncated?: true }> {
  file = await existingPath(file);
  const info = await stat(file);
  if (!info.isFile() || info.size > 10 * 1024 * 1024) throw new ApplicationError('NOT_SUPPORTED', '只读取 10MB 以内的单个普通文件。');
  const ext = extname(file).toLowerCase();
  if (ext !== '.pdf' && !textTypes.has(ext)) throw new ApplicationError('NOT_SUPPORTED', '此文件类型不支持文本读取。');
  const data = await readFile(file);
  let text: string;
  try {
    if (ext === '.pdf') {
      const { PDFParse } = await import('pdf-parse');
      const parser = new PDFParse({ data: new Uint8Array(data) });
      try { text = (await parser.getText()).pages.map(page => page.text).join('\n'); }
      finally { await parser.destroy(); }
      if (!text.trim()) throw new ApplicationError('NOT_SUPPORTED', '此 PDF 无可提取正文。扫描件请提供页面截图或经 OCR 的文本。');
    } else {
      text = new TextDecoder('utf-8', { fatal: true }).decode(data);
      if (data.includes(0)) throw new ApplicationError('NOT_SUPPORTED', '检测到二进制数据，无法按文本读取。');
    }
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw new ApplicationError('INVALID_INPUT', '文件格式解析失败（' + ext + '）：' + file);
  }
  const { content, truncated } = boundedText(text, 100000);
  return { path: file, text: content, ...(truncated ? { truncated } : {}) };
}

export async function tree(workspace: string, directory: string, include?: (path: string, entry: string) => Promise<boolean>) {
  const root = await existingPath(workspace), target = await resolvedFile(directory, root);
  if (!inside(root, target)) throw new ApplicationError('FORBIDDEN', '目录位于工作区外。');
  if (!(await stat(target)).isDirectory()) throw new ApplicationError('INVALID_INPUT', '请求路径不是目录：' + directory);
  const entries = await readdir(target, { withFileTypes: true });
  const visible: Array<{ name: string; directory: boolean }> = [];
  for (const entry of entries.slice(0, 1000)) {
    const actual = await realpath(join(target, entry.name)).catch(() => undefined);
    if (actual && inside(root, actual) && (!include || await include(actual, entry.name))) {
      visible.push({ name: entry.name, directory: entry.isDirectory() });
    }
  }
  return { entries: visible, truncated: entries.length > 1000 };
}
