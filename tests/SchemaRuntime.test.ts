import { execFileSync } from "node:child_process";
import { it } from "vitest";

it("validates browser schemas without runtime code generation", () => {
  const configuration = new URL(
    "../packages/engine-api/src/DisableSchemaJit.ts",
    import.meta.url,
  ).href;
  const moduleUrl = (path: string) => new URL(path, import.meta.url).href;
  execFileSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
        import assert from "node:assert/strict";
        import { z } from "zod";
        let attempts = 0;
        const refuseCodeGeneration = () => {
          attempts++;
          throw new Error("Browser policy refuses runtime code generation");
        };
        globalThis.Function = new Proxy(Function, {
          apply: refuseCodeGeneration,
          construct: refuseCodeGeneration,
        });
        await import(${JSON.stringify(configuration)});
        const { compileSchema } = await import(${JSON.stringify(moduleUrl("../packages/engine-api/src/CompileSchema.ts"))});
        const { ClientMessageSchema } = await import(${JSON.stringify(moduleUrl("../packages/shared/src/WireSchemas.ts"))});
        await import(${JSON.stringify(moduleUrl("../packages/engine/src/snapshot/GameSnapshot.ts"))});
        const schema = z.object({ name: z.string(), players: z.number().int().min(1) });
        const validator = compileSchema(schema);
        assert.equal(validator.safeParse({ name: "Local lobby", players: 2 }).success, true);
        assert.equal(validator.safeParse({ name: "Local lobby", players: 0 }).success, false);
        const message = { type: "ping", sentAt: 42 };
        assert.deepEqual(ClientMessageSchema.parseBytes(ClientMessageSchema.serialize(message)), message);
        assert.equal(attempts, 0);
      `,
    ],
    { stdio: "pipe" },
  );
});
