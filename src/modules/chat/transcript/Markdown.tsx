import React, { memo, useMemo, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { useTranslation } from 'react-i18next';

import { ChartBlock } from '@/modules/charts';
import { getPreviewKind, isViewableFile, MermaidDiagram } from '@/modules/code-editor';
import { FileReferenceMenu } from '@/modules/chat/transcript/FileReferenceMenu';
import { MarkdownImage } from '@/modules/chat/transcript/MarkdownImage';
import { MarkdownTable } from '@/modules/chat/transcript/MarkdownTable';
import { useFileContextMenu } from '@/modules/chat/transcript/useFileContextMenu';
import { useProjectPathResolver } from '@/modules/chat/transcript/projectRoot';
import { MediaPlayer } from '@/modules/media-library';
import { normalizeInlineCodeFences } from '@/modules/chat/utils/chatFormatting';
import { remarkFileListItems } from '@/modules/chat/utils/remarkFileListItems';
import { orderedListIndent } from '@/modules/chat/utils/orderedListIndent';
import { copyTextToClipboard } from '@/shared/utils';
import { baseRemarkPlugins } from '@/shared/markdownPlugins';
import { SyntaxHighlighter } from '@/shared/syntaxHighlighter';
import { usePaletteOps } from '@/modules/command-palette';
import { buildSyntaxTheme } from '@/modules/chat/utils/syntaxHighlightTheme';
import type { PrismStyleSheet } from '@/modules/chat/utils/syntaxHighlightTheme';

type MarkdownProps = {
  children: React.ReactNode;
  className?: string;
  /** Render single newlines as hard line breaks (for user-typed messages). */
  breaks?: boolean;
};

// Links to the wider web (or in-page anchors) keep normal browser navigation;
// everything else is treated as a workspace file reference.
const isExternalHref = (href?: string): boolean =>
  !!href && (/^(https?:|mailto:|tel:|data:)/i.test(href) || href.startsWith('#'));

// Strip a trailing `:line` / `:line:col` suffix (e.g. `src/foo.ts:130`).
const stripLineSuffix = (value: string): string => value.replace(/:\d+(?::\d+)?$/, '');

// A usable file path contains a separator or a filename with an extension.
const looksLikeFilePath = (value?: string): value is string => {
  if (!value) {
    return false;
  }
  const cleaned = stripLineSuffix(value.trim());
  if (!cleaned || cleaned === '#') {
    return false;
  }
  return /[\\/]/.test(cleaned) || /\.[a-z0-9]+$/i.test(cleaned);
};

// Extract plain text from link children so a reference rendered only as link
// text (e.g. `[src/foo.ts]()` with an empty href) can still be opened.
const childrenToText = (children: React.ReactNode): string => {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map(childrenToText).join('');
  }
  if (React.isValidElement(children)) {
    return childrenToText((children.props as { children?: React.ReactNode }).children);
  }
  return '';
};

