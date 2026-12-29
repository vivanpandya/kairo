import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Button } from '@/components/ui/Button';
import { KairoHalo } from '@/components/ui/KairoHalo';
import { Skeleton } from '@/components/ui/Skeleton';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { Composer } from '@/features/chat/Composer';
import { MarkdownMessage } from '@/features/chat/MarkdownMessage';

function ToastTester() {
  const { showToast } = useToast();
  return <button onClick={() => showToast('Saved ok', 'success')}>Trigger toast</button>;
}

describe('Core UI components', () => {
  it('renders Button, KairoHalo states, Skeleton, and Toast notifications', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Button variant="primary">Click me</Button>
        <KairoHalo size={48} state="streaming" />
        <KairoHalo size={24} state="idle" />
        <Skeleton className="h-4 w-10" />
        <ToastTester />
      </ToastProvider>,
    );

    expect(screen.getByRole('button', { name: 'Click me' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Trigger toast' }));
    expect(screen.getByText('Saved ok')).toBeInTheDocument();
  });

  it('handles Composer Enter send, Shift+Enter newline, IME guard, Stop button, and cooldown', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const onStop = vi.fn();
    const onChange = vi.fn();

    const { rerender } = render(
      <Composer
        value="Hello"
        onChange={onChange}
        onSend={onSend}
        onStop={onStop}
        isGenerating={false}
        isSubmitting={false}
        cooldownSeconds={0}
        assistantName="Kairo"
      />,
    );

    const textarea = screen.getByLabelText('Message Kairo');
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(onSend).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    expect(onSend).toHaveBeenCalledTimes(1);

    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    fireEvent.compositionEnd(textarea);
    expect(onSend).toHaveBeenCalledTimes(1);

    rerender(
      <Composer
        value={'a'.repeat(7500)}
        onChange={onChange}
        onSend={onSend}
        onStop={onStop}
        isGenerating={true}
        isSubmitting={false}
        cooldownSeconds={12}
        assistantName="Kairo"
      />,
    );
    expect(screen.getByText(/Rate limit active — try again in 12s/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stop generating' }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('renders safe Markdown without raw scripts or javascript URLs', () => {
    render(
      <ToastProvider>
        <MarkdownMessage
          content={
            'Hello **world**\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1)) [ok](https://example.com)\n\n```ts\nconst x = 1;\n```\n\n![img](https://evil.example/a.png)'
          }
          isStreaming={true}
        />
      </ToastProvider>,
    );
    expect(screen.getByText('world')).toBeInTheDocument();
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelector('img')).toBeNull();
    const okLink = screen.getByRole('link', { name: 'ok' });
    expect(okLink).toHaveAttribute('href', 'https://example.com');
    expect(screen.getByText('Copy')).toBeInTheDocument();
  });
});
