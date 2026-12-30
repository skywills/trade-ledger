import { createHash } from "node:crypto";

const MAX_PREVIEWS = 16;
const MARKER = /^\[preview:([0-9a-f]{16})\]/;

/**
 * Full approval texts for one live session.
 *
 * nax-agent cuts a tool's approval summary to about 1 KB. A tool whose
 * approval must show everything it will write (a drafted review) stores the
 * whole text here and returns a summary that begins with a marker; the turn
 * accumulator swaps the marker for the stored text before the card reaches
 * the person. Texts stay in memory only and the oldest are dropped.
 */
export class ApprovalPreviews {
  private readonly texts = new Map<string, string>();

  /** Stores `text` and returns the summary to hand to nax-agent. */
  summarize(text: string): string {
    const id = createHash("sha256").update(text).digest("hex").slice(0, 16);
    this.texts.delete(id);
    this.texts.set(id, text);
    for (const oldest of this.texts.keys()) {
      if (this.texts.size <= MAX_PREVIEWS) break;
      this.texts.delete(oldest);
    }
    return `[preview:${id}]\n${text}`;
  }

  /** The stored full text for a marked summary; any other summary is returned as is. */
  expand(summary: string): string {
    const id = MARKER.exec(summary)?.[1];
    if (id === undefined) return summary;
    return this.texts.get(id) ?? summary.replace(MARKER, "").replace(/^\n/, "");
  }
}
