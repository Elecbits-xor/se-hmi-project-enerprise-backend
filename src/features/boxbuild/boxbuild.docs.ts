import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import { errorResponse, jsonBody, jsonResponse } from "../../docs/helpers.js";
import { z } from "../../shared/zod.js";
import {
  boxbuildProjectSchema,
  createBoxBuildProjectSchema,
} from "./boxbuild.schema.js";

export const registerBoxBuildDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: "post",
    path: "/customer/orgs/{orgId}/boxbuild/projects",
    tags: ["Box Build"],
    summary: "Create a Box Build project",
    description: "Creates a new box build project with production details.",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      body: jsonBody(createBoxBuildProjectSchema),
    },
    responses: {
      201: jsonResponse("Box Build project created", boxbuildProjectSchema),
      400: errorResponse("Validation error"),
      401: errorResponse("Not authenticated"),
      403: errorResponse("Not a member of the organization"),
      default: errorResponse("Unexpected error"),
    },
  });

  registry.registerPath({
    method: "get",
    path: "/customer/orgs/{orgId}/boxbuild/projects",
    tags: ["Box Build"],
    summary: "List all Box Build projects for an organization",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse(
        "List of Box Build projects",
        z.array(boxbuildProjectSchema),
      ),
      401: errorResponse("Not authenticated"),
      403: errorResponse("Not a member of the organization"),
      default: errorResponse("Unexpected error"),
    },
  });

  registry.registerPath({
    method: "get",
    path: "/customer/orgs/{orgId}/boxbuild/projects/{id}",
    tags: ["Box Build"],
    summary: "Get a Box Build project by ID",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse("Box Build project", boxbuildProjectSchema),
      400: errorResponse("Invalid id"),
      401: errorResponse("Not authenticated"),
      403: errorResponse("Not a member of the organization"),
      404: errorResponse("Box Build project not found"),
      default: errorResponse("Unexpected error"),
    },
  });
};
