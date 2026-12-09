import { z } from "zod";

export function compileSchema<S extends z.ZodType>(schema: S): S {
  return z.config().jitless ? schema : z.compile(schema);
}
