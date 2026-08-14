import type { JSX, ReactNode } from "react";

/**
 * A small, dependency-free Markdown renderer for assistant output.
 *
 * Assistant turns previously rendered as preformatted plain text, which meant a
 * model's headings, lists, tables, and fenced code all arrived as literal
 * asterisks and backticks. That is the single most visible thing separating
 * this from a finished product.
 *
 * Scope is deliberately the subset a chat model actually emits: headings,
 * lists, tables, blockquotes, rules, fenced and inline code, links, bold and
 * italic. It is not a CommonMark implementation and does not try to be — an
 * unsupported construct degrades to its literal text rather than breaking the
 * turn.
 *
 * Nothing here renders raw HTML. Input is model output, and a renderer that
 * passed HTML through would make a prompt injection into a script tag. Text is
 * only ever placed as React children, which escapes it.
 */

type Block =
  | { kind: "p"; text: string }
  | { kind: "h"; level: number; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] }
  | { kind: "quote"; text: string }
  | { kind: "code"; lang: string | null; text: string }
  | { kind: "table"; header: string[]; rows: string[][] }
  | { kind: "hr" };

export function renderMarkdown(source: string): ReactNode {
  return parseBlocks(source).map((block, i) => renderBlock(block, i));
}

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];

  const flush = () => {
    if (paragraph.length) {
      blocks.push({ kind: "p", text: paragraph.join("\n") });
      paragraph = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;

    // Fenced code. An unterminated fence runs to the end of the message, which
    // is what makes code render sanely while it is still streaming in.
    const fence = /^```\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      flush();
      const lang = fence[1] || null;
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) {
        body.push(lines[i]!);
        i++;
      }
      blocks.push({ kind: "code", lang, text: body.join("\n") });
      continue;
    }

    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
      flush();
      blocks.push({ kind: "hr" });
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({
        kind: "h",
        level: heading[1]!.length,
        text: heading[2]!.trim(),
      });
      continue;
    }

    // Table: a header row followed by a delimiter row.
    if (line.includes("|") && i + 1 < lines.length && isDelimiter(lines[i + 1]!)) {
      flush();
      const header = splitRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) {
        rows.push(splitRow(lines[i]!));
        i++;
      }
      i--;
      blocks.push({ kind: "table", header, rows });
      continue;
    }

    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flush();
      const ordered = Boolean(numbered);
      const items: string[] = [(bullet ?? numbered)![1]!];
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1]!;
        const nextItem = ordered
          ? /^\s*\d+[.)]\s+(.*)$/.exec(nextLine)
          : /^\s*[-*+]\s+(.*)$/.exec(nextLine);
        if (!nextItem) break;
        items.push(nextItem[1]!);
        i++;
      }
      blocks.push(ordered ? { kind: "ol", items } : { kind: "ul", items });
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      flush();
      const parts: string[] = [quote[1]!];
      while (i + 1 < lines.length && /^>\s?/.test(lines[i + 1]!)) {
        parts.push(lines[i + 1]!.replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ kind: "quote", text: parts.join("\n") });
      continue;
    }

    if (!line.trim()) {
      flush();
      continue;
    }

    paragraph.push(line);
  }

  flush();
  return blocks;
}

function isDelimiter(line: string): boolean {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
}

function splitRow(line: string): string[] {
  return line
    .replace(/^\s*\|/, "")
    .replace(/\|\s*$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function renderBlock(block: Block, key: number): ReactNode {
  switch (block.kind) {
    case "h": {
      const Tag = `h${Math.min(block.level, 4)}` as keyof JSX.IntrinsicElements;
      return <Tag key={key}>{inline(block.text)}</Tag>;
    }
    case "ul":
      return (
        <ul key={key}>
          {block.items.map((item, i) => (
            <li key={i}>{inline(item)}</li>
          ))}
        </ul>
      );
    case "ol":
      return (
        <ol key={key}>
          {block.items.map((item, i) => (
            <li key={i}>{inline(item)}</li>
          ))}
        </ol>
      );
    case "quote":
      return <blockquote key={key}>{inline(block.text)}</blockquote>;
    case "code":
      return (
        <pre key={key} data-lang={block.lang ?? undefined}>
          <code>{block.text}</code>
        </pre>
      );
    case "table":
      return (
        <table key={key}>
          <thead>
            <tr>
              {block.header.map((cell, i) => (
                <th key={i}>{inline(cell)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td key={j}>{inline(cell)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    case "hr":
      return <hr key={key} />;
    case "p":
      return <p key={key}>{inline(block.text)}</p>;
  }
}

/**
 * Inline spans: code, bold, italic, links.
 *
 * Code is matched first and its contents are never scanned again, so backticked
 * text containing asterisks or brackets survives verbatim — which matters,
 * because that is most of what a coding model emits.
 */
/*
 * Underscore emphasis is boundary-guarded; asterisk emphasis is not.
 *
 * Without the guards, ANTHROPIC_API_KEY renders as ANTHROPIC<em>API</em>KEY —
 * identifiers with internal underscores are exactly what a model emits when it
 * is talking about configuration, so this is not an edge case. CommonMark draws
 * the same distinction for the same reason.
 */
const INLINE =
  /(`[^`]+`)|(\*\*[^*]+\*\*)|((?<!\w)__[^_]+__(?!\w))|(\*[^*\n]+\*)|((?<!\w)_[^_\n]+_(?!\w))|(\[[^\]]+\]\([^)\s]+\))/g;

function inline(text: string): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;

  for (const match of text.matchAll(INLINE)) {
    const index = match.index;
    if (index > last) out.push(text.slice(last, index));
    const token = match[0];

    if (token.startsWith("`")) {
      out.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**") || token.startsWith("__")) {
      out.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("[")) {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token)!;
      const href = link[2]!;
      // Only http(s) and mailto are linkified. A javascript: or data: URL in
      // model output must never become a live href.
      const safe = /^(https?:|mailto:)/i.test(href);
      out.push(
        safe ? (
          <a key={key++} href={href} target="_blank" rel="noopener noreferrer">
            {link[1]}
          </a>
        ) : (
          <span key={key++}>{link[1]}</span>
        ),
      );
    } else {
      out.push(<em key={key++}>{token.slice(1, -1)}</em>);
    }
    last = index + token.length;
  }

  if (last < text.length) out.push(text.slice(last));
  return out;
}
