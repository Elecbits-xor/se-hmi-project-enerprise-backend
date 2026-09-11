import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import { errorResponse, jsonResponse } from "../../docs/helpers.js";
import { z } from "../../shared/zod.js";
import {
  listProjectsQuerySchema,
  projectDetailSchema,
  projectListSchema,
} from "./projects.schema.js";

/** OpenAPI registration for the projects routes. */
export const registerProjectsDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: "get",
    path: "/customer/orgs/{orgId}/projects",
    tags: ["Projects"],
    summary: "List the org's projects (filter by type, paged)",
    description:
      "Paged, newest first. Omit `type` to merge every kind — including Box Build (`boxbuild`) — into one page. Pass `type=boxbuild` for Box Build only. Each item is a summary discriminated on `type`.",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      query: listProjectsQuerySchema,
    },
    responses: {
      200: jsonResponse("A page of projects", projectListSchema),
      400: errorResponse("Invalid organization id or query parameters"),
      401: errorResponse("Missing, invalid, or expired token"),
      403: errorResponse("Not a member of the org"),
      default: errorResponse("Unexpected error"),
    },
  });

  // Platform (god-mode) variant: any org's projects, authorized by platform membership.
  registry.registerPath({
    method: "get",
    path: "/platform/organizations/{orgId}/projects",
    tags: ["Projects"],
    summary: "List any org's projects (filter by type, paged) — god-mode",
    description:
      "Same envelope as the customer list: omit `type` for every kind including `boxbuild`, or pass `type=boxbuild` for Box Build only.",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      query: listProjectsQuerySchema,
    },
    responses: {
      200: jsonResponse("A page of projects", projectListSchema),
      400: errorResponse("Invalid organization id or query parameters"),
      401: errorResponse("Missing, invalid, or expired token"),
      403: errorResponse("Not a platform member"),
      404: errorResponse("Organization not found"),
      default: errorResponse("Unexpected error"),
    },
  });

  // Platform (god-mode): one project's full, kind-tagged detail (any kind).
  registry.registerPath({
    method: "get",
    path: "/platform/organizations/{orgId}/projects/{projectId}",
    tags: ["Projects"],
    summary: "Get any project's full detail (kind-tagged) — god-mode",
    description:
      "Returns `{ type, project }` for any kind the org owns, including `boxbuild` (full Box Build record).",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        orgId: z.string().uuid(),
        projectId: z.string().uuid(),
      }),
    },
    responses: {
      200: jsonResponse(
        "The project detail, discriminated by kind",
        projectDetailSchema,
      ),
      400: errorResponse("Invalid organization or project id"),
      401: errorResponse("Missing, invalid, or expired token"),
      403: errorResponse("Not a platform member"),
      404: errorResponse("Organization or project not found"),
      default: errorResponse("Unexpected error"),
    },
  });
};
