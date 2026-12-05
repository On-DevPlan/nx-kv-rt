// 条目正文的 md 渲染：marked 解析 + 轻量加固。
// 条目可能来自其他共享者，innerHTML 前剥掉 script/style、on* 属性与 javascript: 链接；
// 这是展示面（本机面板），不是安全边界，够用即可。
import { marked } from 'marked';

marked.setOptions({ breaks: true, gfm: true });

export function renderMd(text: string, rtBase = ''): string {
  const raw = String(text || '');
  // 相对 /images/<id> 在插件面板（另一个端口）解析不到，改写成 rt 绝对地址。
  const text2 = rtBase
    ? raw.replace(/(!\[[^\]]*\]\()\s*(\/images\/[^)\s]+)\s*\)/g, `$1${rtBase}$2)`)
    : raw;
  const html = marked.parse(text2, { async: false }) as string;
  return html
    .replace(/<\s*(script|style|iframe|object|embed)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed)[^>]*\/?>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*("|')\s*javascript:[^"']*\2/gi, '$1="#"');
}
