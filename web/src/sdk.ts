// Local replacement for the Muse-hosted "@hatch/space-sdk/client".
//
// The server exposes one RPC endpoint (see server/src/server.ts):
//   request:  POST /actions  {"action": string, "args": object, "actionCallId"?: string}
//   success:  200 {"data": <result>}
//   errors:   400 {"error":"invalid_input","issues":[...]} | 404 unknown_action | 500 {"error": msg}
// Business-level failures are returned inside `data` (e.g. {ok:false, reason}).
import { QueryClient } from "@tanstack/react-query";
import type { z } from "zod";

type ActionShape = { request: z.ZodType; response?: z.ZodType | undefined };

// The admin key is injected by the api proxy in api.ts, so callers may omit it.
type OptionalKey<T> = T extends { apiKey: string } ? Omit<T, "apiKey"> & { apiKey?: string } : T;
type ReqOf<D> = D extends { request: infer R } ? (R extends z.ZodType ? OptionalKey<z.input<R>> : never) : never;
type ResOf<D> = D extends { response?: infer R } ? (R extends z.ZodType ? z.output<R> : any) : any;

export type ActionClient<A> = {
  [K in keyof A]: A[K] extends ActionShape ? (args?: ReqOf<A[K]>) => Promise<ResOf<A[K]>> : never;
};

export type ApiRequest<C, K extends keyof C> = C[K] extends (args?: infer P) => unknown ? NonNullable<P> : never;
export type ApiResponse<C, K extends keyof C> = C[K] extends (...args: any[]) => Promise<infer R> ? R : never;

export class ActionError extends Error {
  readonly status: number;
  readonly issues: unknown;
  constructor(message: string, status: number, issues?: unknown) {
    super(message);
    this.name = "ActionError";
    this.status = status;
    this.issues = issues;
  }
}

const ENDPOINT = "/actions";

function newCallId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

export async function callAction(action: string, args: unknown = {}): Promise<any> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ action, args: args ?? {}, actionCallId: newCallId() }),
  });
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    throw new ActionError(`bad_response_${res.status}`, res.status);
  }
  if (!res.ok) throw new ActionError(String(body?.error ?? `http_${res.status}`), res.status, body?.issues);
  return body?.data;
}

export function createActionClient<A>(): ActionClient<A> {
  return new Proxy({} as ActionClient<A>, {
    get(_target, property) {
      if (typeof property !== "string" || property === "then") return undefined;
      return (args?: unknown) => callAction(property, args);
    },
  });
}

export const spaceQueryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: true, staleTime: 5_000 },
  },
});
