// Схемы ответов: из них собирается shared/openapi.json (pnpm openapi).
import { z } from "zod";

export const UserOut = z.object({
  id: z.number().int(),
  login: z.string(),
  name: z.string(),
  role: z.enum(["admin", "member"]),
  status: z.enum(["active", "blocked"]),
  totpEnabled: z.boolean(),
  createdAt: z.string(),
});
z.globalRegistry.add(UserOut, { id: "User" });

export const InviteOut = z.object({
  id: z.number().int(),
  login: z.string(),
  name: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
});
z.globalRegistry.add(InviteOut, { id: "Invite" });

export const ErrorOut = z.looseObject({
  error: z.string(),
  message: z.string(),
  retryAfter: z.number().int().optional(),
});
z.globalRegistry.add(ErrorOut, { id: "Error" });

export const SignedIn = z.object({ status: z.literal("ok"), user: UserOut });

export const Login = z.string().trim().min(1).max(64);
export const Password = z.string().min(1).max(256);
export const IdParams = z.object({ id: z.coerce.number().int().positive() });

// Ошибки 4xx у всех маршрутов одного вида
export const errors = { "4xx": ErrorOut };
