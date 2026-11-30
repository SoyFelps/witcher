// The final evaluation of an interview, shared by the `session` function (written right after the last answer) and the
// `interviews-api` function (the client asks to redo an evaluation the AI could not write). This file is copied into
// each function folder; tests/functions.test.js checks the copies are identical. No Deno or network access of its own.
import type { AiProvider, TranscriptLine } from "./ai.ts";
import type { UsageReport } from "./usage.ts";
import { impressionFor, tooManySkipped, withLanguageNote } from "./flow.ts";
import { ALL_EVALUATION_FAILED_TEXTS, DEFAULT_LANGUAGE, evaluationFailedText, type Lang } from "./language.ts";

export const EVALUATION_FAILED_TEXT = evaluationFailedText("en");

export interface FinalEvaluation {
  evaluation: string; // already carries the language note when it applies
  impression: "positive" | "mixed" | "negative" | null; // null when the AI could not evaluate: an outage must not hurt the candidate
  aiFailed: boolean;
}

export async function buildFinalEvaluation(
  provider: AiProvider | null,
  context: { job: string; role: string | null; company: string; lines: TranscriptLine[]; language?: Lang; onUsage?: (report: UsageReport) => void },
  languageFlag: boolean,
): Promise<FinalEvaluation> {
  const lang = context.language ?? DEFAULT_LANGUAGE;
  let evaluation = evaluationFailedText(lang);
  let aiImpression: "positive" | "mixed" | "negative" | null = null;
  let aiFailed = true;
  if (provider) {
    try {
      const result = await provider.evaluate(context);
      evaluation = result.evaluation.slice(0, 6000);
      aiImpression = result.impression;
      aiFailed = false;
    } catch (error) {
      console.error("AI evaluation failed:", error instanceof Error ? error.message : "unknown error");
    }
  }
  const skipped = tooManySkipped(context.lines); // fixed rule, not left to the AI: more than 32% of the answers skipped = negative
  return { evaluation: withLanguageNote(evaluation, languageFlag, skipped, lang), impression: impressionFor(languageFlag, aiImpression, skipped), aiFailed };
}

/**
 * An evaluation may be redone only when the AI never produced one (nothing saved, the "could not be generated" text,
 * or no impression). A real evaluation is never replaced, so nobody can ask again until the result looks better.
 */
export function canReevaluate(row: { status: string; evaluation: string | null; impression: string | null }): boolean {
  if (row.status !== "completed") return false;
  if (!row.evaluation) return true;
  return ALL_EVALUATION_FAILED_TEXTS.some((text) => row.evaluation!.startsWith(text)) || row.impression === null;
}
