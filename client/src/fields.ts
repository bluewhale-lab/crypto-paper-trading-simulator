// Local stand-in for the hosted build-time `actionFields` macro.
//
// App.tsx spreads `FIELDS.<action>.<field>` onto the matching <input>.
// The macro generated standard form attributes derived from the action's
// request schema; the only attribute the standalone inputs rely on is
// `name` (every input already sets id / value / onChange / inputMode
// itself), so this returns `{ name: <field> }` for any action/field pair,
// typed from the Actions request schemas exactly like the original.

import type { z } from "zod";

type Fields<A> = {
  [K in keyof A]: A[K] extends { request: infer Req }
    ? { [F in keyof z.infer<Req> & string]: { name: F & string } }
    : never;
};

export function actionFields<A>(): Fields<A> {
  const perAction = new Proxy(
    {},
    {
      get: (_target, field) =>
        typeof field === "string" ? { name: field } : undefined,
    },
  );
  return new Proxy({}, { get: () => perAction }) as Fields<A>;
}
