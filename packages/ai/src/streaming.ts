/**
 * Sentence chunker for streaming TTS. LLM deltas are buffered until a sentence
 * boundary so TTS can start after the first sentence instead of the full reply
 * (ADR-012 latency budget). Bengali danda is treated as a terminator.
 */
export class SentenceChunker {
  private buffer = '';

  constructor(private readonly options: { minChars?: number; maxChars?: number } = {}) {}

  push(delta: string): string[] {
    this.buffer += delta;
    const out: string[] = [];
    const min = this.options.minChars ?? 12;
    const max = this.options.maxChars ?? 180;

    for (;;) {
      const match = /[.!?…।]\s+/.exec(this.buffer);
      if (!match) break;
      const end = match.index + match[0].length;
      const sentence = this.buffer.slice(0, end).trim();
      this.buffer = this.buffer.slice(end);
      if (sentence.length >= min) out.push(sentence);
      else if (sentence.length > 0) this.buffer = `${sentence} ${this.buffer}`;
    }

    if (this.buffer.length > max) {
      const cut = Math.max(this.buffer.lastIndexOf(',', max), this.buffer.lastIndexOf(' ', max));
      if (cut > min) {
        out.push(this.buffer.slice(0, cut + 1).trim());
        this.buffer = this.buffer.slice(cut + 1);
      }
    }
    return out;
  }

  flush(): string[] {
    const text = this.buffer.trim();
    this.buffer = '';
    return text ? [text] : [];
  }
}
