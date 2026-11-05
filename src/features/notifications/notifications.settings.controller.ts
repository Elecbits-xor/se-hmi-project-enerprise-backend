import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createNotificationSettingsRepository } from './notifications.settings.repository.js';
import { createNotificationSettingsService } from './notifications.settings.service.js';
import type {
  OrgFace,
  UpdateOrgNotificationSettingsInput,
  UpdatePlatformNotificationSettingsInput,
} from './notifications.types.js';

/** Composition root: the settings service over the request-scoped DB. */
const service = (req: Request) =>
  createNotificationSettingsService({
    repo: createNotificationSettingsRepository(req.db),
    log: req.log,
  });

const membershipOf = (req: Request) => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return req.membership;
};

/** Whose switch: the caller's org, on the face whose tree the request came in on. */
const faceOf = (req: Request): OrgFace => {
  const { orgId, portalType } = membershipOf(req);
  return { orgId, portalType };
};

export const notificationSettingsController = {
  getForOrg: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).getForOrg(faceOf(req)));
  },

  updateForOrg: async (req: Request, res: Response): Promise<void> => {
    const data: UpdateOrgNotificationSettingsInput = req.body;
    res.json(
      await service(req).updateForOrg(faceOf(req), data, membershipOf(req).membershipId),
    );
  },

  getForPlatform: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).getForPlatform());
  },

  updateForPlatform: async (req: Request, res: Response): Promise<void> => {
    const data: UpdatePlatformNotificationSettingsInput = req.body;
    res.json(await service(req).updateForPlatform(data, membershipOf(req).membershipId));
  },
};
