// How much AI each interview used (owner request, 2026-11-30: measure the real cost before the "AI credits" limits are built).
// Gemini answers every call with `usageMetadata`; this file turns it into small numbers (tokens, never any text), sums them while
// one request runs, and saves the sums on the interview through the database function `witcher_add_usage`. Saving is best effort:
// a failure here is logged by its message only and NEVER breaks an interview. Nothing the candidate said is read or kept.
// This file is copied into each function folder; the tests check the copies are identical. No Deno or network access of its own.

export interface UsageReport {
  model: string;
  inputText: number; // tokens of text sent (instructions and the question)
  inputAudio: number; // tokens of audio sent (the answer): priced differently by Google
  output: number; // tokens that came back, including the model's thinking (Google bills both as output)
}

const whole = (value: unknown): number => (Number.isFinite(Number(value)) ? Math.max(0, Math.round(Number(value))) : 0);

/** The tokens of one Gemini answer. Anything missing counts as zero. */
export function usageFrom(model: string, data: unknown): UsageReport {
  // deno-lint-ignore no-explicit-any
  const meta = (data as any)?.usageMetadata || {};
  const prompt = whole(meta.promptTokenCount);
  const details = Array.isArray(meta.promptTokensDetails) ? meta.promptTokensDetails : [];
  const audio = Math.min(prompt, details.reduce((sum: number, item: { modality?: string; tokenCount?: unknown }) => sum + (String(item?.modality).toUpperCase() === "AUDIO" ? whole(item?.tokenCount) : 0), 0));
  return { model, inputText: prompt - audio, inputAudio: audio, output: whole(meta.candidatesTokenCount) + whole(meta.thoughtsTokenCount) };
}

export interface UsageRecorder {
  onUsage: (report: UsageReport) => void;
  entries: () => Array<UsageReport & { calls: number }>;
}

/** Collects the reports of one request, one entry per model (a call that fell back to another model is billed by the one that answered). */
export function createUsageRecorder(): UsageRecorder {
  const byModel = new Map<string, UsageReport & { calls: number }>();
  return {
    onUsage(report) {
      const entry = byModel.get(report.model) ?? { model: report.model, inputText: 0, inputAudio: 0, output: 0, calls: 0 };
      entry.inputText += report.inputText;
      entry.inputAudio += report.inputAudio;
      entry.output += report.output;
      entry.calls += 1;
      byModel.set(report.model, entry);
    },
    entries: () => [...byModel.values()],
  };
}

/** Adds what the recorder collected to the interview. Never throws. */
export async function saveUsage(
  admin: { rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ error: { message: string } | null }> },
  interviewId: string,
  recorder: UsageRecorder,
): Promise<void> {
  for (const entry of recorder.entries()) {
    try {
      const { error } = await admin.rpc("witcher_add_usage", {
        p_id: interviewId, p_model: entry.model, p_input_text: entry.inputText, p_input_audio: entry.inputAudio, p_output: entry.output, p_calls: entry.calls,
      });
      if (error) console.error("usage not saved:", error.message);
    } catch (error) {
      console.error("usage not saved:", error instanceof Error ? error.message : "unknown error");
    }
  }
}
