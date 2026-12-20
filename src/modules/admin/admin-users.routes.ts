import type { FastifyInstance, FastifySchema } from "fastify";
import { z } from "zod";
import { adminUsersController } from "./admin-users.controller.js";
import { authGuard, adminGuard } from "../../middleware/auth.js";
import { validate } from "../../middleware/validation.js";
import {
  grantCreditsSchema,
  deductCreditsSchema,
  listUsersSchema,
  userIdParamsSchema,
  type UserIdParams,
} from "./admin.types.js";

/** Fastify/OpenAPI params schema shared by every `/:id/...` route, so a
 *  non-UUID id is rejected with 400 before it reaches Postgres (#811). */
const userIdParamsJsonSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", format: "uuid" } },
};

const banUserSchema = z.object({
  reason: z.string().min(1).max(500),
});

/** Admin-only user listing (#288). Every route requires an admin user. */
export async function adminUsersRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", authGuard);
  app.addHook("preHandler", adminGuard);

  app.get<{ Querystring: import("./admin.types.js").ListUsersQuery }>(
    "/",
    {
      preHandler: [validate({ querystring: listUsersSchema })],
      schema: {
        description:
          "List users, paginated and searchable by Stellar address or display name (admin only)",
        tags: ["admin", "users"],
        security: [{ bearerAuth: [] }],
        querystring: {
          type: "object",
          properties: {
            search: { type: "string" },
            page: { type: "integer", minimum: 1, default: 1 },
            limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
          },
        },
      } as FastifySchema,
    },
    (request, reply) => adminUsersController.list(request, reply),
  );

  app.post<{ Params: UserIdParams; Body: z.infer<typeof banUserSchema> }>(
    "/:id/ban",
    {
      preHandler: [validate({ params: userIdParamsSchema, body: banUserSchema })],
      schema: {
        description:
          "Ban a user and invalidate sessions (admin only). Admins cannot ban themselves or the last remaining other admin; banning an already-banned user returns 409 and preserves the original ban (#811)",
        tags: ["admin", "users"],
        security: [{ bearerAuth: [] }],
        params: userIdParamsJsonSchema,
        body: {
          type: "object",
          properties: {
            reason: { type: "string", minLength: 1, maxLength: 500 },
          },
          required: ["reason"],
        },
      } as FastifySchema,
    },
    (request, reply) => adminUsersController.ban(request, reply),
  );

  app.post<{ Params: UserIdParams }>(
    "/:id/unban",
    {
      preHandler: [validate({ params: userIdParamsSchema })],
      schema: {
        description:
          "Lift a ban so the user can authenticate again (admin only). Returns 409 if the user is not banned (#811)",
        tags: ["admin", "users"],
        security: [{ bearerAuth: [] }],
        params: userIdParamsJsonSchema,
      } as FastifySchema,
    },
    (request, reply) => adminUsersController.unban(request, reply),
  );

  app.get<{ Params: UserIdParams }>(
    "/:id/activity",
    {
      preHandler: [validate({ params: userIdParamsSchema })],
      schema: {
        description: "Get user activity feed (admin only)",
        tags: ["admin", "users"],
        security: [{ bearerAuth: [] }],
        params: userIdParamsJsonSchema,
      } as FastifySchema,
    },
    (request, reply) => adminUsersController.getActivity(request, reply),
  );

  app.post<{
    Params: import("./admin.types.js").UserIdParams;
    Body: import("./admin.types.js").GrantCreditsBody;
  }>(
    "/:id/credits/grant",
    {
      preHandler: [
        validate({ params: userIdParamsSchema, body: grantCreditsSchema }),
      ],
      schema: {
        description:
          "Grant credits to a user — promotions, rewards, or corrections. `amount` must be a positive whole number and `reason` is required, so every grant is attributable; `reference` is an optional external pointer (promotion code, ticket ID) recorded in the audit log. Returns the balance before and after (admin only, #386)",
        tags: ["admin", "users"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          required: ["amount", "reason"],
          properties: {
            amount: { type: "integer", minimum: 1, maximum: 1000000 },
            reason: { type: "string", minLength: 1, maxLength: 500 },
            reference: { type: "string", minLength: 1, maxLength: 200 },
          },
        },
      } as FastifySchema,
    },
    (request, reply) => adminUsersController.grantCredits(request, reply),
  );

  app.post<{
    Params: import("./admin.types.js").UserIdParams;
    Body: import("./admin.types.js").DeductCreditsBody;
  }>(
    "/:id/credits/deduct",
    {
      preHandler: [
        validate({ params: userIdParamsSchema, body: deductCreditsSchema }),
      ],
      schema: {
        description:
          "Deduct credits from a user — penalties, corrections, or abuse prevention. `amount` must be a positive whole number (the amount to subtract), `reason` is required and attributable, and `reference` is an optional external pointer recorded in the audit log. Validates that the deduction doesn't exceed the user's balance. Returns the balance before and after (admin only)",
        tags: ["admin", "users"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          required: ["amount", "reason"],
          properties: {
            amount: { type: "integer", minimum: 1, maximum: 1000000 },
            reason: { type: "string", minLength: 1, maxLength: 500 },
            reference: { type: "string", minLength: 1, maxLength: 200 },
          },
        },
      } as FastifySchema,
    },
    (request, reply) => adminUsersController.deductCredits(request, reply),
  );
}
