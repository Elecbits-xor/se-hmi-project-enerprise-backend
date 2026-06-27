import type { Request, Response } from 'express';
import { AuthRepository } from './auth.repository.js';
import { confirmSchema, loginSchema, parseBody, signupSchema } from './auth.schema.js';
import { AuthService } from './auth.service.js';

/**
 * HTTP layer for auth. Validate the body, delegate to the service, shape the
 * response. No business logic here. `express-async-errors` routes any thrown
 * error to the central errorHandler, so no try/catch is needed.
 */

function service(req: Request): AuthService {
  return new AuthService(new AuthRepository(req.db));
}

export const authController = {
  async signup(req: Request, res: Response): Promise<void> {
    const input = parseBody(signupSchema, req.body);
    const result = await service(req).signup(input);
    res.status(201).json(result);
  },

  async confirm(req: Request, res: Response): Promise<void> {
    const input = parseBody(confirmSchema, req.body);
    await service(req).confirm(input);
    res.status(204).end();
  },

  async login(req: Request, res: Response): Promise<void> {
    const input = parseBody(loginSchema, req.body);
    const tokens = await service(req).login(input);
    res.json(tokens);
  },
};
