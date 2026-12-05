// 条目正文的 md 渲染：marked 解析 + DOMPurify 白名单消毒（成熟库，不自己写正则）。
// 条目来自其他共享者，渲染结果直接进 innerHTML，必须按不可信 HTML 处理。
import DOMPurify from 'dompurify';
import { marked } from 'marked';

marked.setOptions({ breaks: true, gfm: true });

/** 只放行 http/https/mailto 与站内相对地址。 */
const ALLOWED_URI = /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;

export function renderMd(text: string, rtBase = ''): string {
  const raw = String(text || '');
  // 相对 /files、/images 在插件面板（另一个 origin）解析不到，改写成 devctr 绝对地址。
  const rewritten = rtBase
    ? raw.replace(/(!\[[^\]]*\]\()\s*(\/(?:files|images)\/[^)\s]+)\s*\)/g, `$1${rtBase}$2)`)
    : raw;
  const html = marked.parse(rewritten, { async: false }) as string;
  return DOMPurify.sanitize(html, {
    ALLOWED_URI_REGEXP: ALLOWED_URI,
    ADD_ATTR: ['target'],
    // 外链一律新窗口打开；DOMPurify 会保留我们允许的 target。
    FORBID_TAGS: ['style', 'form', 'input', 'button'],
  });
}