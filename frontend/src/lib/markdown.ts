// Markdown 渲染：marked 解析 + DOMPurify 消毒。AI 助手的回复用它排版。
import DOMPurify from 'dompurify';
import { marked } from 'marked';

marked.setOptions({ gfm: true, breaks: true });

/** 把 AI 回复的 Markdown 转成可安全插入页面的 HTML。 */
export function renderMarkdown(text: string): string {
  return DOMPurify.sanitize(marked.parse(text, { async: false }));
}
