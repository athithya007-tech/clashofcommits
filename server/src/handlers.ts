/**
 * Step handlers (SPEC.md §6.6). Each handler is called OUTSIDE any DB transaction.
 * Idempotency-Key is sent only when the node's provider honours keys.
 */
import { z } from 'zod';
import { OrderInput, type StepType } from '../../shared/types';
import { HttpError } from './classify';

export interface HandlerCtx {
  input: Record<string, unknown>;
  /** Outputs of earlier COMPLETED steps, keyed by step type (validate.ts allows one node per type). */
  previousOutputs: Partial<Record<StepType, unknown>>;
  idempotencyKey: string;
  providerIdempotent: boolean;
  signal: AbortSignal;
  mockBaseUrl: string;
}

export interface HandlerResult {
  output: Record<string, unknown>;
  replayed: boolean;
}

export type Handler = (ctx: HandlerCtx) => Promise<HandlerResult>;

export function defaultMockBaseUrl(): string {
  return process.env.MOCK_URL ?? `http://127.0.0.1:${process.env.MOCK_PORT ?? 4010}`;
}

// Earlier outputs are parsed with zod: a missing/garbled dependency is a ZodError → PERMANENT.
const OrderOut = OrderInput;
const TicketOut = z.object({ ticketId: z.string().min(1), qrCode: z.string() });

function prev<T>(ctx: HandlerCtx, type: StepType, schema: z.ZodType<T>): T {
  return schema.parse(ctx.previousOutputs[type]);
}

async function post(ctx: HandlerCtx, service: 'tickets' | 'email' | 'sheet', body: Record<string, unknown>): Promise<HandlerResult> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (ctx.providerIdempotent) headers['Idempotency-Key'] = ctx.idempotencyKey;
  const res = await fetch(`${ctx.mockBaseUrl}/${service}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: ctx.signal,
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  if (!res.ok) throw new HttpError(res.status, json, service);
  const { replayed, ...output } = (json ?? {}) as Record<string, unknown>;
  return { output, replayed: replayed === true };
}

export const handlers: Record<StepType, Handler> = {
  // Pure: no external call.
  async receive_order(ctx) {
    const order = OrderInput.parse(ctx.input);
    return {
      output: { orderId: order.orderId.trim(), buyerEmail: order.buyerEmail.trim().toLowerCase(), eventName: order.eventName.trim() },
      replayed: false,
    };
  },

  async generate_qr(ctx) {
    const order = prev(ctx, 'receive_order', OrderOut);
    return post(ctx, 'tickets', { orderId: order.orderId });
  },

  async send_email(ctx) {
    const order = prev(ctx, 'receive_order', OrderOut);
    const ticket = prev(ctx, 'generate_qr', TicketOut);
    return post(ctx, 'email', { orderId: order.orderId, to: order.buyerEmail, ticketId: ticket.ticketId });
  },

  async update_sheet(ctx) {
    const order = prev(ctx, 'receive_order', OrderOut);
    const ticket = prev(ctx, 'generate_qr', TicketOut);
    return post(ctx, 'sheet', { orderId: order.orderId, ticketId: ticket.ticketId, email: order.buyerEmail });
  },
};

/** Step types with no external side effect: always safe to re-run after a crash. */
export const PURE_STEP_TYPES: ReadonlySet<StepType> = new Set(['receive_order']);
