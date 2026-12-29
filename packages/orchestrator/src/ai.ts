// The AI layer's front door. The LLM proposes; the engine, mutations, Sizer and compare compute; this
// layer checks (grounding gate, legality, GG7) and records every step. With no LLM every feature still answers from code.
//   ai-run.ts            one AI run: its spend, its recorded steps, what a prompt may hold
//   workspace.ts         the runs of one question, the handles that stand for their figures, and the decision report
//   question.ts          what a question asks, read by code
//   template-advisor.ts  the Advisor's answer without a model
//   advisor.ts           the Advisor with a model, and the decision report on its own
//   architect-ai.ts      the Architect's proposer and explanation
//   draft-ai.ts          a first design from a requirement
import { ADVISOR_REPLY } from "./advisor";
import { CONSTRAINTS_REPLY, PLANS_REPLY, TEXT_REPLY } from "./architect-ai";
import { DRAFT_REPLY } from "./draft-ai";

export { runSteps, chooseTemplate, TEMPLATES } from "@systemcraft/engine";
export { BadRequest, CapReached, PROMPT_VERSION, llmAvailable, noticeFor, type AiCtx } from "./ai-run";
export { Workspace, buildReport, gg7, stepsLabel, tradeoffs } from "./workspace";
export { askedLevel } from "./question";
export { advisor, advisorTools, citeSurge, decisionReport } from "./advisor";
export { architect, checkExplanationChanges, resizeText, resolvePredictions, suggestConstraints } from "./architect-ai";
export { checkRationale, draft } from "./draft-ai";

/** Every JSON schema sent to the model (tool inputs and structured replies), for the schema rules test. */
export const LLM_SCHEMAS: Record<string, unknown> = { ADVISOR_REPLY, PLANS_REPLY, TEXT_REPLY, CONSTRAINTS_REPLY, DRAFT_REPLY };
