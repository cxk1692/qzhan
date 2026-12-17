// Every action the jobs process may call (2026-10-29). Kept apart from runtime.ts, which opens the
// database on import, so a test can check that each callAction("…") in definitions.ts is listed here:
// the GPT 自动代充 actions live in their own module and were missing, so gpt-auto-resume and the other
// GPT jobs ended in "unknown_action" and paid orders waited in the queue.
import { Actions } from "../actions";
import { JobsAdminActions } from "./admin_actions";
import { FulfillmentAdminActions } from "../modules/fulfillment_admin";
import { GptAutoActions } from "../modules/gpt_auto";
import { RichContentActions } from "../modules/rich_content";
import { AgentDomainActions } from "../modules/agent_domains";

export const JOB_ACTIONS: Record<string, any> = {
  ...(Actions as Record<string, any>),
  ...(JobsAdminActions as Record<string, any>),
  ...(FulfillmentAdminActions as Record<string, any>),
  ...(GptAutoActions as Record<string, any>),
  ...(RichContentActions as Record<string, any>),
  ...(AgentDomainActions as Record<string, any>),
};
