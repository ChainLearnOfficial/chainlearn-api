import type { FastifyInstance, FastifySchema } from "fastify";
import { userController } from "./user.controller.js";
import { authGuard } from "../../middleware/auth.js";
import { validate } from "../../middleware/validation.js";
import {
  activityQuerySchema,
  updateProfileSchema,
  userCourseProgressParamsSchema,
} from "./user.types.js";
import { config } from "../../config/index.js";
import { ROUTE_BODY_LIMITS } from "../../config/route-body-limits.js";
import { notificationController } from "../notifications/notification.controller.js";
import { credentialController } from "../credentials/credential.controller.js";
import { badgeController } from "../badges/badge.controller.js";
import {
  listNotificationsQuerySchema,
  notificationIdParamsSchema,
} from "../notifications/notification.types.js";

export async function userRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", authGuard);

  app.get(
    "/me",
    {
      schema: {
        description: "Get authenticated user profile",
        tags: ["users"],
        security: [{ bearerAuth: [] }],
      } as FastifySchema,
    },
    (request, reply) => userController.getMe(request, reply)
  );

  app.put<{ Body: import("./user.types.js").UpdateProfileBody }>(
    "/me",
    {
      config: { bodyLimit: ROUTE_BODY_LIMITS.profileUpdate },
      preHandler: [validate({ body: updateProfileSchema })],
      schema: {
        description: "Update authenticated user profile",
        tags: ["users"],
        security: [{ bearerAuth: [] }],
        body: {
          type: "object",
          properties: {
            displayName: { type: "string", minLength: 1, maxLength: 100 },
            background: { type: "string", maxLength: 1000 },
            learningGoal: { type: "string", maxLength: 500 },
            pace: { type: "string", enum: ["slow", "medium", "fast"] },
            language: { type: "string", maxLength: 10 },
          },
        },
      } as FastifySchema,
    },
    (request, reply) => userController.updateMe(request, reply)
  );

  app.get<{ Querystring: import("./user.types.js").ActivityQuery }>(
    "/me/activity",
    {
      preHandler: [validate({ querystring: activityQuerySchema })],
      schema: {
        description: "Get recent authenticated user activity",
        tags: ["users"],
        security: [{ bearerAuth: [] }],
        querystring: {
          type: "object",
          properties: {
            cursor: {
              type: "string",
              maxLength: 512,
              description:
                "Opaque cursor: pass pagination nextCursor from the previous page. Items are ordered newest first; items created after paging began are not included in later pages.",
            },
            limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
          },
        },
      } as FastifySchema,
    },
    (request, reply) => userController.getActivity(request, reply)
  );

  app.put(
    "/me/avatar",
    {
      config: { fileSizeLimit: config.AVATAR_UPLOAD_MAX_BYTES },
      schema: {
        description: "Upload authenticated user avatar",
        tags: ["users"],
        security: [{ bearerAuth: [] }],
        consumes: ["multipart/form-data"],
      } as FastifySchema,
    },
    (request, reply) => userController.updateAvatar(request, reply)
  );

  app.get(
    "/me/progress",
    {
      schema: {
        description: "Get learning progress stats",
        tags: ["users"],
        security: [{ bearerAuth: [] }],
      } as FastifySchema,
    },
    (request, reply) => userController.getProgress(request, reply)
  );

  app.get<{ Params: { courseId: string } }>(
    "/me/courses/:courseId/progress",
    {
      preHandler: [validate({ params: userCourseProgressParamsSchema })],
      schema: {
        description:
          "Course-specific progress: title, module-by-module status, quiz scores, average score, completion percentage, and time spent (cached 30s, #412)",
        tags: ["users"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["courseId"],
          properties: { courseId: { type: "string", format: "uuid" } },
        },
      } as FastifySchema,
    },
    (request, reply) => userController.getCourseProgress(request, reply)
  );

  app.get(
    "/me/badges",
    {
      schema: {
        description:
          "Get authenticated user's earned badges and progress toward unearned badges (#379)",
        tags: ["users", "badges"],
        security: [{ bearerAuth: [] }],
      } as FastifySchema,
    },
    (request, reply) => badgeController.getUserBadges(request, reply)
  );

  app.get(
    "/me/certificates",
    {
      schema: {
        description:
          "Earned certificates with credential ID, course title, score, issuance date, verification URL and download URL, newest first (cached 5 min)",
        tags: ["users"],
        security: [{ bearerAuth: [] }],
      } as FastifySchema,
    },
    (request, reply) => credentialController.certificates(request, reply)
  );

  app.get(
    "/me/recommendations",
    {
      schema: {
        description:
          "Personalized course recommendations based on completed and enrolled courses, quiz scores, learning goal, pace and what similar learners took. Each includes a confidence score and reasons (cached per user for 1 hour)",
        tags: ["users"],
        security: [{ bearerAuth: [] }],
      } as FastifySchema,
    },
    (request, reply) => userController.getRecommendations(request, reply)
  );

  app.get(
    "/me/learning-path",
    {
      schema: {
        description: "Get personalized learning path recommendations",
        tags: ["users"],
        security: [{ bearerAuth: [] }],
      } as FastifySchema,
    },
    (request, reply) => userController.getLearningPath(request, reply)
  );

  app.get(
    "/me/learning-stats",
    {
      schema: {
        description:
          "Comprehensive learning statistics: courses completed, quizzes taken, average score, credits, credentials, streak, study time, velocity (cached 5 min, #383)",
        tags: ["users"],
        security: [{ bearerAuth: [] }],
      } as FastifySchema,
    },
    (request, reply) => userController.getLearningStats(request, reply)
  );

  app.get<{ Querystring: import("../notifications/notification.types.js").ListNotificationsQuery }>(
    "/me/notifications",
    {
      preHandler: [validate({ querystring: listNotificationsQuerySchema })],
      schema: {
        description: "Get the authenticated user's notifications with unread count",
        tags: ["users", "notifications"],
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
    (request, reply) => notificationController.list(request, reply)
  );

  app.put(
    "/me/notifications/read-all",
    {
      schema: {
        description: "Mark all unread notifications as read for the authenticated user",
        tags: ["users", "notifications"],
        security: [{ bearerAuth: [] }],
      } as FastifySchema,
    },
    (request, reply) => notificationController.markAllRead(request, reply)
  );

  app.put<{ Params: { id: string } }>(
    "/me/notifications/:id/read",
    {
      preHandler: [validate({ params: notificationIdParamsSchema })],
      schema: {
        description: "Mark a notification as read",
        tags: ["users", "notifications"],
        security: [{ bearerAuth: [] }],
        params: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } },
      } as FastifySchema,
    },
    (request, reply) => notificationController.markRead(request, reply)
  );

  app.get(
    "/me/export",
    {
      schema: {
        description:
          "Export all of the authenticated user's data (profile, enrollments, quiz submissions, credentials, reward claims) as a downloadable JSON file — GDPR data portability.",
        tags: ["users"],
        security: [{ bearerAuth: [] }],
      } as FastifySchema,
    },
    (request, reply) => userController.exportData(request, reply)
  );

  app.delete(
    "/me",
    {
      schema: {
        description:
          "Delete (soft-delete) the authenticated user's account. Enrollments and credentials are preserved.",
        tags: ["users"],
        security: [{ bearerAuth: [] }],
        response: { 204: { type: "null" } },
      } as FastifySchema,
    },
    (request, reply) => userController.deleteMe(request, reply)
  );
}
