// Jira Cloud stores rich text as ADF (Atlassian Document Format). The factory writes markdown
// and agents read markdown, so this converts the small subset both need. Replacing the plan
// works on the ADF nodes themselves, so the author's images, mentions and panels survive.

import { PLAN_SECTIONS, planMarkdown, type PlanSections } from './adapter.ts';

export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: AdfNode[];
}
export interface AdfDoc extends AdfNode {
  type: 'doc';
  version: 1;
  content: AdfNode[];
}

function inline(text: string): AdfNode[] {
  const out: AdfNode[] = [];
  const token = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let at = 0;
  const plain = (s: string): void => {
    if (s) out.push({ type: 'text', text: s });
  };
  for (const m of text.matchAll(token)) {
    plain(text.slice(at, m.index));
    if (m[1] !== undefined) out.push({ type: 'text', text: m[1], marks: [{ type: 'code' }] });
    else if (m[2] !== undefined) out.push({ type: 'text', text: m[2], marks: [{ type: 'strong' }] });
    else out.push({ type: 'text', text: m[3], marks: [{ type: 'link', attrs: { href: m[4] } }] });
    at = m.index + m[0].length;
  }
  plain(text.slice(at));
  return out;
}

const paragraph = (text: string): AdfNode => ({ type: 'paragraph', content: inline(text) });
const ITEM = /^(\s*)(?:([-*+])|\d+[.)])\s+(.*)$/;

/** One list and everything indented under it. Returns the node and the next line to read. */
function list(lines: string[], start: number): [AdfNode, number] {
  const first = ITEM.exec(lines[start]) as RegExpExecArray;
  const indent = first[1].length;
  const items: AdfNode[] = [];
  let i = start;
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]);
    if (m && m[1].length === indent && !!m[2] === !!first[2]) {
      items.push({ type: 'listItem', content: [paragraph(m[3])] });
      i++;
    } else if (m && m[1].length > indent) {
      const [nested, next] = list(lines, i);
      items.at(-1)?.content?.push(nested);
      i = next;
    } else if (!m && /^\s+\S/.test(lines[i])) {
      items.at(-1)?.content?.push(paragraph(lines[i].trim()));
      i++;
    } else break;
  }
  return [{ type: first[2] ? 'bulletList' : 'orderedList', content: items }, i];
}

export function toAdf(markdown: string): AdfDoc {
  const content: AdfNode[] = [];
  const lines = markdown.split('\n');
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    const fence = /^\s*```(\S*)/.exec(line);
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (!line.trim()) i++;
    else if (fence) {
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      const text = code.join('\n');
      content.push({ type: 'codeBlock', ...(fence[1] && { attrs: { language: fence[1] } }), ...(text && { content: [{ type: 'text', text }] }) });
    } else if (heading) {
      content.push({ type: 'heading', attrs: { level: heading[1].length }, content: inline(heading[2]) });
      i++;
    } else if (ITEM.test(line)) {
      const [node, next] = list(lines, i);
      content.push(node);
      i = next;
    } else {
      content.push(paragraph(line.trim()));
      i++;
    }
  }
  return { type: 'doc', version: 1, content };
}

function inlineText(n: AdfNode): string {
  if (n.type === 'hardBreak') return '\n';
  if (n.type === 'mention' || n.type === 'emoji') return String(n.attrs?.text ?? '');
  if (n.type === 'inlineCard') return String(n.attrs?.url ?? '');
  if (n.type !== 'text') return (n.content ?? []).map(inlineText).join('');
  let t = n.text ?? '';
  for (const m of n.marks ?? []) {
    if (m.type === 'code') t = `\`${t}\``;
    else if (m.type === 'strong') t = `**${t}**`;
    else if (m.type === 'link') t = `[${t}](${String(m.attrs?.href ?? '')})`;
  }
  return t;
}

export function toMarkdown(node: AdfNode | null | undefined, indent = ''): string {
  if (!node) return '';
  const kids = node.content ?? [];
  switch (node.type) {
    case 'paragraph':
      return indent + kids.map(inlineText).join('');
    case 'heading':
      return `${'#'.repeat(Number(node.attrs?.level ?? 2))} ${kids.map(inlineText).join('')}`;
    case 'codeBlock':
      return `\`\`\`${String(node.attrs?.language ?? '')}\n${kids.map(inlineText).join('')}\n\`\`\``;
    case 'bulletList':
    case 'orderedList':
      return kids
        .map((item, i) => {
          const mark = node.type === 'bulletList' ? '- ' : `${i + 1}. `;
          const [head, ...rest] = item.content ?? [];
          return [`${indent}${mark}${toMarkdown(head).trim()}`, ...rest.map((r) => toMarkdown(r, `${indent}   `))].join('\n');
        })
        .join('\n');
    case 'taskList':
      return kids.map((t) => `${indent}- [${t.attrs?.state === 'DONE' ? 'x' : ' '}] ${(t.content ?? []).map(inlineText).join('')}`).join('\n');
    case 'table':
      return kids.map((row) => `| ${(row.content ?? []).map((c) => (c.content ?? []).map((x) => toMarkdown(x)).join(' ')).join(' | ')} |`).join('\n');
    case 'mediaSingle':
    case 'mediaGroup':
    case 'media':
      return `${indent}[attachment]`;
    default:
      return kids.length ? kids.map((k) => toMarkdown(k, indent)).join('\n\n') : inlineText(node);
  }
}

/** Replaces the factory's sections in an ADF description; every other node is kept as it is. */
export function replacePlanAdf(doc: AdfDoc | null, sections: PlanSections): AdfDoc {
  const owned = PLAN_SECTIONS.map((n) => n.toLowerCase());
  const kept: AdfNode[] = [];
  let skip = false;
  for (const n of doc?.content ?? []) {
    if (n.type === 'heading') {
      const level = Number(n.attrs?.level ?? 6);
      const name = (n.content ?? []).map((c) => c.text ?? '').join('').replace(/:/g, '').trim().toLowerCase();
      if (level <= 2) skip = owned.includes(name);
    }
    if (!skip) kept.push(n);
  }
  return { type: 'doc', version: 1, content: [...kept, ...toAdf(planMarkdown(sections)).content] };
}
