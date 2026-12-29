'use client';

import { Check, Copy } from 'lucide-react';
import { memo, useEffect, useState, type ComponentPropsWithoutRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useToast } from '@/components/ui/Toast';
import { copyTextToClipboard } from '@/utils/format';

export function isSafeHref(href: string | undefined): boolean {
  if (!href) return false;
  try {
    const parsed = new URL(href);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

/**
 * Allowlists only `<span class="hljs-...">` and `</span>` tags produced by highlight.js.
 * Any other tag or attribute is stripped/escaped as defense-in-depth.
 */
export function sanitizeHljsHtml(rawHtml: string): string {
  return rawHtml
    .replace(/<(?!\/?span(?:\s|>))/gi, '&lt;')
    .replace(/<span\b([^>]*)>/gi, (_match, attrs: string) => {
      const classMatch = /class="([a-zA-Z0-9_\-\s]+)"/.exec(attrs);
      if (!classMatch) return '<span>';
      const safeClasses = classMatch[1]!
        .split(/\s+/)
        .filter((c) => /^hljs-[a-zA-Z0-9_-]+$/.test(c))
        .join(' ');
      return safeClasses ? `<span class="${safeClasses}">` : '<span>';
    });
}

function CodeBlock({
  language,
  code,
  isStreaming,
}: {
  language: string;
  code: string;
  isStreaming: boolean;
}) {
  const { showToast } = useToast();
  const [copied, setCopied] = useState(false);
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(null);

  useEffect(() => {
    if (isStreaming || code.length > 20000) {
      setHighlightedHtml(null);
      return;
    }
    let cancelled = false;
    void import('highlight.js/lib/common')
      .then((mod) => {
        if (cancelled) return;
        const hljs = mod.default;
        const result =
          language && hljs.getLanguage(language)
            ? hljs.highlight(code, { language, ignoreIllegals: true })
            : hljs.highlightAuto(code);
        setHighlightedHtml(sanitizeHljsHtml(result.value));
      })
      .catch(() => {
        if (!cancelled) setHighlightedHtml(null);
      });
    return () => {
      cancelled = true;
    };
  }, [code, language, isStreaming]);

  async function handleCopy() {
    const ok = await copyTextToClipboard(code);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } else {
      showToast('Could not copy code to clipboard.', 'error');
    }
  }

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--code-bg)]">
      <div className="flex items-center justify-between border-b border-white/10 bg-[var(--code-header)] px-3.5 py-2 text-xs text-slate-300">
        <span className="font-mono uppercase tracking-wide">{language || 'text'}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label={`Copy ${language || 'code'} snippet`}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-slate-200 transition-colors hover:bg-white/10"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-[#61e4d1]" aria-hidden="true" />
              Copied
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              Copy
            </>
          )}
        </button>
      </div>
      <div className="kairo-scroll overflow-x-auto p-4">
        <pre className="kairo-code m-0 font-mono text-[13px] leading-relaxed">
          {highlightedHtml ? (
            <code dangerouslySetInnerHTML={{ __html: highlightedHtml }} />
          ) : (
            <code>{code}</code>
          )}
        </pre>
      </div>
    </div>
  );
}

interface MarkdownMessageProps {
  content: string;
  isStreaming?: boolean;
}

export const MarkdownMessage = memo(function MarkdownMessage({
  content,
  isStreaming = false,
}: MarkdownMessageProps) {
  return (
    <div className="kairo-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        urlTransform={(url) => (isSafeHref(url) ? url : '')}
        components={{
          a({ href, children, ...props }: ComponentPropsWithoutRef<'a'>) {
            if (!isSafeHref(href)) {
              return <span>{children}</span>;
            }
            return (
              <a href={href} target="_blank" rel="noopener noreferrer nofollow" {...props}>
                {children}
              </a>
            );
          },
          table({ children, ...props }: ComponentPropsWithoutRef<'table'>) {
            return (
              <div className="kairo-scroll my-3 overflow-x-auto rounded-lg border border-[var(--border-subtle)]">
                <table {...props}>{children}</table>
              </div>
            );
          },
          img() {
            // Disallow arbitrary remote images in assistant output.
            return null;
          },
          code({ className, children, ...props }: ComponentPropsWithoutRef<'code'>) {
            const match = /language-([\w-]+)/.exec(className ?? '');
            const text = String(children ?? '').replace(/\n$/, '');
            const isBlock = Boolean(match) || text.includes('\n');
            if (!isBlock) {
              return (
                <code className={className} {...props}>
                  {children}
                </code>
              );
            }
            return <CodeBlock language={match?.[1] ?? ''} code={text} isStreaming={isStreaming} />;
          },
          pre({ children }: ComponentPropsWithoutRef<'pre'>) {
            return <>{children}</>;
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
