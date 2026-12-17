// Local replacement for the Muse-hosted "@hatch/space-sdk" (server surface).
//
// actions.ts imports `defineAction`, `z`, `ActionsModule` and `Ctx` from
// "@hatch/space-sdk"; build.ts aliases that import to this file. Runtime
// behaviour is unchanged from the previous shim. The only difference is
// that `defineAction` now keeps the request/response zod types, so the web
// client can infer every action's argument and result types without codegen.
import { z } from "zod";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

export { z };

export interface Ctx {
  /** Returns the shared Drizzle SQLite db instance (schema-typed in source). */
  db<T extends Record<string, unknown> = Record<string, never>>(): BunSQLiteDatabase<T>;
  /** Client query-cache hint. No-op on the server. */
  invalidateQueries(..._args: unknown[]): void;
}

export interface ActionDef<
  Req extends z.ZodType = z.ZodType,
  Res extends z.ZodType | undefined = z.ZodType | undefined,
> {
  __brand: "@hatch/space-sdk/action/v1";
  request: Req;
  response?: Res;
  handler: (ctx: Ctx, args: any) => Promise<any> | any;
}

export function defineAction<
  Req extends z.ZodType,
  Res extends z.ZodType | undefined = undefined,
>(spec: {
  request: Req;
  response?: Res;
  handler: (ctx: Ctx, args: z.output<Req>) => Res extends z.ZodType ? Promise<z.input<Res>> | z.input<Res> : unknown;
}): ActionDef<Req, Res> {
  return {
    __brand: "@hatch/space-sdk/action/v1",
    request: spec.request,
    response: spec.response,
    handler: spec.handler,
  };
}

export type ActionsModule = Record<string, ActionDef<any, any>>;
