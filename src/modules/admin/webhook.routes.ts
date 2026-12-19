import type { FastifyInstance, FastifySchema } from "fastify";
import { webhookController } from "./webhook.controller.js";
import { authGuard, adminGuard } from "../../middleware/auth.js";
import { validate } from "../../middleware/validation.js";
import {
  createWebhookSchema,
  updateWebhookSchema,
  listWebhooksSchema,
} from "./webhook.types.js";
import { z } from "zod";
import { ROUTE_BODY_LIMITS } from "../../config/route-body-limits.js";

const idParamSchema = z.object({
  id: z.string().uuid(),
});

export async function webhookRoutes(app: FastifyInstance): Promise<void> {
  // adminGuard reads request.authUser, which only authGuard sets. Every
  // other admin router (admin-users, dashboard) registers both; this one
  // registered only adminGuard, so request.authUser was always undefined
  // and every request here (admin or not) 500'd on `authUser.isAdmin`
  // instead of cleanly rejecting with 401/403 (#615).
  app.addHook("onRequest", authGuard);
  app.addHook("preHandler", adminGuard);

  app.post<{ Body: import("./webhook.types.js").CreateWebhookBody }>(
    "/",
    {
      config: { bodyLimit: ROUTE_BODY_LIMITS.webhookCreate },
      preHandler: [validate({ body: createWebhookSchema })],
      schema: {
        description:
          "Create a new webhook. The response includes `secret`, the HMAC-SHA256 key used to sign deliveries. It is returned only in this response and cannot be retrieved later (get/list never include it); store it now, or call rotate-secret to issue a new one (#803).",
        tags: ["webhooks"],
        security: [{ bearerAuth: [] }],
        body: {
          type: "object",
          required: ["url", "events"],
          properties: {
            url: { type: "string", format: "uri" },
            events: {
              type: "array",
              items: { type: "string" },
              minItems: 1,
            },
          },
        },
      } as FastifySchema,
    },
    (request, reply) => webhookController.create(request, reply)
  );

  app.get<{ Querystring: import("./webhook.types.js").ListWebhooksQuery }>(
    "/",
    {
      preHandler: [validate({ querystring: listWebhooksSchema })],
      schema: {
        description: "List all webhooks",
        tags: ["webhooks"],
        security: [{ bearerAuth: [] }],
        querystring: {
          type: "object",
          properties: {
            page: { type: "integer", minimum: 1, default: 1 },
            limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
          },
        },
      } as FastifySchema,
    },
    (request, reply) => webhookController.list(request, reply)
  );

  app.get<{ Params: z.infer<typeof idParamSchema> }>(
    "/:id",
    {
      preHandler: [validate({ params: idParamSchema })],
      schema: {
        description: "Get a single webhook",
        tags: ["webhooks"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      } as FastifySchema,
    },
    (request, reply) => webhookController.get(request, reply)
  );

  app.put<{ Params: z.infer<typeof idParamSchema>; Body: import("./webhook.types.js").UpdateWebhookBody }>(
    "/:id",
    {
      preHandler: [validate({ params: idParamSchema, body: updateWebhookSchema })],
      schema: {
        description: "Update a webhook",
        tags: ["webhooks"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          properties: {
            url: { type: "string", format: "uri" },
            events: { type: "array", items: { type: "string" } },
            active: { type: "boolean" },
          },
        },
      } as FastifySchema,
    },
    (request, reply) => webhookController.update(request, reply)
  );

  app.delete<{ Params: z.infer<typeof idParamSchema> }>(
    "/:id",
    {
      preHandler: [validate({ params: idParamSchema })],
      schema: {
        description: "Delete a webhook",
        tags: ["webhooks"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      } as FastifySchema,
    },
    (request, reply) => webhookController.delete(request, reply)
  );

  app.post<{ Params: z.infer<typeof idParamSchema> }>(
    "/:id/rotate-secret",
    {
      preHandler: [validate({ params: idParamSchema })],
      schema: {
        description: "Rotate webhook secret",
        tags: ["webhooks"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      } as FastifySchema,
    },
    (request, reply) => webhookController.rotateSecret(request, reply)
  );

  app.get<{
    Params: z.infer<typeof idParamSchema>;
    Querystring: { page?: number; limit?: number; cursor?: string };
  }>(
    "/:id/attempts",
    {
      preHandler: [validate({ params: idParamSchema })],
      schema: {
        description:
          "Get webhook delivery attempts. Accepts either page or cursor (from a previous response's pagination.nextCursor) — cursor is O(1) regardless of depth and takes precedence over page when both are given (#482)",
        tags: ["webhooks"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
        querystring: {
          type: "object",
          properties: {
            page: { type: "integer", minimum: 1, default: 1 },
            limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
            cursor: { type: "string" },
          },
        },
      } as FastifySchema,
    },
    (request, reply) => webhookController.getAttempts(request, reply)
  );

  app.get<{ Params: z.infer<typeof idParamSchema> }>(
    "/:id/stats",
    {
      preHandler: [validate({ params: idParamSchema })],
      schema: {
        description: "Get webhook statistics",
        tags: ["webhooks"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      } as FastifySchema,
    },
    (request, reply) => webhookController.getStats(request, reply)
  );
}
