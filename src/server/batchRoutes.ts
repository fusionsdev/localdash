import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z, ZodError } from 'zod';
import {
  BatchError, batchPlanSchema, changeBatchCampaign, getBatchCampaign, listBatchCampaigns, planBatchCampaign,
} from './batchCampaigns.ts';
import { pool } from './db.ts';

export const batchRouter = express.Router();

function respond(handler: (req: Request) => Promise<unknown>) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json(await handler(req));
    } catch (error) {
      if (error instanceof BatchError) {
        res.status(error.status).json({ error: error.message });
      } else if (error instanceof ZodError) {
        res.status(400).json({ error: 'Invalid campaign request.', details: error.issues });
      } else {
        next(error);
      }
    }
  };
}

batchRouter.get('/', respond(async () => ({ campaigns: await listBatchCampaigns() })));
batchRouter.get('/:id', respond(req => getBatchCampaign(z.uuid().parse(req.params.id))));
batchRouter.post('/plan', respond(req => planBatchCampaign(batchPlanSchema.parse(req.body))));
batchRouter.post('/:id/actions', respond(req => {
  const action = z.object({ action: z.enum(['approve', 'pause', 'resume', 'retry', 'stop']) }).parse(req.body).action;
  return changeBatchCampaign(z.uuid().parse(req.params.id), action);
}));

export async function isCampaignWebsite(id: string) {
  const result = await pool.query(
    "SELECT 1 FROM batch_campaign_jobs WHERE id = $1 AND status <> 'planned'", [id]);
  return Boolean(result.rowCount);
}
