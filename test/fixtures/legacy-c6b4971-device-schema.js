// The device schemas of the server that is live in production (commit c6b4971), copied
// verbatim. test/contract.test.js checks these lines against git and validates what new
// firmware sends against them, so firmware never outruns the deployed server.
import {z} from 'zod';

export const hex=z.string().regex(/^[a-f0-9]{32}$/),deviceId=z.string().regex(/^slip-[a-f0-9]{12}$/);
export const eventSchema=z.object({v:z.literal(1),type:z.enum(['button','ack','job','ota']),seq:z.number().int().safe().positive(),uptime_ms:z.number().int().safe().nonnegative(),ts:z.number().int().safe().optional(),boot_id:hex.optional()}).passthrough();
export const sessionSchema=z.object({v:z.literal(1),device_id:deviceId,secret:hex,boot_id:hex}).strict();
export const exchangeSchema=z.object({v:z.literal(1),boot_id:hex,request_id:hex,state:z.object({v:z.literal(1),device_id:deviceId,uptime_ms:z.number().int().safe().nonnegative(),printer:z.enum(['idle','busy']),paper:z.enum(['ok','near_end','out','unknown'])}).passthrough(),events:z.array(eventSchema).max(8)}).strict();