// The delimiters `remark-math` recognizes with `singleDollarTextMath` off.
const MATH_DELIMITER = /\$\$|\\\(|\\\[/;

const EMPTY_PLUGINS: never[] = [];

// An inline code span holding a path to something the in-app player can open —
// a track an external tool wrote to its own folder, for example — is rendered
// as a play button instead of inert text. The span must be a bare path: a
// separator, no whitespace. That keeps prose and shell snippets such as
// `afplay ~/song.flac` (which also ends in a media extension) out of it.
const playableMediaReference = (
  value: string,
  { allowWhitespace = false }: { allowWhitespace?: boolean } = {},
): string | null => {
  const cleaned = value.trim();
  if (!cleaned || !/[\\/]/.test(cleaned)) {
    return null;
  }
  // 따옴표로 묶여 온 값만 공백을 허용한다. 묶이지 않은 공백은 경로의 일부가
  // 아니라 `afplay ~/song.flac` 처럼 명령과 인자를 가르는 자리다.
  if (!allowWhitespace && /\s/.test(cleaned)) {
    return null;
  }

  const kind = getPreviewKind(cleaned);
  return kind === 'audio' || kind === 'video' ? cleaned : null;
};

/**
 * 코드 블록 안에서 재생할 수 있는 경로를 찾는다.
 *
 * 블록은 "실행할 명령"이라 글자는 그대로 두되, `open ~/song.flac` 처럼 경로가
 * 하나만 들어 있으면 그 곡을 바로 열 수 있게 한다. 둘 이상이면 무엇을 트는
 * 것인지 고를 수 없으므로 아무것도 하지 않는다.
 */
const playableMediaReferencesIn = (text: string): string[] => {
  const found = new Set<string>();

  const consider = (candidate: string, quoted: boolean) => {
    // 명령줄 끝에 흔히 붙는 구두점과 따옴표를 떼고 본다.
    const trimmed = candidate.replace(/^["'`]+/, '').replace(/["'`,;:)\]]+$/, '');
    const reference = playableMediaReference(trimmed, { allowWhitespace: quoted });
    if (reference) {
      found.add(reference);
    }
  };

  // 공백이 든 경로는 따옴표로 묶여 오므로 그쪽을 먼저 본다.
  for (const match of text.matchAll(/"([^"\n]+)"|'([^'\n]+)'/g)) {
    consider(match[1] ?? match[2] ?? '', true);
  }
  for (const token of text.split(/\s+/)) {
    consider(token, false);
  }

  return [...found];
};

// `초안.md`, `apps-script/Code.gs`, `docs/guide.html:12` 처럼 파일 하나만 적힌 인라인 코드.
// 공백(명령), 와일드카드(`*.md`), URL 은 파일 하나를 가리키는 것이 아니므로 뺀다.
const documentReference = (value: string): string | null => {
  const cleaned = stripLineSuffix(value.trim());
  if (!cleaned || /[\s*?]/.test(cleaned) || /^[a-z]+:\/\//i.test(cleaned)) {
    return null;
  }
  return isViewableFile(cleaned) ? cleaned : null;
};

/** 열어 볼 수는 없어도 받아 갈 만한 파일. 이름만 있으면 코드(`console.log`)와 헷갈려 이 확장자만 본다. */
const DOWNLOADABLE_NAME = /\.(?:zip|tar|tgz|gz|bz2|xz|7z|rar|dmg|pkg|exe|msi|apk|ipa|jar|whl|docx?|xlsx?|pptx?|hwpx?|pdf|key|numbers|pages|psd|ai|sketch|fig|blend|glb|gltf|fbx|obj|stl|usdz|onnx|gguf|safetensors|ckpt|bin|db|sqlite)$/iu;

/**
 * 답변 속 경로 중 보기로는 못 열지만 다운로드할 수 있는 것: 위 확장자의 파일, 또는
 * 경로(`out/build/`, `~/Downloads/a.bin`)처럼 슬래시가 든 것.
 */
const downloadReference = (value: string): string | null => {
  const cleaned = stripLineSuffix(value.trim());
  if (!cleaned || /[\s*?<>|"'`]/.test(cleaned) || /^[a-z]+:\/\//i.test(cleaned)) {
    return null;
  }
  if (DOWNLOADABLE_NAME.test(cleaned)) return cleaned;
  const looksLikePath = /^(?:~|\.{1,2})?\//u.test(cleaned) || /^[\w.@-]+\/[\w.@/-]*$/u.test(cleaned);
  const lastSegment = cleaned.replace(/\/+$/u, '').split('/').pop() ?? '';
  return looksLikePath && (cleaned.endsWith('/') || /\.[a-z0-9]{1,8}$/iu.test(lastSegment)) ? cleaned : null;
};

type CodeBlockProps = {
  node?: any;
  className?: string;
  children?: React.ReactNode;
  /** Set by the custom `pre` renderer: this code element is a fenced/indented block. */
  forceBlock?: boolean;
  /** 목록에 이름만 적힌 파일의 실제 경로(remarkFileListItems). 보이는 이름 대신 이것을 연다. */
  'data-file-path'?: string;
};

// `node` is destructured out so react-markdown's hast node never reaches the DOM.
type InlineMediaReferenceProps = {
  reference: string;
  playerOpen: boolean;
  onToggle: () => void;
  className?: string;
  children?: React.ReactNode;
};

/**
 * 답변 속 재생할 수 있는 경로. 누르면 바로 아래에 재생기를 열고, 우클릭하면
 * [경로 복사] [Finder 에서 보기] 메뉴를 띄운다.
 */
const InlineMediaReference = ({ reference, playerOpen, onToggle, className, children }: InlineMediaReferenceProps) => {
  const { t } = useTranslation('chat');
  const resolvePath = useProjectPathResolver();
  const { onContextMenu, menu } = useFileContextMenu(reference, { canView: false });

  return (
    // `span` throughout: this sits in a text flow, and `block` gives the
    // player its own line without nesting a block element inside a phrase.
    <span className="inline">
      <button
        type="button"
        onClick={onToggle}
        onContextMenu={onContextMenu}
        aria-expanded={playerOpen}
        className={`inline-flex items-center gap-1 whitespace-pre-wrap break-words rounded-md border border-border/70 bg-muted px-1.5 py-0.5 text-left font-mono text-[0.875em] text-blue-600 hover:underline dark:text-blue-400 ${className || ''
          }`}
        title={t('codeBlock.playMedia')}
        aria-label={`${t('codeBlock.playMedia')}: ${reference}`}
      >
        <svg aria-hidden="true" className="h-3 w-3 shrink-0" viewBox="0 0 24 24" fill="currentColor">
          {playerOpen ? <path d="M7 14l5-5 5 5z" /> : <path d="M8 5v14l11-7z" />}
        </svg>
        {children}
      </button>
      {menu}

      {playerOpen && (
        <span className="mt-1 block">
          <MediaPlayer
            // 상대 경로는 서버가 자기 작업 폴더 기준으로 풀어 못 찾는다. 프로젝트 기준으로 바꿔 넘긴다.
            filePath={resolvePath(reference)}
            kind={getPreviewKind(reference) === 'video' ? 'video' : 'audio'}
            autoPlay
          />
        </span>
      )}
    </span>
  );
};

/** 답변 속 파일 링크. 누르면 편집기로 열고, 우클릭하면 파일 메뉴를 띄운다. */
const FileLink = ({ href, fileRef, children }: { href?: string; fileRef: string; children?: React.ReactNode }) => {
  const { openFileInEditor } = usePaletteOps();
  const filePath = stripLineSuffix(fileRef);
  const { onContextMenu, menu } = useFileContextMenu(filePath);

  return (
    <>
      <a
        href={href || fileRef}
        className="cursor-pointer text-blue-600 hover:underline dark:text-blue-400"
        onClick={(event) => {
          event.preventDefault();
          openFileInEditor(filePath);
        }}
        onContextMenu={onContextMenu}
      >
        {children}
      </a>
      {menu}
    </>
  );
};

const CodeBlock = ({ node: _node, className, children, forceBlock, 'data-file-path': listedPath, ...props }: CodeBlockProps) => {
  const { t } = useTranslation('chat');
  const { openFileInEditor } = usePaletteOps();
  const resolvePath = useProjectPathResolver();
  const [copied, setCopied] = useState(false);
  const [playerOpen, setPlayerOpen] = useState(false);
  // Fenced blocks carry a trailing newline in the tree; trim it so the
  // highlighter doesn't render an empty final line.
  const raw = (Array.isArray(children) ? children.join('') : String(children ?? '')).replace(/\n$/, '');
  // react-markdown v9+ dropped the `inline` prop: block code is whatever the
  // `pre` renderer hands us (forceBlock). Multiline is kept as a safety net.
  const shouldInline = !forceBlock && !/[\r\n]/.test(raw);

  if (shouldInline) {
    const mediaReference = playableMediaReference(listedPath ?? raw);

    if (mediaReference) {
      return (
        <InlineMediaReference
          reference={mediaReference}
          playerOpen={playerOpen}
          onToggle={() => setPlayerOpen((open) => !open)}
          className={className}
        >
          {children}
        </InlineMediaReference>
      );
    }

    const code = (
      <code
        className={`whitespace-pre-wrap break-words rounded-md border border-border/70 bg-muted px-1.5 py-0.5 font-mono text-[0.875em] text-foreground ${className || ''
          }`}
        {...props}
      >
        {children}
      </code>
    );

    const docReference = documentReference(listedPath ?? raw);
    if (docReference) {
      return <FileReferenceMenu filePath={docReference}>{code}</FileReferenceMenu>;
    }
    const fileReference = downloadReference(listedPath ?? raw);
    if (fileReference) {
      return <FileReferenceMenu filePath={fileReference} canView={false}>{code}</FileReferenceMenu>;
    }

    return code;
  }

  const references = playableMediaReferencesIn(raw);
  // 하나일 때만 연다 — 여럿이면 무엇을 트는 것인지 고를 수 없다.
  const blockMediaReference = references.length === 1 ? references[0] : null;

  const match = /language-(\w+)/.exec(className || '');
  const language = match ? match[1] : 'text';
  const languageLabel = language.charAt(0).toUpperCase() + language.slice(1);

  if (language === 'mermaid') {
    return <MermaidDiagram code={raw} />;
  }

  if (language === 'chart') {
    return <ChartBlock code={raw} />;
  }

  return (
    <div className="group my-3 overflow-hidden rounded-xl border border-border bg-muted/50 shadow-sm dark:bg-zinc-900">
      {/* Label row shares the block's background — no divider, ChatGPT-style */}
      <div className="flex items-center justify-between px-4 pt-2">
        <span className="select-none text-xs text-muted-foreground">{languageLabel}</span>
        <div className="flex items-center gap-1">
        {blockMediaReference && (
          <button
            type="button"
            // 상대 경로는 서버가 엉뚱한 폴더에서 찾으므로 프로젝트 기준으로 바꿔 넘긴다.
            onClick={() => openFileInEditor(resolvePath(blockMediaReference))}
            className="rounded-md p-1 text-gray-500 transition-opacity hover:bg-gray-200 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-200"
            title={t('codeBlock.playMedia')}
            aria-label={`${t('codeBlock.playMedia')}: ${blockMediaReference}`}
          >
            <svg aria-hidden="true" className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          </button>
        )}
        <button
          type="button"
          onClick={() =>
            copyTextToClipboard(raw).then((success) => {
              if (success) {
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }
            })
          }
          className={`rounded-md p-1 transition-opacity focus-visible:opacity-100 ${copied
            ? 'text-green-600 opacity-100 dark:text-green-500'
            : 'text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100'
            }`}
          title={copied ? t('codeBlock.copied') : t('codeBlock.copyCode')}
          aria-label={copied ? t('codeBlock.copied') : t('codeBlock.copyCode')}
        >
          {copied ? (
            <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
              <path
                fillRule="evenodd"
                d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                clipRule="evenodd"
              />
            </svg>
          ) : (
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
              <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"></path>
            </svg>
          )}
        </button>
        </div>
      </div>

      <SyntaxHighlighter
        language={language}
        style={syntaxTheme.style}
        customStyle={{
          margin: 0,
          borderRadius: 0,
          fontSize: '0.8125rem',
          lineHeight: 1.6,
          padding: '0.5rem 1rem 1rem',
          // The container owns the background so the label row and code read as one panel.
          background: 'transparent',
        }}
        codeTagProps={{
          style: {
            fontFamily:
              'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
            background: 'transparent',
          },
        }}
      >
        {raw}
      </SyntaxHighlighter>
    </div>
  );
};

/**
 * One style object for both themes: switching between the two Prism objects
 * re-tokenized every mounted code block, so the theme-dependent values are CSS
 * variables and the toggle is a style recalculation instead.
 */
const syntaxTheme = buildSyntaxTheme(oneLight as PrismStyleSheet, oneDark as PrismStyleSheet);

// The `:root`/`.dark` declarations backing syntaxTheme.style. Injected once
// because the values are derived from the Prism theme objects at runtime and so
// cannot live in index.css. ThemeContext toggles `.dark` on <html>, which is
// what repaints the tokens.
const SYNTAX_THEME_STYLE_ELEMENT_ID = 'cc-syntax-theme';
if (!document.getElementById(SYNTAX_THEME_STYLE_ELEMENT_ID)) {
  const styleElement = document.createElement('style');
  styleElement.id = SYNTAX_THEME_STYLE_ELEMENT_ID;
  styleElement.textContent = syntaxTheme.css;
  document.head.appendChild(styleElement);
}

// 기본 규칙은 `file://`, `C:\`, `data:` 주소를 지운다. 그림 자리에서는 실행될 일이
// 없으므로 살려 두고, 링크를 비롯한 나머지는 기본 규칙을 그대로 따른다.
const transformUrl = (url: string, key: string): string =>
  key === 'src' && /^(file:\/\/|data:image\/|[a-z]:(?:[\\/]|%5C))/i.test(url) ? url : defaultUrlTransform(url);

const markdownComponents = {
  code: CodeBlock,
  img: ({ src, alt }: { src?: string; alt?: string }) => <MarkdownImage src={src} alt={alt} />,
  // Fenced/indented code arrives as <pre><code>. Re-render the child CodeBlock
  // with `forceBlock` so it always gets the block treatment (react-markdown v9+
  // no longer passes an `inline` flag), and skip the outer <pre> so Tailwind
  // Typography doesn't wrap the highlighter in a second dark shell.
  pre: ({ children }: { children?: React.ReactNode }) => {
    const child = Array.isArray(children) ? children.find(React.isValidElement) : children;
    if (React.isValidElement(child) && child.type === CodeBlock) {
      return <CodeBlock {...(child.props as CodeBlockProps)} forceBlock />;
    }
    return <>{children}</>;
  },
  blockquote: ({ children }: { children?: React.ReactNode }) => (
    <blockquote className="my-3 border-l-2 border-primary/50 pl-4 italic text-muted-foreground">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-4 border-t border-border" />,
  p: ({ children }: { children?: React.ReactNode }) => <div className="mb-1.5 last:mb-0">{children}</div>,
  ul: ({ children }: { children?: React.ReactNode }) => (
    <ul className="mb-1.5 list-outside list-disc space-y-0.5 pl-5 marker:text-current last:mb-0">{children}</ul>
  ),
  ol: ({ children, start }: { children?: React.ReactNode; start?: number }) => (
    <ol
      start={start}
      className="mb-1.5 list-outside list-decimal space-y-0.5 marker:text-current last:mb-0"
      style={{ paddingLeft: orderedListIndent(start, children) }}
    >
      {children}
    </ol>
  ),
  li: ({ children }: { children?: React.ReactNode }) => <li className="[&>div:last-child]:mb-0 [&>div]:mb-0.5">{children}</li>,
  table: ({ children }: { children?: React.ReactNode }) => <MarkdownTable>{children}</MarkdownTable>,
  thead: ({ children }: { children?: React.ReactNode }) => <thead className="bg-muted/60">{children}</thead>,
  tr: ({ children }: { children?: React.ReactNode }) => (
    <tr className="[&:last-child>td]:border-b-0">{children}</tr>
  ),
  th: ({ children }: { children?: React.ReactNode }) => (
    <th className="border-b border-border px-3 max-sm:whitespace-nowrap py-1.5 text-left font-semibold text-foreground">{children}</th>
  ),
  td: ({ children }: { children?: React.ReactNode }) => (
    <td className="border-b border-border/60 px-3 py-1.5 align-top">{children}</td>
  ),
};

/**
 * Used by chat's MessageComponent, ToolErrorDisplay and MarkdownContent to
 * render model-authored markdown with this module's shared prose styling,
 * code highlighting and table rules.
 */
function MarkdownBodyRenderer({ children, breaks = false }: Omit<MarkdownProps, 'className'>) {
  const content = useMemo(
    () => normalizeInlineCodeFences(String(children ?? '')),
    [children],
  );
  // Math support costs a remark tree pass plus a full KaTeX walk on every
  // render, and almost no assistant message contains math. Only wire the two
  // plugins up when the text has a delimiter they could act on.
  const hasMath = useMemo(() => MATH_DELIMITER.test(content), [content]);
  const remarkPlugins = useMemo(
    () => {
      // GFM + 한국어에 맞춘 강조·취소선 규칙(`@/shared/markdownPlugins`).
      const plugins: unknown[] = [...baseRemarkPlugins, remarkFileListItems];
      if (hasMath) {
        plugins.push([remarkMath, { singleDollarTextMath: false }]);
      }
      if (breaks) {
        plugins.push(remarkBreaks);
      }
      return plugins as any;
    },
    [breaks, hasMath],
  );
  const rehypePlugins = useMemo(() => (hasMath ? [rehypeKatex] : EMPTY_PLUGINS), [hasMath]);

  const components = useMemo(
    () => ({
      ...markdownComponents,
      a: ({ href, children: linkChildren }: { href?: string; children?: React.ReactNode }) => {
        // Prefer the href when it is a real path; otherwise fall back to the
        // link text, since models often emit `[src/foo.ts]()` with an empty href.
        const linkText = childrenToText(linkChildren);
        const fileRef = looksLikeFilePath(href) ? href : looksLikeFilePath(linkText) ? linkText : undefined;

        if (fileRef && !isExternalHref(href)) {
          return <FileLink href={href} fileRef={fileRef}>{linkChildren}</FileLink>;
        }

        return (
          <a
            href={href}
            className="text-blue-600 hover:underline dark:text-blue-400"
            target="_blank"
            rel="noopener noreferrer"
          >
            {linkChildren}
          </a>
        );
      },
    }),
    [],
  );

  return (
    <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components as any} urlTransform={transformUrl}>
      {content}
    </ReactMarkdown>
  );
}

/**
 * Markdown blocks without the prose wrapper. Used by StreamingMarkdown so a
 * streamed reply's settled and pending halves render as siblings inside ONE
 * prose container — Tailwind Typography's `> :first-child`/`> :last-child`
 * margin rules are per-container, so two containers would zero the gap at the
 * seam and make it pop back when the boundary moves.
 *
 * Memoized so a re-render does not re-run remark, rehype, KaTeX and Prism over
 * text that has not changed.
 */
export const MarkdownBody = memo(MarkdownBodyRenderer);

/** Markdown in its own prose container. The form every non-streaming caller uses. */
export const Markdown = memo(function Markdown({ children, className, breaks }: MarkdownProps) {
  return (
    <div className={className}>
      <MarkdownBody breaks={breaks}>{children}</MarkdownBody>
    </div>
  );
});
