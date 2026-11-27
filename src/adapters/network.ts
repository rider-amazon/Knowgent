import * as http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function windowsHttpsProxy(server: string): string | undefined {
  const parts = server.split(';').map(part => part.trim()).filter(Boolean);
  const https = parts.find(part => part.toLowerCase().startsWith('https='));
  const address = https ? https.slice(6) : parts.find(part => !part.includes('='));
  if (!address) return undefined;
  const normalized = address.includes('://') ? address : `http://${address}`;
  try {
    const url = new URL(normalized);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
  } catch { /* Ignore malformed Windows proxy entries. */ }
  return undefined;
}

export async function configureNetwork(): Promise<void> {
  const explicitProxy = process.env.https_proxy ?? process.env.HTTPS_PROXY;
  const fallbackProxy = process.env.all_proxy ?? process.env.ALL_PROXY;
  if (!explicitProxy && fallbackProxy && /^https?:\/\//i.test(fallbackProxy)) {
    process.env.HTTPS_PROXY = fallbackProxy;
  }
  if (!explicitProxy && !fallbackProxy && process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        "$p=Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'; @{enabled=($p.ProxyEnable -eq 1);server=$p.ProxyServer;pac=[bool]$p.AutoConfigURL} | ConvertTo-Json -Compress",
      ], { windowsHide: true, timeout: 5000, maxBuffer: 16384 });
      const settings = JSON.parse(stdout.replace(/^\uFEFF/, ''));
      if (settings.enabled && typeof settings.server === 'string') {
        const proxy = windowsHttpsProxy(settings.server);
        if (proxy) process.env.HTTPS_PROXY = proxy;
      }
      if (!process.env.HTTPS_PROXY && settings.pac) {
        console.warn('检测到 PAC 自动代理，请设置 HTTPS_PROXY 为代理软件的 HTTP 或混合端口。');
      }
    } catch {
      console.warn('读取 Windows 系统代理失败，可通过 HTTPS_PROXY 指定代理。');
    }
  }
  const proxyConfigured = ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY']
    .some(name => process.env[name]?.trim());
  if (proxyConfigured) {
    // Pi's dependencies can replace Node's startup dispatcher. Apply this after imports.
    if ('setGlobalProxyFromEnv' in http && typeof http.setGlobalProxyFromEnv === 'function') {
      http.setGlobalProxyFromEnv();
    } else {
      throw new Error('代理连接需要 Node.js 24.14.0 或更新版本。');
    }
  }
}
