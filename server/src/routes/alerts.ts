/**
 * Discord alert outbox and webhook configuration routes (§8.4).
 */
import type express from 'express';
import { UpdateAlertSettingsRequest, type WebhookDelivery } from '../../../shared/types';
import { WEBHOOK_SETTING } from '../alerts/outbox';
import { enqueueTestAlert, getSetting, listDeliveries, putSetting, requeueLocalOnly } from '../repo';
import { maskUrl, parse, type RouteCtx } from './context';

export function registerAlertRoutes(app: express.Express, ctx: RouteCtx): void {
  const { db } = ctx;

  app.get('/api/alerts', (_req, res) => {
    const out: WebhookDelivery[] = listDeliveries(db, 100).map((d) => ({
      id: d.id,
      eventId: d.event_id,
      runId: d.run_id,
      kind: d.kind,
      payload: JSON.parse(d.payload_json) as unknown,
      status: d.status,
      attempts: d.attempts,
      httpStatus: d.http_status,
      nextRetryAt: d.next_retry_at,
      lastError: d.last_error,
      createdAt: d.created_at,
      deliveredAt: d.delivered_at,
    }));
    res.json(out);
  });

  app.post('/api/alerts/test', (_req, res) => {
    res.status(202).json({ id: enqueueTestAlert(db) });
  });

  app.post('/api/alerts/requeue-local', (_req, res) => {
    res.json({ requeued: requeueLocalOnly(db) });
  });

  app.get('/api/settings/alerts', (_req, res) => {
    const url = process.env.DISCORD_WEBHOOK_URL || getSetting<string>(db, WEBHOOK_SETTING);
    res.json({ configured: Boolean(url), maskedUrl: url ? maskUrl(url) : null });
  });

  app.put('/api/settings/alerts', (req, res) => {
    const body = parse(UpdateAlertSettingsRequest, req.body);
    putSetting(db, WEBHOOK_SETTING, body.webhookUrl);
    const url = process.env.DISCORD_WEBHOOK_URL || body.webhookUrl;
    res.json({ configured: Boolean(url), maskedUrl: url ? maskUrl(url) : null });
  });
}
