// Small Markdown → HTML converter, good enough for chat responses and safe to run on half-streamed text.
// All text is escaped; only http(s) and mailto links become anchors.

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const NUMBERED = /^(\s*)\d+[.)]\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}.*$/;
const RULE = /^(-{3,}|\*{3,}|_{3,})$/;

export function toHtml(md: string): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  let out = '';
  let para: string[] = [];
  let listTag: string | null = null;

  const flushPara = () => {
    if (para.length) out += `<p>${para.join('<br>')}</p>`;
    para = [];
  };
  const closeList = () => {
    if (listTag) out += `</${listTag}>`;
    listTag = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      flushPara();
      closeList();
      const lang = trimmed.substring(3).trim();
      const code: string[] = [];
      let j = i + 1;
      while (j < lines.length && !lines[j].trim().startsWith('```')) code.push(lines[j++]);
      out += '<div class="code"><div class="code-head">'
        + `<span class="lang">${esc(lang)}</span><button class="copy-code" title="Copy code">Copy</button></div>`
        + `<pre><code>${esc(code.join('\n'))}</code></pre></div>`;
      i = j;
      continue;
    }
    if (!trimmed) {
      flushPara();
      closeList();
      continue;
    }
    // Tables: header row followed by a |---| separator.
    if (trimmed.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flushPara();
      closeList();
      out += '<div class="table-wrap"><table><thead><tr>';
      for (const cell of cells(trimmed)) out += `<th>${inline(cell)}</th>`;
      out += '</tr></thead><tbody>';
      let j = i + 2;
      while (j < lines.length && lines[j].includes('|') && lines[j].trim()) {
        out += '<tr>';
        for (const cell of cells(lines[j].trim())) out += `<td>${inline(cell)}</td>`;
        out += '</tr>';
        j++;
      }
      out += '</tbody></table></div>';
      i = j - 1;
      continue;
    }
    let m = HEADING.exec(trimmed);
    if (m) {
      flushPara();
      closeList();
      const level = Math.min(m[1].length, 6);
      out += `<h${level}>${inline(m[2])}</h${level}>`;
      continue;
    }
    if (RULE.test(trimmed)) {
      flushPara();
      closeList();
      out += '<hr>';
      continue;
    }
    if (trimmed.startsWith('>')) {
      flushPara();
      closeList();
      out += `<blockquote>${inline(trimmed.substring(1).trim())}</blockquote>`;
      continue;
    }
    const bullet = BULLET.exec(line);
    m = bullet ?? NUMBERED.exec(line);
    if (m) {
      flushPara();
      const tag = bullet ? 'ul' : 'ol';
      if (tag !== listTag) {
        closeList();
        out += `<${tag}>`;
        listTag = tag;
      }
      const nested = m[1].length >= 2 ? ' class="nested"' : '';
      out += `<li${nested}>${inline(m[2])}</li>`;
      continue;
    }
    if (listTag && line.startsWith('  ')) { // continuation of a list item
      out += `<div class="cont">${inline(trimmed)}</div>`;
      continue;
    }
    closeList();
    para.push(inline(trimmed));
  }
  flushPara();
  closeList();
  return out;
}

function cells(row: string): string[] {
  let r = row;
  if (r.startsWith('|')) r = r.substring(1);
  if (r.endsWith('|')) r = r.substring(0, r.length - 1);
  return r.split('|').map(c => c.trim());
}

const INLINE_CODE = /`([^`]+)`/g;
const BOLD = /\*\*(.+?)\*\*|__(.+?)__/g;
const ITALIC = /(?<![*\w])\*(?!\s)(.+?)(?<!\s)\*(?![*\w])|(?<![_\w])_(?!\s)(.+?)(?<!\s)_(?![_\w])/g;
const STRIKE = /~~(.+?)~~/g;
const LINK = /\[([^\]]+)]\(([^)\s]+)\)/g;
const BARE_URL = /(^|[\s(])(https?:\/\/[^\s<)]*[^\s<).,;:!?])/g;

export function inline(text: string): string {
  // Pull code spans out first so their content isn't formatted.
  const codes: string[] = [];
  let s = text.replace(INLINE_CODE, (_, c: string) => `\u0000${codes.push(c) - 1}\u0000`);
  s = esc(s);
  const links: string[] = [];
  s = s.replace(LINK, (whole, label: string, href: string) => {
    if (!/^(https?:|mailto:)/i.test(href)) return whole;
    links.push(`<a href="${href}" title="${href}">${label}</a>`);
    return `\u0001${links.length - 1}\u0001`;
  });
  s = s.replace(BARE_URL, (_, pre: string, url: string) => {
    links.push(`<a href="${url}">${url}</a>`);
    return `${pre}\u0001${links.length - 1}\u0001`;
  });
  s = s.replace(BOLD, (_, a?: string, b?: string) => `<strong>${a ?? b}</strong>`);
  s = s.replace(ITALIC, (_, a?: string, b?: string) => `<em>${a ?? b}</em>`);
  s = s.replace(STRIKE, '<del>$1</del>');
  s = s.replace(/\u0001(\d+)\u0001/g, (_, k: string) => links[+k]);
  s = s.replace(/\u0000(\d+)\u0000/g, (_, k: string) => `<code>${esc(codes[+k])}</code>`);
  return s;
}

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
