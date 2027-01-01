const INTERVAL_MS = 100;

type Publish = (event: string, payload: Record<string, unknown>) => void;

interface Message {
  id: string;
  text: string;
  thinking: string;
  thinkingId: string;
  sentAt: number;
}

export class LiveReply {
  private current: Message | null = null;

  constructor(private publish: Publish) {}

  handle(event: any): void {
    if (event.type === 'message_start') {
      this.finish();
      this.current = { id: event.message.id, text: '', thinking: '', thinkingId: '', sentAt: 0 };
      return;
    }
    const message = this.current;
    if (!message) return;
    if (event.type === 'content_block_stop') this.finishThinking(message);
    else if (event.type === 'message_stop') this.finish();
    else if (event.delta?.type === 'thinking_delta') {
      message.thinkingId = `${message.id}-${event.index}`;
      message.thinking += event.delta.thinking ?? '';
      this.publishSoon(message);
    } else if (event.delta?.type === 'text_delta') {
      message.text += event.delta.text;
      this.publishSoon(message);
    }
  }

  finish(): void {
    const message = this.current;
    this.current = null;
    if (!message) return;
    this.finishThinking(message);
    if (message.text) this.publishText(message, false);
  }

  private publishSoon(message: Message): void {
    if (Date.now() - message.sentAt < INTERVAL_MS) return;
    message.sentAt = Date.now();
    this.publishThinking(message);
    if (message.text) this.publishText(message, true);
  }

  private publishThinking(message: Message): void {
    if (!message.thinking) return;
    this.publish('thinking_content', { thinkingId: message.thinkingId, content: message.thinking, partial: true });
    message.thinking = '';
  }

  private finishThinking(message: Message): void {
    if (!message.thinkingId) return;
    this.publishThinking(message);
    this.publish('thinking_content', { thinkingId: message.thinkingId, content: '', partial: false });
    message.thinkingId = '';
  }

  private publishText(message: Message, partial: boolean): void {
    this.publish('claude_message', { message: { id: message.id, type: 'assistant', content: message.text, partial } });
  }
}
