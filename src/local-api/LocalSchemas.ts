import { z } from "zod";

export const LocalUsernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(20)
  .regex(/^[a-zA-Z0-9_-]+( [a-zA-Z0-9_-]+)*$/);

export const LocalCredentialsSchema = z.object({
  username: LocalUsernameSchema,
  password: z.string().min(8).max(128),
});

export function localPublicOrigin(value: string | undefined): string {
  if (!value) throw new Error("PUBLIC_ORIGIN not set");
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("PUBLIC_ORIGIN must be an HTTP origin without a path");
  }
  return url.origin;
}
